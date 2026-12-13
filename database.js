/**
 * database.js
 * SQLite initialization, schema, promise helpers and seed data
 * (shop items, admin account and the Thai question bank).
 *
 * Two storage backends share one interface (run / get / all / exec / batch / transaction / close):
 *  - Local SQLite file via `sqlite3` (default, e.g. `exam_platform.db`)
 *  - Turso / libSQL cloud database via `@libsql/client` when TURSO_DATABASE_URL is set
 *    (used on hosts like Render whose free tier has no persistent disk).
 */
const path = require('path');
const crypto = require('crypto');
const sqlite3 = require('sqlite3');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'exam_platform.db');
const TURSO_URL = process.env.TURSO_DATABASE_URL || '';
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN || '';

/** Serializes all queries so transactions never interleave with other requests. */
class Serialized {
  constructor() { this._lock = Promise.resolve(); }
  _withLock(fn) {
    const result = this._lock.then(() => fn());
    this._lock = result.catch(() => {});
    return result;
  }
}

/* ------------------------------------------------------------------ */
/* Backend 1: local SQLite file (sqlite3)                              */
/* ------------------------------------------------------------------ */
class SqliteFileDatabase extends Serialized {
  constructor(file) {
    super();
    this.kind = 'sqlite-file';
    this.file = file;
    this.db = new sqlite3.Database(file);
  }

  _raw(method, sql, params = []) {
    return new Promise((resolve, reject) => {
      if (method === 'run') {
        this.db.run(sql, params, function onRun(err) {
          if (err) return reject(err);
          resolve({ lastID: this.lastID, changes: this.changes });
        });
      } else {
        this.db[method](sql, params, (err, result) => (err ? reject(err) : resolve(result)));
      }
    });
  }

  run(sql, params) { return this._withLock(() => this._raw('run', sql, params)); }
  get(sql, params) { return this._withLock(() => this._raw('get', sql, params)); }
  all(sql, params) { return this._withLock(() => this._raw('all', sql, params)); }

  exec(sql) {
    return this._withLock(() => new Promise((resolve, reject) => {
      this.db.exec(sql, (err) => (err ? reject(err) : resolve()));
    }));
  }

  /** Runs [sql, params] pairs atomically; returns one { lastID, changes } per statement. */
  batch(statements) {
    return this.transaction(async (tx) => {
      const out = [];
      for (const [sql, params] of statements) out.push(await tx.run(sql, params));
      return out;
    });
  }

  /** Runs fn(tx) inside BEGIN/COMMIT; all other queries wait until it finishes. */
  transaction(fn) {
    return this._withLock(async () => {
      const tx = {
        run: (sql, params) => this._raw('run', sql, params),
        get: (sql, params) => this._raw('get', sql, params),
        all: (sql, params) => this._raw('all', sql, params),
      };
      await this._raw('run', 'BEGIN IMMEDIATE');
      try {
        const out = await fn(tx);
        await this._raw('run', 'COMMIT');
        return out;
      } catch (err) {
        await this._raw('run', 'ROLLBACK').catch(() => {});
        throw err;
      }
    });
  }

  close() { return new Promise((resolve) => this.db.close(() => resolve())); }
}

/* ------------------------------------------------------------------ */
/* Backend 2: Turso / libSQL (@libsql/client)                          */
/* ------------------------------------------------------------------ */
const toArgs = (params = []) => params.map((v) => (v === undefined ? null : v));
const toRunResult = (rs) => ({
  lastID: rs.lastInsertRowid === undefined || rs.lastInsertRowid === null ? undefined : Number(rs.lastInsertRowid),
  changes: rs.rowsAffected,
});
const toRows = (rs) => rs.rows.map((row) => {
  const obj = {};
  rs.columns.forEach((col, i) => {
    const v = row[i];
    obj[col] = typeof v === 'bigint' ? Number(v) : v;
  });
  return obj;
});
const executor = (target) => ({
  run: async (sql, params) => toRunResult(await target.execute({ sql, args: toArgs(params) })),
  get: async (sql, params) => toRows(await target.execute({ sql, args: toArgs(params) }))[0],
  all: async (sql, params) => toRows(await target.execute({ sql, args: toArgs(params) })),
});

class LibsqlDatabase extends Serialized {
  constructor(url, authToken) {
    super();
    // Loaded lazily so local-only setups never need the package at runtime
    // eslint-disable-next-line global-require
    const { createClient } = require('@libsql/client');
    this.kind = 'libsql';
    this.file = url.replace(/\?.*$/, '');
    this.client = createClient({ url, authToken: authToken || undefined });
    this._exec = executor(this.client);
  }

  run(sql, params) { return this._withLock(() => this._exec.run(sql, params)); }
  get(sql, params) { return this._withLock(() => this._exec.get(sql, params)); }
  all(sql, params) { return this._withLock(() => this._exec.all(sql, params)); }

  exec(sql) {
    // journal_mode / foreign_keys pragmas are managed by the server on Turso
    const cleaned = sql.split('\n').filter((line) => !/^\s*PRAGMA\b/i.test(line)).join('\n');
    return this._withLock(() => this.client.executeMultiple(cleaned));
  }

  batch(statements) {
    return this._withLock(async () => {
      const results = await this.client.batch(statements.map(([sql, params]) => ({ sql, args: toArgs(params) })), 'write');
      return results.map(toRunResult);
    });
  }

  transaction(fn) {
    return this._withLock(async () => {
      const tx = await this.client.transaction('write');
      try {
        const out = await fn(executor(tx));
        await tx.commit();
        return out;
      } catch (err) {
        await tx.rollback().catch(() => {});
        throw err;
      } finally {
        tx.close();
      }
    });
  }

  close() { this.client.close(); return Promise.resolve(); }
}

function openDatabase() {
  if (TURSO_URL) {
    const url = TURSO_URL.trim();
    if (!/^(libsql|https?|wss?|file):/i.test(url)) {
      throw new Error(
        `TURSO_DATABASE_URL is not a database URL (got "${url.slice(0, 12)}..."). `
        + 'It must look like libsql://<database>-<org>.<region>.turso.io '
        + '/ ค่า TURSO_DATABASE_URL ไม่ถูกต้อง ต้องขึ้นต้นด้วย libsql:// (คัดลอกจากหน้าฐานข้อมูลใน Turso)'
      );
    }
    const token = TURSO_TOKEN.trim().replace(/^Bearer\s+/i, '').replace(/^["']|["']$/g, '');
    if (/^(libsql|https?|wss?):/i.test(url)) {
      if (!token) {
        throw new Error('TURSO_AUTH_TOKEN is empty / ยังไม่ได้ใส่ค่า TURSO_AUTH_TOKEN (โทเคนจาก Turso ขึ้นต้นด้วย eyJ)');
      }
      // Turso database tokens are JWTs: three base64url parts separated by dots, starting with "eyJ"
      if (!/^eyJ[\w-]*\.[\w-]+\.[\w-]+$/.test(token)) {
        throw new Error(
          `TURSO_AUTH_TOKEN does not look like a Turso database token (starts with "${token.slice(0, 4)}", ${token.length} chars). `
          + '/ ค่า TURSO_AUTH_TOKEN ไม่ใช่โทเคนฐานข้อมูล ต้องขึ้นต้นด้วย eyJ และมีจุด (.) 2 จุด '
          + 'สร้างใหม่ได้ที่หน้าฐานข้อมูล scholarquest ใน Turso → Create Token'
        );
      }
    }
    return new LibsqlDatabase(url, token);
  }
  return new SqliteFileDatabase(DB_PATH);
}

/* ------------------------------------------------------------------ */
/* Password hashing (scrypt, no native dependency)                     */
/* ------------------------------------------------------------------ */
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

function verifyPassword(password, salt, expectedHash) {
  const hash = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  return expected.length === hash.length && crypto.timingSafeEqual(hash, expected);
}

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */
const SCHEMA = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS Users (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  username          TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash     TEXT NOT NULL,
  password_salt     TEXT NOT NULL,
  display_name      TEXT NOT NULL,
  avatar            TEXT NOT NULL DEFAULT '🎓',
  role              TEXT NOT NULL DEFAULT 'student',
  xp                INTEGER NOT NULL DEFAULT 0,
  level             INTEGER NOT NULL DEFAULT 1,
  coins             INTEGER NOT NULL DEFAULT 300,
  total_answered    INTEGER NOT NULL DEFAULT 0,
  total_correct     INTEGER NOT NULL DEFAULT 0,
  math_correct      INTEGER NOT NULL DEFAULT 0,
  english_correct   INTEGER NOT NULL DEFAULT 0,
  science_correct   INTEGER NOT NULL DEFAULT 0,
  posn_correct      INTEGER NOT NULL DEFAULT 0,
  hardest_cleared   INTEGER NOT NULL DEFAULT 0,
  best_mock_points  INTEGER NOT NULL DEFAULT 0,
  best_mock_percent REAL    NOT NULL DEFAULT 0,
  mock_count        INTEGER NOT NULL DEFAULT 0,
  equipped_title    TEXT NOT NULL DEFAULT 'novice',
  equipped_theme    TEXT NOT NULL DEFAULT 'theme_default',
  equipped_frame    TEXT,
  equipped_effect   TEXT,
  equipped_particle TEXT,
  created_at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_login_at     TEXT
);

CREATE TABLE IF NOT EXISTS Sessions (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES Users(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS Questions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  seed_key         TEXT UNIQUE,
  subject          TEXT NOT NULL,
  subcategory      TEXT NOT NULL,
  education_level  TEXT NOT NULL,
  exam_type        TEXT NOT NULL,
  difficulty       INTEGER NOT NULL CHECK (difficulty BETWEEN 1 AND 10),
  question_text    TEXT NOT NULL,
  passage          TEXT,
  choices          TEXT NOT NULL,
  correct_index    INTEGER NOT NULL,
  explanation      TEXT NOT NULL,
  source           TEXT,
  created_by       INTEGER REFERENCES Users(id) ON DELETE SET NULL,
  created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ExamHistory (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          INTEGER NOT NULL REFERENCES Users(id) ON DELETE CASCADE,
  mode             TEXT NOT NULL,
  subject          TEXT NOT NULL,
  subcategories    TEXT NOT NULL,
  education_level  TEXT NOT NULL,
  exam_type        TEXT NOT NULL,
  difficulty_min   INTEGER NOT NULL,
  difficulty_max   INTEGER NOT NULL,
  total_questions  INTEGER NOT NULL,
  correct_count    INTEGER NOT NULL,
  score_percent    REAL NOT NULL,
  score_points     INTEGER NOT NULL DEFAULT 0,
  time_limit_sec   INTEGER,
  time_spent_sec   INTEGER NOT NULL DEFAULT 0,
  xp_earned        INTEGER NOT NULL DEFAULT 0,
  coins_earned     INTEGER NOT NULL DEFAULT 0,
  details          TEXT NOT NULL,
  created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ShopItems (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  item_key     TEXT NOT NULL UNIQUE,
  category     TEXT NOT NULL CHECK (category IN ('theme','frame','effect','particle')),
  name         TEXT NOT NULL,
  description  TEXT NOT NULL,
  price        INTEGER NOT NULL,
  rarity       TEXT NOT NULL DEFAULT 'common',
  preview      TEXT NOT NULL DEFAULT '',
  sort_order   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS UserInventory (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES Users(id) ON DELETE CASCADE,
  item_id       INTEGER NOT NULL REFERENCES ShopItems(id) ON DELETE CASCADE,
  purchased_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, item_id)
);

CREATE TABLE IF NOT EXISTS ExamSessions (
  id          TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES Users(id) ON DELETE CASCADE,
  mode        TEXT NOT NULL,
  data        TEXT NOT NULL,
  started_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_questions_filter ON Questions(subject, subcategory, difficulty);
CREATE INDEX IF NOT EXISTS idx_history_user ON ExamHistory(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_users_xp ON Users(xp DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON Sessions(user_id);
`;

/* ------------------------------------------------------------------ */
/* Shop seed                                                           */
/* ------------------------------------------------------------------ */
const SHOP_ITEMS = [
  // Themes
  { key: 'theme_default', cat: 'theme', name: 'ธีมค่าเริ่มต้น', desc: 'โทนสีฟ้าครามสบายตา เหมาะกับการอ่านหนังสือทั้งวัน', price: 0, rarity: 'common', preview: '🎓' },
  { key: 'theme_ocean', cat: 'theme', name: 'ธีมท้องทะเลลึก (Ocean Breeze)', desc: 'สีฟ้าน้ำทะเลไล่เฉดสู่สีเขียวมรกต ให้ความรู้สึกสดชื่นเหมือนอยู่ริมทะเล', price: 400, rarity: 'rare', preview: '🌊' },
  { key: 'theme_forest', cat: 'theme', name: 'ธีมป่ามรกต (Emerald Forest)', desc: 'โทนเขียวป่าลึกผ่อนคลายสายตา ช่วยให้มีสมาธิกับโจทย์ยาก', price: 400, rarity: 'rare', preview: '🌿' },
  { key: 'theme_sakura', cat: 'theme', name: 'ธีมซากุระญี่ปุ่น (Sakura)', desc: 'สีชมพูพาสเทลอ่อนหวาน บรรยากาศฤดูใบไม้ผลิในญี่ปุ่น', price: 500, rarity: 'rare', preview: '🌸' },
  { key: 'theme_cyberpunk', cat: 'theme', name: 'ธีมดาร์กไซเบอร์พังก์ (Cyberpunk)', desc: 'พื้นหลังมืดตัดด้วยแสงนีออนชมพู-ฟ้า สไตล์เมืองแห่งอนาคต', price: 600, rarity: 'epic', preview: '🌃' },
  { key: 'theme_space', cat: 'theme', name: 'ธีมกาแล็กซีอวกาศ (Deep Space)', desc: 'ท่องไปในห้วงจักรวาลสีม่วงคราม พร้อมเนบิวลาเรืองแสง', price: 800, rarity: 'epic', preview: '🌌' },
  { key: 'theme_gold', cat: 'theme', name: 'ธีมทองคำหรูหรา (Royal Gold)', desc: 'สีดำสลับทองคำระดับราชวงศ์ สำหรับนักปราชญ์ผู้ยิ่งใหญ่', price: 1500, rarity: 'legendary', preview: '👑' },
  // Avatar frames
  { key: 'frame_glow', cat: 'frame', name: 'วงแหวนเรืองแสงสีฟ้า', desc: 'แสงสีฟ้านวลรอบรูปโปรไฟล์', price: 250, rarity: 'common', preview: '🔵' },
  { key: 'frame_neon', cat: 'frame', name: 'กรอบนีออนชีพจร', desc: 'กรอบนีออนชมพูที่เต้นเป็นจังหวะเหมือนหัวใจ', price: 450, rarity: 'rare', preview: '💗' },
  { key: 'frame_rainbow', cat: 'frame', name: 'วงแหวนสายรุ้งหมุนวน', desc: 'วงแหวนไล่เฉดสายรุ้งที่หมุนรอบโปรไฟล์ตลอดเวลา', price: 600, rarity: 'epic', preview: '🌈' },
  { key: 'frame_fire', cat: 'frame', name: 'กรอบเปลวเพลิง', desc: 'เปลวไฟลุกโชนรอบโปรไฟล์ แสดงถึงความมุ่งมั่นไม่ยอมแพ้', price: 700, rarity: 'epic', preview: '🔥' },
  { key: 'frame_laurel', cat: 'frame', name: 'มงกุฎช่อมะกอกทองคำ', desc: 'ช่อมะกอกทองคำแห่งผู้ชนะ ประดับรอบรูปโปรไฟล์', price: 1200, rarity: 'legendary', preview: '🏅' },
  { key: 'frame_diamond', cat: 'frame', name: 'กรอบเพชรประกายแสง', desc: 'กรอบเพชรเจียระไนที่ส่องประกายวิบวับ หายากที่สุดในร้าน', price: 2000, rarity: 'legendary', preview: '💎' },
  // Nameplate effects
  { key: 'effect_gradient', cat: 'effect', name: 'ชื่อไล่เฉดสี', desc: 'ชื่อของคุณจะไล่เฉดจากสีม่วงไปสีฟ้าบนกระดานจัดอันดับ', price: 200, rarity: 'common', preview: '🎨' },
  { key: 'effect_glow', cat: 'effect', name: 'ออร่าเรืองแสง', desc: 'ชื่อเปล่งแสงออร่าสีขาวนวลโดดเด่นกว่าใคร', price: 350, rarity: 'rare', preview: '✨' },
  { key: 'effect_rainbow', cat: 'effect', name: 'ชื่อสายรุ้งเคลื่อนไหว', desc: 'สีสายรุ้งไหลผ่านตัวอักษรอย่างต่อเนื่อง', price: 650, rarity: 'epic', preview: '🌈' },
  { key: 'effect_fire', cat: 'effect', name: 'ชื่อเปลวไฟลุกโชน', desc: 'ตัวอักษรสีส้มแดงพร้อมแสงไฟลุกท่วม', price: 800, rarity: 'epic', preview: '🔥' },
  { key: 'effect_glitch', cat: 'effect', name: 'เอฟเฟกต์กลิตช์ไซเบอร์', desc: 'ชื่อสั่นไหวแบบสัญญาณดิจิทัลรบกวน สไตล์แฮกเกอร์', price: 900, rarity: 'epic', preview: '📟' },
  { key: 'effect_gold', cat: 'effect', name: 'ประกายทองคำ', desc: 'ตัวอักษรทองคำแท้พร้อมแสงวิบวับเคลื่อนผ่าน', price: 1000, rarity: 'legendary', preview: '🪙' },
  // Background particles
  { key: 'particle_bubbles', cat: 'particle', name: 'ฟองอากาศลอยฟ่อง', desc: 'ฟองอากาศใสลอยขึ้นจากด้านล่างของหน้าจอ', price: 250, rarity: 'common', preview: '🫧' },
  { key: 'particle_snow', cat: 'particle', name: 'หิมะโปรยปราย', desc: 'เกล็ดหิมะโปรยลงมาอย่างแผ่วเบา', price: 300, rarity: 'common', preview: '❄️' },
  { key: 'particle_sakura', cat: 'particle', name: 'กลีบซากุระร่วงโรย', desc: 'กลีบดอกซากุระสีชมพูปลิวไปตามสายลม', price: 400, rarity: 'rare', preview: '🌸' },
  { key: 'particle_stars', cat: 'particle', name: 'ดวงดาวระยิบระยับ', desc: 'ดาวกระพริบทั่วพื้นหลังพร้อมดาวตกเป็นครั้งคราว', price: 400, rarity: 'rare', preview: '⭐' },
  { key: 'particle_math', cat: 'particle', name: 'สัญลักษณ์คณิตศาสตร์ลอยล่อง', desc: 'สัญลักษณ์ π ∑ ∫ √ ∞ ลอยอยู่รอบตัวคุณ', price: 500, rarity: 'epic', preview: '∑' },
];

/* ------------------------------------------------------------------ */
/* Question bank seed (Thai)                                           */
/* fields: k=seed_key s=subject c=subcategory l=education_level        */
/*         t=exam_type d=difficulty q=question p=passage ch=choices    */
/*         a=correct index e=explanation src=source/style              */
/* ------------------------------------------------------------------ */
const CORAL_PASSAGE =
  "Coral reefs cover less than one percent of the ocean floor, yet they are home to roughly a quarter of all known marine species. " +
  "Often called the \"rainforests of the sea,\" reefs also protect coastlines from storms and provide food and income for millions of people. " +
  "However, reefs are increasingly threatened. When ocean temperatures rise even slightly above normal for several weeks, corals expel the colorful algae living in their tissues. " +
  "Without these algae, the corals turn white, a process known as bleaching, and if conditions do not improve, they may die. " +
  "Scientists warn that unless global warming is slowed, most of the world's reefs could be severely damaged within this century.";

const SLEEP_PASSAGE =
  "For decades, sleep was viewed simply as a period of rest for the body. Recent research, however, suggests that the brain is remarkably active during sleep. " +
  "While we sleep, the brain replays and reorganizes information gathered during the day, strengthening important memories and discarding irrelevant details. " +
  "In one study, students who slept after learning a list of words recalled significantly more of them the next morning than students who stayed awake for the same amount of time. " +
  "Such findings challenge the common habit of sacrificing sleep to study late into the night before an exam.";

const QUESTIONS = [
  /* ============================ MATHEMATICS ============================ */
  { k: 'm-alg-01', s: 'math', c: 'algebra', l: 'm1', t: 'lower_secondary', d: 1,
    q: 'จงหาค่า x จากสมการ 3x − 7 = 2x + 5',
    ch: ['x = 2', 'x = 12', 'x = −2', 'x = 7'], a: 1,
    e: 'ย้าย 2x ไปฝั่งซ้ายและย้าย −7 ไปฝั่งขวา จะได้ 3x − 2x = 5 + 7\nดังนั้น x = 12\nตรวจคำตอบ: 3(12) − 7 = 29 และ 2(12) + 5 = 29 ✔' },
  { k: 'm-alg-02', s: 'math', c: 'algebra', l: 'm4', t: 'upper_secondary', d: 3,
    q: 'ถ้า x + 1/x = 3 แล้ว x² + 1/x² มีค่าเท่าใด',
    ch: ['5', '7', '9', '11'], a: 1,
    e: 'ยกกำลังสองทั้งสองข้าง: (x + 1/x)² = x² + 2·x·(1/x) + 1/x² = x² + 2 + 1/x²\nดังนั้น 3² = x² + 1/x² + 2 → x² + 1/x² = 9 − 2 = 7' },
  { k: 'm-alg-03', s: 'math', c: 'algebra', l: 'm4', t: 'tcas', d: 5,
    q: 'ถ้า α และ β เป็นรากของสมการ x² − 5x + 3 = 0 แล้ว α² + β² มีค่าเท่าใด',
    ch: ['13', '19', '25', '31'], a: 1,
    e: 'จากความสัมพันธ์ระหว่างรากกับสัมประสิทธิ์: α + β = 5 และ αβ = 3\nα² + β² = (α + β)² − 2αβ = 25 − 6 = 19' },
  { k: 'm-alg-04', s: 'math', c: 'algebra', l: 'm5', t: 'posn', d: 7,
    q: 'ให้ a, b, c เป็นจำนวนจริงบวกที่ a + b + c = 3 ค่าต่ำสุดของ 1/a + 1/b + 1/c คือเท่าใด',
    ch: ['1', '3', '9', '1/3'], a: 1,
    e: 'ใช้อสมการค่าเฉลี่ยเลขคณิต–ค่าเฉลี่ยฮาร์มอนิก (AM ≥ HM):\n(a + b + c)/3 ≥ 3 / (1/a + 1/b + 1/c)\n1 ≥ 3 / (1/a + 1/b + 1/c) → 1/a + 1/b + 1/c ≥ 3\nสมการเป็นจริงเมื่อ a = b = c = 1 ดังนั้นค่าต่ำสุดคือ 3' },
  { k: 'm-alg-05', s: 'math', c: 'algebra', l: 'm6', t: 'tcas', d: 6,
    q: 'ค่าน้อยที่สุดของ x² + y² เมื่อ x และ y เป็นจำนวนจริงที่สอดคล้องกับ 3x + 4y = 25 คือเท่าใด',
    ch: ['5', '16', '25', '49'], a: 2,
    e: 'x² + y² คือกำลังสองของระยะทางจากจุดกำเนิดถึงจุด (x, y) บนเส้นตรง 3x + 4y = 25\nระยะทางที่สั้นที่สุดจากจุดกำเนิดถึงเส้นตรง = |0 + 0 − 25| / √(3² + 4²) = 25/5 = 5\nดังนั้นค่าน้อยที่สุดของ x² + y² = 5² = 25 (เกิดที่จุด (3, 4))' },
  { k: 'm-alg-06', s: 'math', c: 'algebra', l: 'primary', t: 'proficiency', d: 1,
    q: '1/2 + 1/3 มีค่าเท่ากับข้อใด',
    ch: ['2/5', '5/6', '1/6', '2/6'], a: 1,
    e: 'ทำส่วนให้เท่ากันโดยใช้ ค.ร.น. ของ 2 และ 3 คือ 6\n1/2 = 3/6 และ 1/3 = 2/6\nดังนั้น 3/6 + 2/6 = 5/6' },

  { k: 'm-geo-01', s: 'math', c: 'geometry', l: 'primary', t: 'proficiency', d: 1,
    q: 'รูปสี่เหลี่ยมผืนผ้ากว้าง 5 เซนติเมตร ยาว 8 เซนติเมตร มีพื้นที่กี่ตารางเซนติเมตร',
    ch: ['13', '26', '40', '45'], a: 2,
    e: 'พื้นที่สี่เหลี่ยมผืนผ้า = กว้าง × ยาว = 5 × 8 = 40 ตารางเซนติเมตร\n(ตัวเลือก 26 คือความยาวรอบรูป ซึ่งเป็นกับดักที่พบบ่อย)' },
  { k: 'm-geo-02', s: 'math', c: 'geometry', l: 'm2', t: 'lower_secondary', d: 2,
    q: 'รูปสามเหลี่ยมมุมฉากมีด้านประกอบมุมฉากยาว 6 และ 8 หน่วย ด้านตรงข้ามมุมฉากยาวกี่หน่วย',
    ch: ['10', '12', '14', '√28'], a: 0,
    e: 'ใช้ทฤษฎีบทพีทาโกรัส: c² = a² + b² = 6² + 8² = 36 + 64 = 100\nดังนั้น c = 10 หน่วย' },
  { k: 'm-geo-03', s: 'math', c: 'geometry', l: 'm3', t: 'lower_secondary', d: 3,
    q: 'รูปหกเหลี่ยมด้านเท่ามุมเท่า มีขนาดของมุมภายในแต่ละมุมเท่าใด',
    ch: ['108°', '120°', '135°', '144°'], a: 1,
    e: 'ผลรวมมุมภายในรูป n เหลี่ยม = (n − 2) × 180°\nสำหรับ n = 6: (6 − 2) × 180° = 720°\nมุมภายในแต่ละมุม = 720° ÷ 6 = 120°' },
  { k: 'm-geo-04', s: 'math', c: 'geometry', l: 'm5', t: 'posn', d: 6,
    q: 'รูปสามเหลี่ยมที่มีด้านยาว 13, 14 และ 15 หน่วย มีพื้นที่กี่ตารางหน่วย',
    ch: ['72', '84', '91', '105'], a: 1,
    e: 'ใช้สูตรเฮรอน: s = (13 + 14 + 15)/2 = 21\nพื้นที่ = √[s(s − a)(s − b)(s − c)] = √[21 × 8 × 7 × 6] = √7056 = 84 ตารางหน่วย' },
  { k: 'm-geo-05', s: 'math', c: 'geometry', l: 'm3', t: 'competitive', d: 4,
    q: 'วงกลมวงหนึ่งมีเส้นผ่านศูนย์กลาง 14 เซนติเมตร พื้นที่ของวงกลมนี้เป็นเท่าใด (กำหนด π ≈ 22/7)',
    ch: ['44 ตร.ซม.', '88 ตร.ซม.', '154 ตร.ซม.', '616 ตร.ซม.'], a: 2,
    e: 'รัศมี r = 14/2 = 7 เซนติเมตร\nพื้นที่ = πr² = (22/7) × 7 × 7 = 154 ตารางเซนติเมตร\n(44 คือเส้นรอบวง และ 616 เกิดจากการใช้เส้นผ่านศูนย์กลางแทนรัศมี)' },

  { k: 'm-cal-01', s: 'math', c: 'calculus', l: 'm6', t: 'tcas', d: 4,
    q: 'ถ้า f(x) = x³ − 3x² + 2 แล้ว f′(2) มีค่าเท่าใด',
    ch: ['−2', '0', '2', '4'], a: 1,
    e: 'f′(x) = 3x² − 6x\nf′(2) = 3(4) − 6(2) = 12 − 12 = 0\n(แสดงว่าที่ x = 2 กราฟมีความชันเป็นศูนย์ ซึ่งเป็นจุดต่ำสุดสัมพัทธ์)' },
  { k: 'm-cal-02', s: 'math', c: 'calculus', l: 'uni1', t: 'proficiency', d: 5,
    q: 'จงหาค่าของ lim(x→0) sin(3x)/x',
    ch: ['0', '1', '1/3', '3'], a: 3,
    e: 'เขียนใหม่เป็น 3 · [sin(3x)/(3x)]\nเมื่อ x → 0 จะได้ 3x → 0 และ lim(u→0) sin(u)/u = 1\nดังนั้นลิมิต = 3 × 1 = 3' },
  { k: 'm-cal-03', s: 'math', c: 'calculus', l: 'uni1', t: 'proficiency', d: 6,
    q: 'จงหาค่าของ ∫₀¹ x·eˣ dx',
    ch: ['1', 'e', 'e − 1', '2 − e'], a: 0,
    e: 'ใช้การอินทิเกรตทีละส่วน: ให้ u = x, dv = eˣ dx → du = dx, v = eˣ\n∫ x·eˣ dx = x·eˣ − ∫ eˣ dx = x·eˣ − eˣ + C\nแทนค่า: [1·e − e] − [0 − 1] = 0 + 1 = 1' },
  { k: 'm-cal-04', s: 'math', c: 'calculus', l: 'uni2', t: 'competitive', d: 8,
    q: 'จงหาค่าของอินทิกรัลเกาส์เซียน ∫₀^∞ e^(−x²) dx',
    ch: ['1', '√π', '√π / 2', 'π / 2'], a: 2,
    e: 'ให้ I = ∫₋∞^∞ e^(−x²) dx แล้ว I² = ∬ e^(−(x²+y²)) dx dy\nเปลี่ยนเป็นพิกัดเชิงขั้ว: I² = ∫₀^{2π} ∫₀^∞ e^(−r²) r dr dθ = 2π · (1/2) = π → I = √π\nเนื่องจาก e^(−x²) เป็นฟังก์ชันคู่ ค่าจาก 0 ถึง ∞ จึงเท่ากับครึ่งหนึ่ง = √π / 2' },
  { k: 'm-cal-05', s: 'math', c: 'calculus', l: 'uni3', t: 'posn', d: 10,
    q: 'จงหาค่าของ ∫₀^(π/2) ln(sin x) dx',
    ch: ['0', '−π/2', '−(π/2)·ln 2', '(π/2)·ln 2'], a: 2,
    e: 'ให้ I = ∫₀^(π/2) ln(sin x) dx และโดยสมมาตร (x → π/2 − x) จะได้ I = ∫₀^(π/2) ln(cos x) dx ด้วย\n2I = ∫₀^(π/2) ln(sin x cos x) dx = ∫₀^(π/2) ln(sin 2x) dx − (π/2) ln 2\nให้ t = 2x: ∫₀^(π/2) ln(sin 2x) dx = (1/2)∫₀^π ln(sin t) dt = (1/2)(2I) = I\nดังนั้น 2I = I − (π/2) ln 2 → I = −(π/2) ln 2' },
  { k: 'm-cal-06', s: 'math', c: 'calculus', l: 'uni2', t: 'competitive', d: 7,
    q: 'อนุกรม ∑ (n=1 ถึง ∞) 1/n² (ปัญหาบาเซิล) ลู่เข้าสู่ค่าใด',
    ch: ['π/4', 'π²/6', 'π²/8', 'ไม่ลู่เข้า (ลู่ออก)'], a: 1,
    e: 'ออยเลอร์พิสูจน์ว่า 1 + 1/4 + 1/9 + 1/16 + ... = π²/6 ≈ 1.6449\nอนุกรมนี้ลู่เข้าเพราะเป็นอนุกรม p ที่ p = 2 > 1\n(π²/8 คือผลบวกเฉพาะพจน์ n คี่)' },

  { k: 'm-pro-01', s: 'math', c: 'probability', l: 'm3', t: 'lower_secondary', d: 2,
    q: 'โยนลูกเต๋าที่เที่ยงตรง 2 ลูกพร้อมกัน 1 ครั้ง ความน่าจะเป็นที่ผลรวมของแต้มเท่ากับ 7 คือเท่าใด',
    ch: ['1/12', '1/6', '7/36', '1/4'], a: 1,
    e: 'แซมเปิลสเปซมีทั้งหมด 6 × 6 = 36 แบบ\nผลรวมเป็น 7: (1,6), (2,5), (3,4), (4,3), (5,2), (6,1) = 6 แบบ\nความน่าจะเป็น = 6/36 = 1/6' },
  { k: 'm-pro-02', s: 'math', c: 'probability', l: 'm6', t: 'tcas', d: 5,
    q: 'ข้อมูลชุดหนึ่งคือ 2, 4, 4, 4, 5, 5, 7, 9 ส่วนเบี่ยงเบนมาตรฐานของประชากรของข้อมูลชุดนี้เท่ากับเท่าใด',
    ch: ['1.5', '2', '4', '5'], a: 1,
    e: 'ค่าเฉลี่ย μ = (2+4+4+4+5+5+7+9)/8 = 40/8 = 5\nผลรวม (x − μ)² = 9 + 1 + 1 + 1 + 0 + 0 + 4 + 16 = 32\nความแปรปรวน σ² = 32/8 = 4 → σ = √4 = 2' },
  { k: 'm-pro-03', s: 'math', c: 'probability', l: 'm5', t: 'upper_secondary', d: 4,
    q: 'ถุงใบหนึ่งมีลูกบอลสีแดง 3 ลูกและสีน้ำเงิน 2 ลูก สุ่มหยิบ 2 ลูกพร้อมกัน ความน่าจะเป็นที่ได้สีแดงทั้งสองลูกคือเท่าใด',
    ch: ['3/10', '9/25', '2/5', '3/5'], a: 0,
    e: 'จำนวนวิธีหยิบ 2 ลูกจาก 5 ลูก = C(5,2) = 10\nจำนวนวิธีหยิบแดง 2 ลูกจาก 3 ลูก = C(3,2) = 3\nความน่าจะเป็น = 3/10\n(9/25 เป็นกรณีหยิบแบบใส่คืน ซึ่งไม่ตรงกับโจทย์)' },

  { k: 'm-num-01', s: 'math', c: 'number_theory', l: 'primary', t: 'lower_secondary', d: 2,
    q: 'ห.ร.ม. (หารร่วมมาก) ของ 84 และ 126 คือข้อใด',
    ch: ['14', '21', '42', '252'], a: 2,
    e: 'แยกตัวประกอบ: 84 = 2² × 3 × 7 และ 126 = 2 × 3² × 7\nห.ร.ม. = ตัวประกอบร่วมที่มีเลขชี้กำลังน้อยที่สุด = 2 × 3 × 7 = 42\n(252 คือ ค.ร.น.)' },
  { k: 'm-num-02', s: 'math', c: 'number_theory', l: 'm4', t: 'posn', d: 6,
    q: 'เศษที่ได้จากการหาร 2¹⁰⁰ ด้วย 7 คือเท่าใด',
    ch: ['1', '2', '4', '6'], a: 1,
    e: 'สังเกตว่า 2³ = 8 ≡ 1 (mod 7)\n100 = 3 × 33 + 1 → 2¹⁰⁰ = (2³)³³ × 2 ≡ 1³³ × 2 ≡ 2 (mod 7)\nดังนั้นเศษคือ 2' },
  { k: 'm-num-03', s: 'math', c: 'number_theory', l: 'm3', t: 'posn', d: 5,
    q: 'จำนวนตัวหารที่เป็นจำนวนเต็มบวกทั้งหมดของ 360 มีกี่จำนวน',
    ch: ['18', '20', '24', '30'], a: 2,
    e: 'แยกตัวประกอบเฉพาะ: 360 = 2³ × 3² × 5¹\nจำนวนตัวหาร = (3 + 1)(2 + 1)(1 + 1) = 4 × 3 × 2 = 24 จำนวน' },
  { k: 'm-num-04', s: 'math', c: 'number_theory', l: 'm2', t: 'competitive', d: 4,
    q: 'หลักหน่วยของ 7²⁰²⁶ คือเลขโดดใด',
    ch: ['1', '3', '7', '9'], a: 3,
    e: 'หลักหน่วยของ 7ⁿ วนเป็นรอบ 4 ตัว: 7, 9, 3, 1, 7, 9, ...\n2026 ÷ 4 เหลือเศษ 2 จึงตรงกับตัวที่ 2 ของรอบ คือ 9' },

  { k: 'm-com-01', s: 'math', c: 'combinatorics', l: 'm4', t: 'upper_secondary', d: 4,
    q: 'จำนวนวิธีในการเรียงสับเปลี่ยนตัวอักษรทั้งหมดของคำว่า BANANA มีกี่วิธี',
    ch: ['60', '120', '360', '720'], a: 0,
    e: 'คำว่า BANANA มี 6 ตัวอักษร โดยมี A ซ้ำ 3 ตัว และ N ซ้ำ 2 ตัว\nจำนวนวิธี = 6! / (3! × 2!) = 720 / 12 = 60 วิธี' },
  { k: 'm-com-02', s: 'math', c: 'combinatorics', l: 'm5', t: 'posn', d: 7,
    q: 'สมการ x + y + z = 10 มีคำตอบที่เป็นจำนวนเต็มไม่ลบ (x, y, z ≥ 0) ทั้งหมดกี่ชุด',
    ch: ['36', '55', '66', '78'], a: 2,
    e: 'ใช้หลักดาวและแท่ง (Stars and Bars): จำนวนคำตอบ = C(n + k − 1, k − 1)\nโดย n = 10, k = 3 → C(12, 2) = 66 ชุด' },
  { k: 'm-com-03', s: 'math', c: 'combinatorics', l: 'm6', t: 'posn', d: 8,
    q: 'มีจดหมาย 5 ฉบับและซองจดหมายที่จ่าหน้าถูกต้อง 5 ซอง จำนวนวิธีใส่จดหมายลงซองโดยที่ไม่มีจดหมายฉบับใดอยู่ในซองที่ถูกต้องเลยมีกี่วิธี',
    ch: ['24', '44', '53', '120'], a: 1,
    e: 'นี่คือจำนวนการเรียงสับเปลี่ยนแบบไม่มีจุดตรึง (Derangement) D₅\nDₙ = n! [1 − 1/1! + 1/2! − 1/3! + 1/4! − 1/5!]\nD₅ = 120 × (1 − 1 + 1/2 − 1/6 + 1/24 − 1/120) = 60 − 20 + 5 − 1 = 44 วิธี' },
  { k: 'm-com-04', s: 'math', c: 'combinatorics', l: 'm3', t: 'proficiency', d: 3,
    q: 'จัดคน 5 คนนั่งรอบโต๊ะกลมได้ทั้งหมดกี่วิธี (การหมุนโต๊ะถือว่าเป็นแบบเดียวกัน)',
    ch: ['24', '60', '120', '25'], a: 0,
    e: 'การจัดเรียงรอบวงกลมของ n สิ่งที่แตกต่างกัน = (n − 1)!\nสำหรับ 5 คน = 4! = 24 วิธี' },

  /* ============================== ENGLISH ============================== */
  { k: 'e-gra-01', s: 'english', c: 'grammar', l: 'primary', t: 'proficiency', d: 1,
    q: 'Choose the correct answer: "She ______ to school every day."',
    ch: ['go', 'goes', 'going', 'gone'], a: 1,
    e: 'ประโยคบอกกิจวัตรประจำ (every day) จึงใช้ Present Simple Tense\nประธาน She เป็นบุรุษที่ 3 เอกพจน์ กริยาต้องเติม -es → goes' },
  { k: 'e-gra-02', s: 'english', c: 'grammar', l: 'm4', t: 'upper_secondary', d: 3,
    q: 'Choose the correct answer: "If I ______ you, I would apologize to her."',
    ch: ['am', 'was being', 'were', 'have been'], a: 2,
    e: 'เป็นประโยคเงื่อนไขแบบที่ 2 (Second Conditional) สมมติสิ่งที่ไม่เป็นจริงในปัจจุบัน\nโครงสร้าง: If + S + V2, S + would + V1\nสำหรับ verb to be ในประโยคสมมติ ใช้ were กับทุกประธาน (If I were you)' },
  { k: 'e-gra-03', s: 'english', c: 'grammar', l: 'm6', t: 'tcas', d: 6,
    q: 'Choose the correct answer: "Hardly ______ the station when the train left."',
    ch: ['I had reached', 'had I reached', 'I reached', 'did I reached'], a: 1,
    e: 'เมื่อขึ้นต้นประโยคด้วยคำวิเศษณ์เชิงปฏิเสธ เช่น Hardly, Scarcely, No sooner ต้องสลับที่ (Inversion) ให้กริยาช่วยมาก่อนประธาน\nโครงสร้าง: Hardly + had + S + V3 + when + S + V2\nดังนั้นคำตอบคือ had I reached' },
  { k: 'e-gra-04', s: 'english', c: 'grammar', l: 'uni1', t: 'proficiency', d: 7,
    q: 'Choose the correct answer: "It is essential that every applicant ______ the form before Friday."',
    ch: ['submits', 'submit', 'submitted', 'will submit'], a: 1,
    e: 'หลังโครงสร้าง It is essential/vital/important that ... ใช้ Subjunctive Mood\nกริยาต้องอยู่ในรูป V1 ไม่ผัน (base form) ไม่ว่าประธานจะเป็นอะไร\nดังนั้น every applicant submit (ไม่เติม s)' },
  { k: 'e-gra-05', s: 'english', c: 'grammar', l: 'm2', t: 'lower_secondary', d: 2,
    q: 'Choose the correct answer: "I have lived in Chiang Mai ______ 2018."',
    ch: ['for', 'since', 'during', 'at'], a: 1,
    e: 'Present Perfect ใช้ since กับ "จุดเริ่มต้นของเวลา" เช่น since 2018, since Monday\nส่วน for ใช้กับ "ช่วงระยะเวลา" เช่น for five years' },

  { k: 'e-voc-01', s: 'english', c: 'vocabulary', l: 'm3', t: 'lower_secondary', d: 3,
    q: 'The word "reluctant" is closest in meaning to ______.',
    ch: ['eager', 'unwilling', 'curious', 'confident'], a: 1,
    e: 'reluctant (adj.) = ไม่เต็มใจ, ลังเลที่จะทำ ซึ่งมีความหมายเหมือน unwilling\nตัวอย่าง: He was reluctant to lend me his car.\neager (กระตือรือร้น) มีความหมายตรงข้าม' },
  { k: 'e-voc-02', s: 'english', c: 'vocabulary', l: 'm5', t: 'upper_secondary', d: 4,
    q: 'What does the idiom "break the ice" mean?',
    ch: ['to destroy something valuable', 'to make people feel more relaxed in a social situation', 'to stop a relationship', 'to start a fight'], a: 1,
    e: 'break the ice = ทำลายความเงียบหรือความอึดอัดเมื่อพบกันครั้งแรก ทำให้บรรยากาศผ่อนคลาย\nตัวอย่าง: The teacher told a joke to break the ice on the first day of class.' },
  { k: 'e-voc-03', s: 'english', c: 'vocabulary', l: 'm6', t: 'tcas', d: 5,
    q: 'Losing his job turned out to be "a blessing in disguise" because it pushed him to start his own business. The phrase in quotation marks means ______.',
    ch: ['a hidden danger', 'a good thing that seemed bad at first', 'a religious ceremony', 'a secret gift from a friend'], a: 1,
    e: 'a blessing in disguise = เรื่องร้ายที่กลายเป็นดี หรือสิ่งที่ดูไม่ดีในตอนแรกแต่ให้ผลดีภายหลัง\nบริบทในประโยค: การตกงานกลับผลักดันให้เขาเริ่มธุรกิจของตัวเอง' },
  { k: 'e-voc-04', s: 'english', c: 'vocabulary', l: 'uni2', t: 'competitive', d: 8,
    q: 'Smartphones have become so "ubiquitous" that it is hard to find a teenager without one. The word "ubiquitous" is closest in meaning to ______.',
    ch: ['expensive', 'found everywhere', 'dangerous', 'outdated'], a: 1,
    e: 'ubiquitous (adj.) = มีอยู่ทุกหนทุกแห่ง พบเห็นได้ทั่วไป (= omnipresent, pervasive)\nบริบท: หาวัยรุ่นที่ไม่มีสมาร์ทโฟนได้ยาก แสดงว่าสมาร์ทโฟนมีอยู่ทั่วไป' },
  { k: 'e-voc-05', s: 'english', c: 'vocabulary', l: 'uni3', t: 'competitive', d: 9,
    q: 'The senator\'s speech was so "laconic" that it lasted less than a minute, yet it conveyed his position perfectly. "Laconic" most nearly means ______.',
    ch: ['verbose', 'concise', 'ambiguous', 'hostile'], a: 1,
    e: 'laconic (adj.) = พูดน้อยแต่ได้ใจความ กระชับ (= concise, terse)\nบริบท: สุนทรพจน์ยาวไม่ถึงนาทีแต่สื่อจุดยืนได้ครบ\nverbose (พูดมาก เยิ่นเย้อ) คือความหมายตรงข้าม' },

  { k: 'e-err-01', s: 'english', c: 'error_identification', l: 'm5', t: 'upper_secondary', d: 5,
    q: 'Identify the error: "Neither the teacher (A) nor the students (B) was aware (C) of the change in (D) the schedule."',
    ch: ['(A) Neither the teacher', '(B) nor the students', '(C) was aware', '(D) the change in'], a: 2,
    e: 'โครงสร้าง Neither A nor B ให้กริยาผันตามประธานตัวที่อยู่ใกล้กริยามากที่สุด (B)\nในที่นี้ the students เป็นพหูพจน์ จึงต้องใช้ were aware แทน was aware\nประโยคที่ถูก: Neither the teacher nor the students were aware of the change in the schedule.' },
  { k: 'e-err-02', s: 'english', c: 'error_identification', l: 'm6', t: 'tcas', d: 6,
    q: 'Identify the error: "Each of the participants (A) have submitted (B) their reports (C) on time (D)."',
    ch: ['(A) Each of the participants', '(B) have submitted', '(C) their reports', '(D) on time'], a: 1,
    e: 'Each of + นามพหูพจน์ ถือเป็นประธานเอกพจน์ (ประธานจริงคือ Each)\nกริยาจึงต้องเป็น has submitted ไม่ใช่ have submitted\nส่วน their ใช้แทนบุคคลที่ไม่ระบุเพศได้ในภาษาอังกฤษปัจจุบัน' },
  { k: 'e-err-03', s: 'english', c: 'error_identification', l: 'm3', t: 'lower_secondary', d: 3,
    q: 'Identify the error: "My brother (A) don\'t like (B) eating vegetables (C) at dinner (D)."',
    ch: ['(A) My brother', '(B) don\'t like', '(C) eating vegetables', '(D) at dinner'], a: 1,
    e: 'ประธาน My brother เป็นบุรุษที่ 3 เอกพจน์ ใน Present Simple รูปปฏิเสธต้องใช้ doesn\'t\nประโยคที่ถูก: My brother doesn\'t like eating vegetables at dinner.' },

  { k: 'e-rea-01', s: 'english', c: 'reading', l: 'm4', t: 'upper_secondary', d: 4, p: CORAL_PASSAGE,
    q: 'What is the main idea of the passage?',
    ch: ['Coral reefs are larger than tropical rainforests.', 'Coral reefs are ecologically valuable but face serious threats from rising ocean temperatures.', 'Algae are more important than corals in the ocean.', 'Storms are the main cause of coral death.'], a: 1,
    e: 'ใจความสำคัญต้องครอบคลุมทั้งเรื่อง: ช่วงแรกกล่าวถึงคุณค่าของแนวปะการัง (เป็นที่อยู่ของสัตว์ทะเลราว 1/4 ปกป้องชายฝั่ง) ช่วงหลังกล่าวถึงภัยคุกคามจากอุณหภูมิน้ำทะเลที่สูงขึ้น\nตัวเลือกอื่นเป็นรายละเอียดที่ผิดหรือไม่ได้กล่าวไว้' },
  { k: 'e-rea-02', s: 'english', c: 'reading', l: 'm4', t: 'upper_secondary', d: 3, p: CORAL_PASSAGE,
    q: 'According to the passage, why do corals turn white?',
    ch: ['They are covered by sand after storms.', 'They lose the algae that live in their tissues.', 'They are eaten by marine species.', 'Sunlight cannot reach them.'], a: 1,
    e: 'เนื้อเรื่องระบุว่า "corals expel the colorful algae living in their tissues. Without these algae, the corals turn white"\nคือปะการังขับสาหร่ายที่มีสีสันออกจากเนื้อเยื่อเมื่อน้ำอุ่นเกินไป จึงกลายเป็นสีขาว (ปรากฏการณ์ปะการังฟอกขาว)' },
  { k: 'e-rea-03', s: 'english', c: 'reading', l: 'm6', t: 'tcas', d: 6, p: CORAL_PASSAGE,
    q: 'Which of the following can be inferred from the passage?',
    ch: ['Coral bleaching is always permanent.', 'The survival of many marine species depends partly on the health of coral reefs.', 'Global warming has already destroyed most coral reefs.', 'Coral reefs cover a quarter of the ocean floor.'], a: 1,
    e: 'เนื่องจากแนวปะการังเป็นที่อยู่ของสัตว์ทะเลราวหนึ่งในสี่ จึงอนุมานได้ว่าการอยู่รอดของสัตว์หลายชนิดขึ้นกับสุขภาพของแนวปะการัง\n• ข้อ 1 ผิด: เนื้อเรื่องบอกว่า "if conditions do not improve" แสดงว่าอาจฟื้นตัวได้\n• ข้อ 3 ผิด: เป็นการคาดการณ์ในอนาคต (could be damaged)\n• ข้อ 4 ผิด: ครอบคลุมพื้นมหาสมุทรน้อยกว่า 1%' },
  { k: 'e-rea-04', s: 'english', c: 'reading', l: 'uni1', t: 'proficiency', d: 7, p: SLEEP_PASSAGE,
    q: 'What is the author\'s purpose in mentioning the study of students who learned a list of words?',
    ch: ['To prove that students are lazy.', 'To provide evidence that sleep helps strengthen memory.', 'To show that staying awake improves concentration.', 'To criticize the way scientists conduct research.'], a: 1,
    e: 'ผู้เขียนยกงานวิจัยนี้เป็นหลักฐานสนับสนุนประเด็นก่อนหน้าว่า สมองจัดระเบียบและเสริมความจำระหว่างนอนหลับ (strengthening important memories)\nนักเรียนที่ได้นอนจำคำศัพท์ได้มากกว่านักเรียนที่ไม่ได้นอน' },
  { k: 'e-rea-05', s: 'english', c: 'reading', l: 'uni1', t: 'proficiency', d: 8, p: SLEEP_PASSAGE,
    q: 'Based on the passage, the author would most likely advise students preparing for an exam to ______.',
    ch: ['study all night without sleeping', 'get enough sleep after studying', 'avoid studying vocabulary lists', 'sleep before studying instead of after'], a: 1,
    e: 'ประโยคสุดท้ายระบุว่าผลการวิจัย "challenge the common habit of sacrificing sleep to study late into the night"\nแสดงว่าผู้เขียนไม่เห็นด้วยกับการอดนอนอ่านหนังสือ และน่าจะแนะนำให้นอนหลับให้เพียงพอหลังเรียน' },

  { k: 'e-con-01', s: 'english', c: 'conversation', l: 'primary', t: 'proficiency', d: 1,
    q: 'A: "How are you today?"\nB: "______"',
    ch: ['I\'m fine, thank you.', 'I\'m ten years old.', 'Yes, I am.', 'It\'s Monday.'], a: 0,
    e: 'How are you? เป็นการถามสารทุกข์สุกดิบ คำตอบที่เหมาะสมคือ I\'m fine, thank you.\nตัวเลือกอื่นตอบคำถามอื่น เช่น อายุ (How old are you?) หรือวัน (What day is it?)' },
  { k: 'e-con-02', s: 'english', c: 'conversation', l: 'm2', t: 'lower_secondary', d: 3,
    q: 'A: "Would you mind opening the window?"\nB: "______ It\'s really hot in here."',
    ch: ['Yes, I would.', 'Not at all.', 'No, I wouldn\'t open it.', 'Yes, please.'], a: 1,
    e: 'Would you mind ...? แปลตรงตัวว่า "คุณจะรังเกียจไหมถ้า..." หากยินดีทำให้ต้องตอบเชิงปฏิเสธ เช่น Not at all. / Of course not.\nการตอบ Yes, I would. หมายถึง "รังเกียจ" ซึ่งขัดกับประโยคต่อมาที่บอกว่าร้อนมาก' },
  { k: 'e-con-03', s: 'english', c: 'conversation', l: 'm5', t: 'tcas', d: 4,
    q: 'A: "I\'m terribly sorry I\'m late. The traffic was awful."\nB: "______ The meeting hasn\'t started yet."',
    ch: ['That\'s too bad.', 'Never mind.', 'You\'re welcome.', 'Congratulations!'], a: 1,
    e: 'เมื่อมีคนขอโทษ คำตอบที่เหมาะสมเพื่อบอกว่าไม่เป็นไรคือ Never mind. / No problem. / That\'s all right.\nYou\'re welcome ใช้ตอบคำขอบคุณ ไม่ใช่คำขอโทษ' },

  /* ============================== SCIENCE ============================== */
  { k: 's-phy-01', s: 'science', c: 'physics', l: 'm3', t: 'lower_secondary', d: 3,
    q: 'รถยนต์คันหนึ่งออกตัวจากหยุดนิ่งด้วยความเร่งคงตัว 2 m/s² เป็นเวลา 5 วินาที รถเคลื่อนที่ได้ระยะทางกี่เมตร',
    ch: ['10 m', '20 m', '25 m', '50 m'], a: 2,
    e: 'ใช้สมการ s = ut + ½at² โดย u = 0, a = 2 m/s², t = 5 s\ns = 0 + ½ × 2 × 5² = 25 เมตร' },
  { k: 's-phy-02', s: 'science', c: 'physics', l: 'm4', t: 'upper_secondary', d: 2,
    q: 'วัตถุมวล 2 กิโลกรัม ถูกแรงลัพธ์ขนาด 10 นิวตันกระทำ วัตถุจะมีความเร่งเท่าใด',
    ch: ['0.2 m/s²', '5 m/s²', '12 m/s²', '20 m/s²'], a: 1,
    e: 'ใช้กฎการเคลื่อนที่ข้อที่ 2 ของนิวตัน: ΣF = ma\na = F/m = 10/2 = 5 m/s²' },
  { k: 's-phy-03', s: 'science', c: 'physics', l: 'm5', t: 'tcas', d: 5,
    q: 'ตัวต้านทาน 6 Ω และ 3 Ω ต่อกันแบบขนาน แล้วนำไปต่ออนุกรมกับตัวต้านทาน 4 Ω และแบตเตอรี่ 12 V (ไม่คิดความต้านทานภายใน) กระแสไฟฟ้าที่ออกจากแบตเตอรี่มีค่ากี่แอมแปร์',
    ch: ['1 A', '1.5 A', '2 A', '3 A'], a: 2,
    e: 'ความต้านทานขนาน: R∥ = (6 × 3)/(6 + 3) = 2 Ω\nความต้านทานรวม: R = 2 + 4 = 6 Ω\nกระแส I = V/R = 12/6 = 2 A' },
  { k: 's-phy-04', s: 'science', c: 'physics', l: 'm6', t: 'posn', d: 7,
    q: 'ดาวเทียมดวงหนึ่งโคจรรอบโลกเป็นวงกลมรัศมี r มีคาบ T ถ้าดาวเทียมอีกดวงโคจรที่รัศมี 4r จะมีคาบเท่าใด',
    ch: ['2T', '4T', '8T', '16T'], a: 2,
    e: 'จากกฎข้อที่ 3 ของเคปเลอร์ (หรือจากแรงโน้มถ่วงเป็นแรงสู่ศูนย์กลาง): T² ∝ r³\nT₂/T₁ = (r₂/r₁)^(3/2) = 4^(3/2) = 8\nดังนั้นคาบใหม่ = 8T' },
  { k: 's-phy-05', s: 'science', c: 'physics', l: 'm4', t: 'competitive', d: 5,
    q: 'ขว้างลูกบอลในแนวระดับจากหน้าผาสูง 45 เมตร ด้วยอัตราเร็ว 20 m/s ลูกบอลตกห่างจากฐานหน้าผากี่เมตร (g = 10 m/s², ไม่คิดแรงต้านอากาศ)',
    ch: ['30 m', '45 m', '60 m', '90 m'], a: 2,
    e: 'แนวดิ่ง: h = ½gt² → 45 = 5t² → t = 3 s\nแนวระดับ (ความเร็วคงตัว): x = vt = 20 × 3 = 60 เมตร' },
  { k: 's-phy-06', s: 'science', c: 'physics', l: 'primary', t: 'proficiency', d: 1,
    q: 'ข้อใดเป็นตัวนำไฟฟ้าที่ดี',
    ch: ['ยาง', 'พลาสติก', 'ทองแดง', 'ไม้แห้ง'], a: 2,
    e: 'โลหะ เช่น ทองแดง มีอิเล็กตรอนอิสระจำนวนมาก จึงนำไฟฟ้าได้ดี สายไฟจึงทำจากทองแดง\nส่วนยาง พลาสติก และไม้แห้ง เป็นฉนวนไฟฟ้า' },

  { k: 's-che-01', s: 'science', c: 'chemistry', l: 'm4', t: 'upper_secondary', d: 3,
    q: 'ธาตุโซเดียม ²³₁₁Na มีจำนวนโปรตอนและนิวตรอนอย่างละเท่าใด',
    ch: ['โปรตอน 11 นิวตรอน 11', 'โปรตอน 11 นิวตรอน 12', 'โปรตอน 12 นิวตรอน 11', 'โปรตอน 23 นิวตรอน 11'], a: 1,
    e: 'เลขอะตอม (ตัวล่าง) = จำนวนโปรตอน = 11\nเลขมวล (ตัวบน) = โปรตอน + นิวตรอน = 23\nจำนวนนิวตรอน = 23 − 11 = 12' },
  { k: 's-che-02', s: 'science', c: 'chemistry', l: 'm4', t: 'upper_secondary', d: 4,
    q: 'โซเดียมไฮดรอกไซด์ (NaOH) 0.5 โมล มีมวลกี่กรัม (มวลอะตอม Na = 23, O = 16, H = 1)',
    ch: ['10 g', '20 g', '40 g', '80 g'], a: 1,
    e: 'มวลโมเลกุล NaOH = 23 + 16 + 1 = 40 g/mol\nมวล = จำนวนโมล × มวลโมเลกุล = 0.5 × 40 = 20 กรัม' },
  { k: 's-che-03', s: 'science', c: 'chemistry', l: 'm5', t: 'tcas', d: 5,
    q: 'สารละลายกรดไฮโดรคลอริก (HCl) เข้มข้น 0.01 mol/dm³ มี pH เท่าใด (กำหนดให้ HCl แตกตัวได้ 100%)',
    ch: ['1', '2', '12', '0.01'], a: 1,
    e: 'HCl เป็นกรดแก่ แตกตัวสมบูรณ์ → [H₃O⁺] = 0.01 = 10⁻² mol/dm³\npH = −log[H₃O⁺] = −log(10⁻²) = 2' },
  { k: 's-che-04', s: 'science', c: 'chemistry', l: 'm6', t: 'posn', d: 7,
    q: 'สารละลายบัฟเฟอร์ประกอบด้วย CH₃COOH 0.1 mol/dm³ และ CH₃COONa 0.1 mol/dm³ (Ka ของ CH₃COOH = 1.8 × 10⁻⁵, log 1.8 ≈ 0.26) สารละลายนี้มี pH ประมาณเท่าใด',
    ch: ['2.87', '4.74', '7.00', '9.26'], a: 1,
    e: 'ใช้สมการเฮนเดอร์สัน–ฮัสเซลบัลค์: pH = pKa + log([A⁻]/[HA])\npKa = −log(1.8 × 10⁻⁵) = 5 − 0.26 = 4.74\nเนื่องจาก [A⁻] = [HA] → log(1) = 0 ดังนั้น pH = 4.74' },
  { k: 's-che-05', s: 'science', c: 'chemistry', l: 'm5', t: 'posn', d: 6,
    q: 'เลขออกซิเดชันของโครเมียม (Cr) ในโพแทสเซียมไดโครเมต K₂Cr₂O₇ คือเท่าใด',
    ch: ['+3', '+4', '+6', '+7'], a: 2,
    e: 'ให้เลขออกซิเดชันของ Cr = x โดย K = +1 และ O = −2\n2(+1) + 2x + 7(−2) = 0 → 2 + 2x − 14 = 0 → x = +6' },
  { k: 's-che-06', s: 'science', c: 'chemistry', l: 'm3', t: 'lower_secondary', d: 3,
    q: 'เมื่อดุลสมการการเผาไหม้โพรเพน C₃H₈ + O₂ → CO₂ + H₂O ด้วยเลขสัมประสิทธิ์จำนวนเต็มน้อยที่สุด เลขสัมประสิทธิ์หน้า O₂ คือเท่าใด',
    ch: ['3', '4', '5', '7'], a: 2,
    e: 'ดุล C: ได้ 3CO₂ / ดุล H: ได้ 4H₂O\nนับ O ด้านขวา = 3(2) + 4(1) = 10 อะตอม → ต้องใช้ 5O₂\nสมการดุล: C₃H₈ + 5O₂ → 3CO₂ + 4H₂O' },

  { k: 's-bio-01', s: 'science', c: 'biology', l: 'm1', t: 'lower_secondary', d: 1,
    q: 'ออร์แกเนลล์ใดทำหน้าที่สลายสารอาหารเพื่อสร้างพลังงานในรูป ATP ให้แก่เซลล์',
    ch: ['ไรโบโซม', 'ไมโทคอนเดรีย', 'นิวเคลียส', 'กอลจิคอมเพล็กซ์'], a: 1,
    e: 'ไมโทคอนเดรีย (Mitochondria) เป็นแหล่งเกิดการหายใจระดับเซลล์ สร้าง ATP ได้มากที่สุด จึงได้ชื่อว่า "โรงไฟฟ้าของเซลล์"\nไรโบโซมสร้างโปรตีน นิวเคลียสควบคุมการทำงานของเซลล์ กอลจิคอมเพล็กซ์บรรจุและส่งสาร' },
  { k: 's-bio-02', s: 'science', c: 'biology', l: 'm4', t: 'upper_secondary', d: 3,
    q: 'เมื่อผสมพันธุ์พืชที่มีจีโนไทป์ Aa กับ Aa รุ่นลูกจะมีจีโนไทป์ aa คิดเป็นสัดส่วนเท่าใด',
    ch: ['1/4', '1/2', '3/4', '0'], a: 0,
    e: 'สร้างตารางพันเนตต์: เซลล์สืบพันธุ์ของแต่ละต้นคือ A และ a\nรุ่นลูก: AA : Aa : aa = 1 : 2 : 1\nสัดส่วนของ aa = 1/4' },
  { k: 's-bio-03', s: 'science', c: 'biology', l: 'm6', t: 'tcas', d: 5,
    q: 'DNA สายหนึ่งมีลำดับเบส 5′-ATGCCA-3′ สายคู่สม (Complementary strand) ของ DNA สายนี้เมื่อเขียนจากปลาย 5′ ไป 3′ คือข้อใด',
    ch: ['5′-TACGGT-3′', '5′-TGGCAT-3′', '5′-UACGGU-3′', '5′-ATGCCA-3′'], a: 1,
    e: 'เบสคู่สม: A–T และ C–G สายคู่สมวางตัวสวนทิศ (antiparallel)\nเขียนคู่สมตามลำดับเดิมได้ 3′-TACGGT-5′\nเมื่อกลับเขียนจาก 5′ → 3′ จะได้ 5′-TGGCAT-3′\n(ตัวเลือกที่มี U เป็นของ RNA ไม่ใช่ DNA)' },
  { k: 's-bio-04', s: 'science', c: 'biology', l: 'm6', t: 'posn', d: 7,
    q: 'ประชากรหนึ่งอยู่ในสมดุลฮาร์ดี–ไวน์เบิร์ก พบว่ามีฟีโนไทป์ลักษณะด้อย (aa) ร้อยละ 16 ความถี่ของจีโนไทป์ Aa ในประชากรนี้เป็นเท่าใด',
    ch: ['0.24', '0.36', '0.48', '0.84'], a: 2,
    e: 'จาก q² = 0.16 → q = 0.4 และ p = 1 − q = 0.6\nความถี่ของ Aa = 2pq = 2 × 0.6 × 0.4 = 0.48' },
  { k: 's-bio-05', s: 'science', c: 'biology', l: 'primary', t: 'proficiency', d: 1,
    q: 'พืชสร้างอาหารเองได้โดยกระบวนการใด',
    ch: ['การหายใจ', 'การสังเคราะห์ด้วยแสง', 'การคายน้ำ', 'การย่อยอาหาร'], a: 1,
    e: 'การสังเคราะห์ด้วยแสง (Photosynthesis): พืชใช้แสง น้ำ และคาร์บอนไดออกไซด์ สร้างน้ำตาลกลูโคสและปล่อยแก๊สออกซิเจน\n6CO₂ + 6H₂O → C₆H₁₂O₆ + 6O₂ (โดยมีแสงและคลอโรฟิลล์)' },

  { k: 's-ear-01', s: 'science', c: 'earth_space', l: 'm2', t: 'lower_secondary', d: 1,
    q: 'ดาวเคราะห์ดวงใดมีขนาดใหญ่ที่สุดในระบบสุริยะ',
    ch: ['ดาวเสาร์', 'ดาวพฤหัสบดี', 'ดาวเนปจูน', 'โลก'], a: 1,
    e: 'ดาวพฤหัสบดี (Jupiter) มีเส้นผ่านศูนย์กลางประมาณ 11 เท่าของโลก และมีมวลมากกว่าดาวเคราะห์ดวงอื่นทั้งหมดรวมกัน' },
  { k: 's-ear-02', s: 'science', c: 'earth_space', l: 'm5', t: 'upper_secondary', d: 3,
    q: 'ชั้นโอโซนซึ่งช่วยดูดกลืนรังสีอัลตราไวโอเลตส่วนใหญ่ อยู่ในบรรยากาศชั้นใด',
    ch: ['โทรโพสเฟียร์', 'สตราโตสเฟียร์', 'มีโซสเฟียร์', 'เทอร์โมสเฟียร์'], a: 1,
    e: 'แก๊สโอโซนหนาแน่นมากที่สุดในชั้นสตราโตสเฟียร์ (ประมาณ 15–35 กม. จากผิวโลก)\nการดูดกลืนรังสี UV ทำให้อุณหภูมิในชั้นนี้สูงขึ้นตามความสูง' },
  { k: 's-ear-03', s: 'science', c: 'earth_space', l: 'm6', t: 'posn', d: 6,
    q: 'ดาวฤกษ์ดวงหนึ่งมีมุมแพรัลแลกซ์ 0.1 พิลิปดา (arcsecond) ดาวดวงนี้อยู่ห่างจากโลกประมาณกี่พาร์เซก',
    ch: ['0.1 pc', '1 pc', '10 pc', '100 pc'], a: 2,
    e: 'ระยะทาง (พาร์เซก) = 1 / มุมแพรัลแลกซ์ (พิลิปดา)\nd = 1 / 0.1 = 10 พาร์เซก (ประมาณ 32.6 ปีแสง)' },
  { k: 's-ear-04', s: 'science', c: 'earth_space', l: 'm3', t: 'competitive', d: 4,
    q: 'การเกิดฤดูกาลบนโลกมีสาเหตุหลักมาจากข้อใด',
    ch: ['ระยะห่างระหว่างโลกกับดวงอาทิตย์ที่เปลี่ยนไป', 'แกนหมุนของโลกเอียงประมาณ 23.5° ขณะโคจรรอบดวงอาทิตย์', 'การหมุนรอบตัวเองของโลก', 'การเกิดจุดมืดบนดวงอาทิตย์'], a: 1,
    e: 'แกนโลกเอียงประมาณ 23.5° ทำให้แต่ละซีกโลกได้รับแสงอาทิตย์ทำมุมและช่วงกลางวันยาวต่างกันในแต่ละช่วงของปี จึงเกิดฤดูกาล\nความเข้าใจผิดที่พบบ่อย: ระยะห่างไม่ใช่สาเหตุหลัก (โลกอยู่ใกล้ดวงอาทิตย์ที่สุดในเดือนมกราคม ซึ่งเป็นฤดูหนาวของซีกโลกเหนือ)' },
  { k: 's-ear-05', s: 'science', c: 'earth_space', l: 'uni1', t: 'posn', d: 8,
    q: 'ดาวฤกษ์ที่มีอุณหภูมิผิว 6,000 K มีความยาวคลื่นที่ให้ความเข้มแสงสูงสุดประมาณ 480 nm ถ้าดาวอีกดวงมีอุณหภูมิผิว 12,000 K ความยาวคลื่นที่ให้ความเข้มสูงสุดจะเป็นประมาณเท่าใด',
    ch: ['120 nm', '240 nm', '960 nm', '1920 nm'], a: 1,
    e: 'ใช้กฎการกระจัดของวีน (Wien\'s displacement law): λmax × T = ค่าคงที่\nเมื่ออุณหภูมิเพิ่มเป็น 2 เท่า λmax จะลดลงครึ่งหนึ่ง\nλmax = 480 / 2 = 240 nm (อยู่ในช่วงอัลตราไวโอเลต ดาวจึงดูเป็นสีขาวอมน้ำเงิน)' },
];

/* ------------------------------------------------------------------ */
/* Init                                                                */
/* ------------------------------------------------------------------ */
async function seedShop(db) {
  await db.batch(SHOP_ITEMS.map((it, i) => [
    `INSERT INTO ShopItems (item_key, category, name, description, price, rarity, preview, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_key) DO UPDATE SET category=excluded.category, name=excluded.name,
       description=excluded.description, price=excluded.price, rarity=excluded.rarity,
       preview=excluded.preview, sort_order=excluded.sort_order`,
    [it.key, it.cat, it.name, it.desc, it.price, it.rarity, it.preview, i],
  ]));
}

async function seedQuestions(db) {
  const results = await db.batch(QUESTIONS.map((q) => [
    `INSERT OR IGNORE INTO Questions
      (seed_key, subject, subcategory, education_level, exam_type, difficulty, question_text, passage, choices, correct_index, explanation, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [q.k, q.s, q.c, q.l, q.t, q.d, q.q, q.p || null, JSON.stringify(q.ch), q.a, q.e, q.src || 'คลังข้อสอบมาตรฐาน'],
  ]));
  return results.reduce((n, r) => n + r.changes, 0);
}

async function seedAdmin(db) {
  const existing = await db.get('SELECT id FROM Users WHERE username = ?', ['admin']);
  if (existing) {
    // Changing ADMIN_PASSWORD on the host and restarting updates the admin password
    if (process.env.ADMIN_PASSWORD) {
      const { hash, salt } = hashPassword(process.env.ADMIN_PASSWORD);
      await db.run('UPDATE Users SET password_hash = ?, password_salt = ? WHERE id = ?', [hash, salt, existing.id]);
    }
    return false;
  }
  const password = process.env.ADMIN_PASSWORD || 'admin1234';
  const { hash, salt } = hashPassword(password);
  await db.run(
    `INSERT INTO Users (username, password_hash, password_salt, display_name, avatar, role, coins)
     VALUES (?, ?, ?, ?, ?, 'admin', 5000)`,
    ['admin', hash, salt, 'ผู้ดูแลระบบ', '🛡️']
  );
  return true;
}

async function initDatabase() {
  const db = openDatabase();
  let step = 'connect';
  let added = 0;
  let adminCreated = false;
  try {
    // Each step is labelled so hosting logs show exactly where a failure happened
    await db.get('SELECT 1 AS ok');
    step = 'create tables';
    await db.exec(SCHEMA);
    step = 'seed shop items';
    await seedShop(db);
    step = 'seed questions';
    added = await seedQuestions(db);
    step = 'seed admin';
    adminCreated = await seedAdmin(db);
    step = 'clean sessions';
    await db.run("DELETE FROM Sessions WHERE expires_at < datetime('now')");
  } catch (err) {
    console.error(`[db] failed at step "${step}" using ${db.kind} ${db.file}: ${err.message}`);
    if (db.kind === 'libsql' && step === 'connect') {
      console.error('[db] เชื่อมต่อ Turso ไม่ได้: ตรวจว่า TURSO_AUTH_TOKEN เป็นโทเคนของฐานข้อมูลนี้ (สร้างจากหน้าฐานข้อมูลใน Turso) และยังไม่ถูกยกเลิก');
    }
    throw err;
  }
  const { n } = await db.get('SELECT COUNT(*) AS n FROM Questions');
  console.log(`[db] ${db.kind === 'libsql' ? 'Turso/libSQL' : 'SQLite file'} ${db.file} ready - ${n} questions (${added} newly seeded)`);
  if (adminCreated) {
    console.log(`[db] admin account created -> username: admin / password: ${process.env.ADMIN_PASSWORD ? '(ADMIN_PASSWORD env)' : 'admin1234'}  (change it!)`);
  }
  return db;
}

/* ------------------------------------------------------------------ */
/* Admin / Debug database dump                                         */
/* ------------------------------------------------------------------ */
const DUMP_TABLES = ['Users', 'ExamHistory', 'UserInventory', 'ShopItems', 'Questions', 'Sessions', 'ExamSessions'];
const JSON_COLUMNS = { Questions: ['choices'], ExamHistory: ['details', 'subcategories'] };

async function dumpDatabase(db, { includeDetails = false } = {}) {
  const tables = {};
  for (const table of DUMP_TABLES) {
    let rows = await db.all(`SELECT * FROM ${table} ORDER BY 1`);
    rows = rows.map((row) => {
      const out = { ...row };
      if (table === 'Users') {
        out.password_hash = '[redacted]';
        out.password_salt = '[redacted]';
      }
      if (table === 'Sessions') out.token = `${String(row.token).slice(0, 6)}…[redacted]`;
      // In-progress exams contain answer keys, so only a summary is shown
      if (table === 'ExamSessions') out.data = '[hidden - contains answer keys]';
      for (const col of JSON_COLUMNS[table] || []) {
        if (col === 'details' && !includeDetails) {
          out.details = '[omitted - add ?details=1 to include]';
        } else {
          try { out[col] = JSON.parse(row[col]); } catch (e) { /* keep raw string */ }
        }
      }
      return out;
    });
    tables[table] = { count: rows.length, rows };
  }
  // A convenient joined view of each user's purchased items
  const inventoryView = await db.all(
    `SELECT u.id AS user_id, u.username, s.item_key, s.category, s.name, s.price, i.purchased_at
       FROM UserInventory i JOIN Users u ON u.id = i.user_id JOIN ShopItems s ON s.id = i.item_id
      ORDER BY u.id, s.category, s.sort_order`
  );
  return {
    generated_at: new Date().toISOString(),
    database_file: db.file,
    tables,
    views: { user_inventory_joined: inventoryView },
  };
}

/**
 * Registers GET /api/admin/db-dump on an Express app.
 * canAccess(req) decides whether the request may read the dump.
 */
function registerDbDumpRoute(app, db, canAccess) {
  app.get('/api/admin/db-dump', async (req, res, next) => {
    try {
      if (!canAccess(req)) {
        return res.status(403).json({ error: 'ไม่มีสิทธิ์เข้าถึงข้อมูลฐานข้อมูล (ต้องเป็นผู้ดูแลระบบหรือระบุ ?key=ADMIN_KEY)' });
      }
      const dump = await dumpDatabase(db, { includeDetails: req.query.details === '1' });
      if (req.query.table && dump.tables[req.query.table]) {
        return res.json({ generated_at: dump.generated_at, table: req.query.table, ...dump.tables[req.query.table] });
      }
      return res.json(dump);
    } catch (err) {
      return next(err);
    }
  });
}

module.exports = {
  initDatabase, hashPassword, verifyPassword, dumpDatabase, registerDbDumpRoute,
  DB_PATH, QUESTIONS, SHOP_ITEMS,
};
