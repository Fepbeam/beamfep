/**
 * app-core.js
 * The ScholarQuest REST API as an Express app: authentication, exam engine,
 * gamification, shop, leaderboard, activity feed and admin tools.
 *
 * Shared by both entry points:
 *  - server.js  (Node.js: static files + Socket.io push updates)
 *  - worker.js  (Cloudflare Workers: static assets + polling updates)
 */
const crypto = require('crypto');
const express = require('express');
const { hashPassword, verifyPassword, registerDbDumpRoute } = require('./database');

const SESSION_DAYS = 30;
const ONLINE_WINDOW_MS = 2 * 60 * 1000;
const ACTIVITY_KEEP_MS = 24 * 60 * 60 * 1000;
const EXAM_SESSION_TTL_MS = 6 * 60 * 60 * 1000;

/* ================================================================== */
/* Static metadata (Thai labels)                                       */
/* ================================================================== */
const SUBJECTS = {
  math: {
    name: 'คณิตศาสตร์', icon: '📐',
    subcategories: {
      algebra: 'พีชคณิต', geometry: 'เรขาคณิต', calculus: 'แคลคูลัส',
      probability: 'ความน่าจะเป็นและสถิติ', number_theory: 'ทฤษฎีจำนวน', combinatorics: 'คอมบินาทอริก',
    },
  },
  english: {
    name: 'ภาษาอังกฤษ', icon: '🔤',
    subcategories: {
      grammar: 'ไวยากรณ์และโครงสร้าง', reading: 'การอ่านจับใจความ', vocabulary: 'คำศัพท์และสำนวน',
      error_identification: 'หาจุดผิด', conversation: 'บทสนทนา',
    },
  },
  science: {
    name: 'วิทยาศาสตร์', icon: '🔬',
    subcategories: {
      physics: 'ฟิสิกส์', chemistry: 'เคมี', biology: 'ชีววิทยา', earth_space: 'โลก ดาราศาสตร์ และอวกาศ',
    },
  },
};

const EDUCATION_LEVELS = [
  { key: 'primary', name: 'ประถมศึกษา', group: 'ประถมศึกษา' },
  { key: 'm1', name: 'มัธยมศึกษาปีที่ 1 (ม.1)', group: 'มัธยมศึกษา' },
  { key: 'm2', name: 'มัธยมศึกษาปีที่ 2 (ม.2)', group: 'มัธยมศึกษา' },
  { key: 'm3', name: 'มัธยมศึกษาปีที่ 3 (ม.3)', group: 'มัธยมศึกษา' },
  { key: 'm4', name: 'มัธยมศึกษาปีที่ 4 (ม.4)', group: 'มัธยมศึกษา' },
  { key: 'm5', name: 'มัธยมศึกษาปีที่ 5 (ม.5)', group: 'มัธยมศึกษา' },
  { key: 'm6', name: 'มัธยมศึกษาปีที่ 6 (ม.6)', group: 'มัธยมศึกษา' },
  { key: 'uni1', name: 'มหาวิทยาลัย ปี 1', group: 'มหาวิทยาลัย' },
  { key: 'uni2', name: 'มหาวิทยาลัย ปี 2', group: 'มหาวิทยาลัย' },
  { key: 'uni3', name: 'มหาวิทยาลัย ปี 3', group: 'มหาวิทยาลัย' },
  { key: 'uni4', name: 'มหาวิทยาลัย ปี 4', group: 'มหาวิทยาลัย' },
];

const EXAM_TYPES = [
  { key: 'posn', name: 'สอวน. / โอลิมปิกวิชาการ' },
  { key: 'tcas', name: 'สอบเข้ามหาวิทยาลัย (TCAS / A-Level / TGAT-TPAT)' },
  { key: 'upper_secondary', name: 'สอบระดับ ม.ปลาย' },
  { key: 'lower_secondary', name: 'สอบระดับ ม.ต้น' },
  { key: 'proficiency', name: 'สอบวัดความรู้ทางวิชาการ' },
  { key: 'competitive', name: 'ข้อสอบแข่งขันทั่วไป' },
];

const DIFFICULTY_LABELS = {
  1: 'ง่ายมาก', 2: 'ง่าย', 3: 'ค่อนข้างง่าย', 4: 'ปานกลาง', 5: 'ปานกลางค่อนยาก',
  6: 'ยาก', 7: 'ยากมาก', 8: 'ระดับแข่งขัน', 9: 'ระดับโอลิมปิก', 10: 'ระดับโอลิมปิก/สุดโหด',
};

const SHOP_CATEGORIES = {
  theme: 'ธีมตกแต่งหน้าเว็บ',
  frame: 'กรอบโปรไฟล์',
  effect: 'เอฟเฟกต์ชื่อบนกระดานจัดอันดับ',
  particle: 'เอฟเฟกต์อนุภาคพื้นหลัง',
};

const AVATARS = ['🎓', '🦉', '🐯', '🐼', '🦊', '🐱', '🐶', '🐲', '🦄', '🐧', '🤖', '👩‍🔬', '👨‍💻', '🧑‍🚀', '🧙', '🥷', '🦸', '🌟', '🚀', '📚'];

/** Titles are derived from user statistics; `check` decides if a title is unlocked. */
const TITLES = [
  { key: 'novice', name: 'ผู้เริ่มต้นแห่งการเรียนรู้', icon: '🌱', tier: 1, requirement: 'ได้รับทันทีเมื่อสมัครสมาชิก', check: () => true },
  { key: 'diligent', name: 'นักเรียนผู้ขยันหมั่นเพียร', icon: '📖', tier: 1, requirement: 'ถึงเลเวล 3', check: (u) => u.level >= 3 },
  { key: 'seeker', name: 'นักแสวงหาความรู้', icon: '🔍', tier: 2, requirement: 'ตอบถูกสะสม 25 ข้อ', check: (u) => u.total_correct >= 25 },
  { key: 'exam_warrior', name: 'นักรบสนามสอบ', icon: '⚔️', tier: 2, requirement: 'ทำสอบจำลองครบ 5 ครั้ง', check: (u) => u.mock_count >= 5 },
  { key: 'math_warrior', name: 'จอมยุทธ์คณิตศาสตร์', icon: '📐', tier: 2, requirement: 'ตอบคณิตศาสตร์ถูกสะสม 15 ข้อ', check: (u) => u.math_correct >= 15 },
  { key: 'english_master', name: 'เซียนภาษาอังกฤษ', icon: '🔤', tier: 2, requirement: 'ตอบภาษาอังกฤษถูกสะสม 15 ข้อ', check: (u) => u.english_correct >= 15 },
  { key: 'science_sage', name: 'นักวิทยาศาสตร์รุ่นเยาว์', icon: '🔬', tier: 2, requirement: 'ตอบวิทยาศาสตร์ถูกสะสม 15 ข้อ', check: (u) => u.science_correct >= 15 },
  { key: 'fearless', name: 'ผู้ไม่หวั่นโจทย์ยาก', icon: '🛡️', tier: 3, requirement: 'ตอบถูกโจทย์ความยากระดับ 7 ขึ้นไป', check: (u) => u.hardest_cleared >= 7 },
  { key: 'posn_conqueror', name: 'ผู้พิชิตข้อสอบ สอวน.', icon: '🏆', tier: 3, requirement: 'ตอบข้อสอบแนว สอวน. ถูกสะสม 10 ข้อ', check: (u) => u.posn_correct >= 10 },
  { key: 'exam_king', name: 'เจ้าแห่งสนามสอบ', icon: '👑', tier: 3, requirement: 'ได้คะแนนสอบจำลอง 90% ขึ้นไป (อย่างน้อย 5 ข้อ)', check: (u) => u.best_mock_percent >= 90 },
  { key: 'polymath', name: 'ผู้รอบรู้สามศาสตร์', icon: '🧠', tier: 4, requirement: 'ตอบถูกทุกวิชา วิชาละ 10 ข้อขึ้นไป', check: (u) => u.math_correct >= 10 && u.english_correct >= 10 && u.science_correct >= 10 },
  { key: 'siam_sage', name: 'ปราชญ์แห่งสยาม', icon: '🏯', tier: 4, requirement: 'ถึงเลเวล 15', check: (u) => u.level >= 15 },
  { key: 'olympiad_legend', name: 'ตำนานระดับโอลิมปิก', icon: '🌠', tier: 5, requirement: 'ตอบถูกโจทย์ระดับ 10 และถึงเลเวล 10', check: (u) => u.hardest_cleared >= 10 && u.level >= 10 },
];
const TITLE_MAP = Object.fromEntries(TITLES.map((t) => [t.key, t]));

/* ================================================================== */
/* Reward & level formulas                                             */
/* ================================================================== */
const MOCK_MULTIPLIER = 1.5;
const xpForDifficulty = (d) => Math.round(10 * Math.pow(1.4, d - 1));
const coinsForDifficulty = (d) => Math.round(3 * Math.pow(1.35, d - 1));
const xpToNextLevel = (level) => Math.round(100 * Math.pow(level, 1.6));

function levelInfo(xp) {
  let level = 1;
  let remaining = xp;
  while (remaining >= xpToNextLevel(level)) {
    remaining -= xpToNextLevel(level);
    level += 1;
  }
  const needed = xpToNextLevel(level);
  return { level, xpIntoLevel: remaining, xpForNext: needed, percent: Math.floor((remaining / needed) * 100) };
}

const unlockedTitleKeys = (u) => TITLES.filter((t) => t.check(u)).map((t) => t.key);

/* ================================================================== */
/* Helpers                                                             */
/* ================================================================== */
class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const clampInt = (v, min, max, fallback) => {
  const n = Number.parseInt(v, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};
const isValidSubject = (s) => s === 'all' || Object.prototype.hasOwnProperty.call(SUBJECTS, s);
const isValidLevel = (l) => l === 'all' || EDUCATION_LEVELS.some((x) => x.key === l);
const isValidExamType = (t) => t === 'all' || EXAM_TYPES.some((x) => x.key === t);

function publicUser(u) {
  const info = levelInfo(u.xp);
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    avatar: u.avatar,
    role: u.role,
    xp: u.xp,
    level: info.level,
    levelProgress: info,
    coins: u.coins,
    stats: {
      totalAnswered: u.total_answered,
      totalCorrect: u.total_correct,
      accuracy: u.total_answered ? Math.round((u.total_correct / u.total_answered) * 100) : 0,
      mathCorrect: u.math_correct,
      englishCorrect: u.english_correct,
      scienceCorrect: u.science_correct,
      posnCorrect: u.posn_correct,
      hardestCleared: u.hardest_cleared,
      bestMockPoints: u.best_mock_points,
      bestMockPercent: u.best_mock_percent,
      mockCount: u.mock_count,
    },
    equipped: {
      title: u.equipped_title,
      theme: u.equipped_theme || 'theme_default',
      frame: u.equipped_frame,
      effect: u.equipped_effect,
      particle: u.equipped_particle,
    },
    unlockedTitles: unlockedTitleKeys(u),
    createdAt: u.created_at,
  };
}

/** Realtime transport used when nothing pushes updates: clients poll /api/presence and /api/activity. */
function createPollingRealtime(db) {
  return {
    mode: 'poll',
    leaderboardChanged() {},
    activity() {},
    async online() {
      const rows = await db.all('SELECT id FROM Users WHERE last_seen_at > ?', [Date.now() - ONLINE_WINDOW_MS]);
      return { count: rows.length, ids: rows.map((r) => r.id) };
    },
  };
}

/* ================================================================== */
/* App factory                                                         */
/* ================================================================== */
/**
 * options:
 *  db        - a storage backend from lib/ (already initialized, or initialized by `ready`)
 *  config    - { adminKey, isProduction }
 *  realtime  - { mode, leaderboardChanged(), activity(event), online() } (defaults to polling)
 *  ready     - optional () => Promise awaited before each request (lazy init on Workers)
 */
function createApp({ db, config = {}, realtime, ready } = {}) {
  const ADMIN_KEY = config.adminKey || '';
  const IS_PRODUCTION = Boolean(config.isProduction);
  /** When no ADMIN_KEY is configured and we are not in production, the DB dump is open for easy debugging. */
  const DB_DUMP_OPEN = !ADMIN_KEY && !IS_PRODUCTION;
  const rt = realtime || createPollingRealtime(db);
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  if (ready) app.use(wrap(async (req, res, next) => { await ready(); next(); }));
  app.use(express.json({ limit: '2mb' }));
  // Express 5 leaves req.body undefined when there is no JSON body
  app.use((req, res, next) => { if (!req.body || typeof req.body !== 'object') req.body = {}; next(); });

  /* ---------------- Authentication middleware ---------------- */
  async function loadUserFromToken(token) {
    if (!token) return null;
    return db.get(
      `SELECT u.* FROM Sessions s JOIN Users u ON u.id = s.user_id
        WHERE s.token = ? AND s.expires_at > datetime('now')`,
      [token]
    );
  }

  app.use(wrap(async (req, res, next) => {
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
    req.token = token;
    req.user = await loadUserFromToken(token);
    // Presence: remember when each signed-in user was last active (at most one write per minute)
    if (req.user && (!req.user.last_seen_at || Date.now() - req.user.last_seen_at > 60 * 1000)) {
      req.user.last_seen_at = Date.now();
      await db.run('UPDATE Users SET last_seen_at = ? WHERE id = ?', [req.user.last_seen_at, req.user.id]);
    }
    next();
  }));

  const requireAuth = (req, res, next) => {
    if (!req.user) return next(new ApiError(401, 'กรุณาเข้าสู่ระบบก่อนใช้งาน'));
    return next();
  };
  const hasAdminKey = (req) => Boolean(ADMIN_KEY) && (req.query.key === ADMIN_KEY || req.get('x-admin-key') === ADMIN_KEY);
  const isAdmin = (req) => (req.user && req.user.role === 'admin') || hasAdminKey(req);
  const canReadDump = (req) => isAdmin(req) || DB_DUMP_OPEN;
  const requireAdmin = (req, res, next) => {
    if (!isAdmin(req)) return next(new ApiError(403, 'เฉพาะผู้ดูแลระบบเท่านั้น'));
    return next();
  };

  async function createSession(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    await db.run(
      `INSERT INTO Sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', ?))`,
      [token, userId, `+${SESSION_DAYS} days`]
    );
    return token;
  }

  /* ---------------- Activity feed & housekeeping ---------------- */
  const notifyLeaderboard = () => rt.leaderboardChanged();

  /** Records an activity (so polling clients can fetch it) and pushes it to connected sockets. */
  async function broadcastActivity(message, icon = '✨') {
    const event = { message, icon, at: Date.now() };
    rt.activity(event);
    try {
      await db.run('INSERT INTO ActivityLog (message, icon, created_at) VALUES (?, ?, ?)', [message, icon, event.at]);
    } catch (err) {
      console.error('[activity] failed to record', err.message);
    }
  }

  let lastHousekeeping = 0;
  /** Removes expired exam sessions and old activity; runs at most every 10 minutes, on demand. */
  async function housekeeping() {
    if (Date.now() - lastHousekeeping < 10 * 60 * 1000) return;
    lastHousekeeping = Date.now();
    await db.run('DELETE FROM ExamSessions WHERE started_at < ?', [Date.now() - EXAM_SESSION_TTL_MS]);
    await db.run('DELETE FROM ActivityLog WHERE created_at < ?', [Date.now() - ACTIVITY_KEEP_MS]);
  }

  /* ---------------- Reward engine ---------------- */
  /**
   * Applies XP/coins/stat changes atomically and reports level-ups and new titles.
   * delta: { xp, coins, answered, correct, math, english, science, posn, hardest, mockPoints, mockPercent, mockCompleted }
   */
  async function grantRewards(tx, userId, delta) {
    const before = await tx.get('SELECT * FROM Users WHERE id = ?', [userId]);
    // Relative updates keep concurrent requests from overwriting each other's rewards
    await tx.run(
      `UPDATE Users SET
         xp = xp + ?, coins = coins + ?,
         total_answered = total_answered + ?, total_correct = total_correct + ?,
         math_correct = math_correct + ?, english_correct = english_correct + ?, science_correct = science_correct + ?,
         posn_correct = posn_correct + ?, hardest_cleared = MAX(hardest_cleared, ?),
         best_mock_points = MAX(best_mock_points, ?), best_mock_percent = MAX(best_mock_percent, ?),
         mock_count = mock_count + ?
       WHERE id = ?`,
      [
        delta.xp || 0, delta.coins || 0,
        delta.answered || 0, delta.correct || 0,
        delta.math || 0, delta.english || 0, delta.science || 0,
        delta.posn || 0, delta.hardest || 0,
        delta.mockPoints || 0, delta.mockPercent || 0,
        delta.mockCompleted ? 1 : 0,
        userId,
      ]
    );
    const after = await tx.get('SELECT * FROM Users WHERE id = ?', [userId]);
    const newLevel = levelInfo(after.xp).level;
    if (newLevel !== after.level) {
      await tx.run('UPDATE Users SET level = ? WHERE id = ?', [newLevel, userId]);
      after.level = newLevel;
    }
    const beforeTitles = new Set(unlockedTitleKeys(before));
    const newTitles = unlockedTitleKeys(after)
      .filter((k) => !beforeTitles.has(k))
      .map((k) => ({ key: k, name: TITLE_MAP[k].name, icon: TITLE_MAP[k].icon }));
    return { before, after, levelBefore: before.level, levelAfter: newLevel, newTitles };
  }

  function statDeltaFor(question, correct) {
    return {
      answered: 1,
      correct: correct ? 1 : 0,
      math: correct && question.subject === 'math' ? 1 : 0,
      english: correct && question.subject === 'english' ? 1 : 0,
      science: correct && question.subject === 'science' ? 1 : 0,
      posn: correct && question.exam_type === 'posn' ? 1 : 0,
      hardest: correct ? question.difficulty : 0,
    };
  }

  function addDelta(a, b) {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) {
      out[k] = k === 'hardest' ? Math.max(out[k] || 0, v) : (out[k] || 0) + v;
    }
    return out;
  }

  async function announceProgress(user, grant) {
    if (grant.levelAfter > grant.levelBefore) {
      await broadcastActivity(`${user.display_name} เลื่อนขึ้นเป็นเลเวล ${grant.levelAfter}!`, '⬆️');
    }
    for (const t of grant.newTitles) await broadcastActivity(`${user.display_name} ปลดล็อกฉายา "${t.name}"`, t.icon);
    notifyLeaderboard();
  }

  /* ---------------- Question selection ---------------- */
  function normalizeFilters(body) {
    const subject = isValidSubject(body.subject) ? body.subject : 'all';
    let subcategories = Array.isArray(body.subcategories) ? body.subcategories : [];
    if (subject === 'all') subcategories = [];
    else subcategories = subcategories.filter((c) => SUBJECTS[subject].subcategories[c]);
    const educationLevel = isValidLevel(body.educationLevel) ? body.educationLevel : 'all';
    const examType = isValidExamType(body.examType) ? body.examType : 'all';
    let diffMin = clampInt(body.diffMin, 1, 10, 1);
    let diffMax = clampInt(body.diffMax, 1, 10, 10);
    if (diffMin > diffMax) [diffMin, diffMax] = [diffMax, diffMin];
    return { subject, subcategories, educationLevel, examType, diffMin, diffMax };
  }

  function buildWhere(f, { useLevel = true, useType = true, diffPad = 0 } = {}) {
    const clauses = [];
    const params = [];
    if (f.subject !== 'all') { clauses.push('subject = ?'); params.push(f.subject); }
    if (f.subcategories.length) {
      clauses.push(`subcategory IN (${f.subcategories.map(() => '?').join(',')})`);
      params.push(...f.subcategories);
    }
    if (useLevel && f.educationLevel !== 'all') { clauses.push('education_level = ?'); params.push(f.educationLevel); }
    if (useType && f.examType !== 'all') { clauses.push('exam_type = ?'); params.push(f.examType); }
    clauses.push('difficulty BETWEEN ? AND ?');
    params.push(Math.max(1, f.diffMin - diffPad), Math.min(10, f.diffMax + diffPad));
    return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
  }

  async function countQuestions(f) {
    const strict = buildWhere(f);
    const broad = buildWhere(f, { useLevel: false, useType: false, diffPad: 10 });
    const [a, b] = await Promise.all([
      db.get(`SELECT COUNT(*) AS n FROM Questions ${strict.sql}`, strict.params),
      db.get(`SELECT COUNT(*) AS n FROM Questions ${broad.sql}`, broad.params),
    ]);
    return { exact: a.n, available: b.n };
  }

  /** Picks questions matching filters; progressively relaxes filters when the bank is too small. */
  async function selectQuestions(f, count) {
    const stages = [
      { opts: {}, note: null },
      { opts: { useType: false }, note: 'ไม่จำกัดประเภทการสอบ', skip: f.examType === 'all' },
      { opts: { useType: false, useLevel: false }, note: 'ไม่จำกัดระดับชั้น', skip: f.educationLevel === 'all' },
      { opts: { useType: false, useLevel: false, diffPad: 2 }, note: 'ขยายช่วงความยาก ±2 ระดับ', skip: f.diffMin === 1 && f.diffMax === 10 },
      { opts: { useType: false, useLevel: false, diffPad: 10 }, note: 'ไม่จำกัดระดับความยาก', skip: f.diffMin === 1 && f.diffMax === 10 },
    ];
    const picked = [];
    const notes = [];
    for (const stage of stages) {
      if (picked.length >= count) break;
      if (stage.skip) continue;
      const where = buildWhere(f, stage.opts);
      const exclude = picked.length ? `${where.sql ? ' AND' : ' WHERE'} id NOT IN (${picked.map(() => '?').join(',')})` : '';
      const rows = await db.all(
        `SELECT * FROM Questions ${where.sql}${exclude} ORDER BY RANDOM() LIMIT ?`,
        [...where.params, ...picked.map((q) => q.id), count - picked.length]
      );
      if (rows.length && stage.note) notes.push(`${stage.note} (+${rows.length} ข้อ)`);
      picked.push(...rows);
    }
    return { questions: picked, notes };
  }

  const clientQuestion = (q) => ({
    id: q.id,
    subject: q.subject,
    subcategory: q.subcategory,
    educationLevel: q.education_level,
    examType: q.exam_type,
    difficulty: q.difficulty,
    text: q.question_text,
    passage: q.passage,
    choices: JSON.parse(q.choices),
  });

  /* ---------------- Exam sessions (persisted, survive restarts) ---------------- */
  const sessionData = (s) => JSON.stringify({
    config: s.config, questions: s.questions, notes: s.notes, answers: s.answers, earned: s.earned, timeLimitSec: s.timeLimitSec,
  });

  /** Loads an in-progress exam owned by the user (inside a transaction), or throws 404. */
  async function loadOwnSession(tx, id, userId, expectedMode) {
    const row = await tx.get('SELECT * FROM ExamSessions WHERE id = ?', [String(id)]);
    if (!row || row.user_id !== userId) throw new ApiError(404, 'ไม่พบชุดข้อสอบนี้ หรือส่งคำตอบ/หมดเวลาไปแล้ว กรุณาเริ่มใหม่');
    if (row.mode !== expectedMode) {
      throw new ApiError(400, expectedMode === 'practice' ? 'โหมดสอบจำลองต้องส่งคำตอบพร้อมกันตอนท้าย' : 'ชุดนี้เป็นโหมดฝึกทำโจทย์');
    }
    return { ...JSON.parse(row.data), id: row.id, userId: row.user_id, mode: row.mode, startedAt: row.started_at, rawData: row.data };
  }

  /** Builds the analytics report stored in ExamHistory.details */
  function buildReport(session, answers, timeSpent, flagged, totalTimeSec) {
    const bySub = new Map();
    const byDiff = new Map();
    let correct = 0; let unanswered = 0; let points = 0;
    const questions = session.questions.map((q, idx) => {
      const chosen = Object.prototype.hasOwnProperty.call(answers, q.id) ? answers[q.id] : null;
      const isCorrect = chosen === q.correct_index;
      if (chosen === null || chosen === undefined) unanswered += 1;
      if (isCorrect) { correct += 1; points += q.difficulty * 10; }
      const t = Math.max(0, Math.round(Number(timeSpent[q.id]) || 0));
      const subKey = `${q.subject}:${q.subcategory}`;
      const sub = bySub.get(subKey) || { subject: q.subject, subcategory: q.subcategory, name: SUBJECTS[q.subject].subcategories[q.subcategory], total: 0, correct: 0, time: 0 };
      sub.total += 1; sub.correct += isCorrect ? 1 : 0; sub.time += t;
      bySub.set(subKey, sub);
      const d = byDiff.get(q.difficulty) || { difficulty: q.difficulty, total: 0, correct: 0 };
      d.total += 1; d.correct += isCorrect ? 1 : 0;
      byDiff.set(q.difficulty, d);
      return {
        no: idx + 1,
        id: q.id,
        subject: q.subject,
        subcategory: q.subcategory,
        difficulty: q.difficulty,
        examType: q.exam_type,
        text: q.question_text,
        passage: q.passage,
        choices: JSON.parse(q.choices),
        chosen: chosen === undefined ? null : chosen,
        correctIndex: q.correct_index,
        correct: isCorrect,
        explanation: q.explanation,
        timeSpent: t,
        flagged: flagged.includes(q.id),
      };
    });
    const total = session.questions.length;
    return {
      summary: {
        total,
        correct,
        wrong: total - correct - unanswered,
        unanswered,
        percent: total ? Math.round((correct / total) * 1000) / 10 : 0,
        points,
        maxPoints: session.questions.reduce((s, q) => s + q.difficulty * 10, 0),
        timeSpentSec: totalTimeSec,
        timeLimitSec: session.timeLimitSec,
        avgTimePerQuestion: total ? Math.round(totalTimeSec / total) : 0,
        flaggedCount: flagged.length,
      },
      bySubcategory: [...bySub.values()].map((s) => ({ ...s, percent: Math.round((s.correct / s.total) * 100), avgTime: Math.round(s.time / s.total) })),
      byDifficulty: [...byDiff.values()].sort((a, b) => a.difficulty - b.difficulty),
      questions,
      config: session.config,
      notes: session.notes,
    };
  }

  async function saveHistory(tx, session, report, xp, coins) {
    const c = session.config;
    const res = await tx.run(
      `INSERT INTO ExamHistory (user_id, mode, subject, subcategories, education_level, exam_type, difficulty_min, difficulty_max,
         total_questions, correct_count, score_percent, score_points, time_limit_sec, time_spent_sec, xp_earned, coins_earned, details)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        session.userId, session.mode, c.subject, JSON.stringify(c.subcategories), c.educationLevel, c.examType, c.diffMin, c.diffMax,
        report.summary.total, report.summary.correct, report.summary.percent, report.summary.points,
        session.timeLimitSec, report.summary.timeSpentSec, xp, coins, JSON.stringify(report),
      ]
    );
    return res.lastID;
  }

  /* ================================================================== */
  /* Routes                                                              */
  /* ================================================================== */

  /* ---------------- Meta ---------------- */
  app.get('/api/meta', (req, res) => {
    const rewards = {};
    for (let d = 1; d <= 10; d += 1) rewards[d] = { xp: xpForDifficulty(d), coins: coinsForDifficulty(d) };
    res.json({
      subjects: SUBJECTS,
      educationLevels: EDUCATION_LEVELS,
      examTypes: EXAM_TYPES,
      difficultyLabels: DIFFICULTY_LABELS,
      shopCategories: SHOP_CATEGORIES,
      avatars: AVATARS,
      titles: TITLES.map(({ check, ...t }) => t),
      rewards,
      mockMultiplier: MOCK_MULTIPLIER,
      dbDumpOpen: DB_DUMP_OPEN,
      realtime: rt.mode,
    });
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  app.get('/api/stats', wrap(async (req, res) => {
    const [u, q, h] = await Promise.all([
      db.get('SELECT COUNT(*) AS n FROM Users'),
      db.get('SELECT COUNT(*) AS n FROM Questions'),
      db.get('SELECT COUNT(*) AS n FROM ExamHistory'),
    ]);
    const online = await rt.online();
    res.json({ users: u.n, questions: q.n, examsTaken: h.n, online: online.count });
  }));

  /* ---------------- Presence & activity (used by polling clients) ---------------- */
  app.post('/api/presence', wrap(async (req, res) => {
    const [online, latest] = await Promise.all([
      rt.online(),
      db.get('SELECT MAX(id) AS id FROM ActivityLog'),
    ]);
    res.json({ online: online.count, onlineUserIds: online.ids, latestActivityId: (latest && latest.id) || 0 });
  }));

  app.get('/api/activity', wrap(async (req, res) => {
    const after = clampInt(req.query.after, 0, Number.MAX_SAFE_INTEGER, 0);
    const rows = await db.all('SELECT id, message, icon, created_at FROM ActivityLog WHERE id > ? ORDER BY id DESC LIMIT 10', [after]);
    res.json({ activity: rows.reverse().map((r) => ({ id: r.id, message: r.message, icon: r.icon, at: r.created_at })) });
  }));

  /* ---------------- Auth ---------------- */
  app.post('/api/auth/register', wrap(async (req, res) => {
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');
    const displayName = String(req.body.displayName || username).trim().slice(0, 30);
    const avatar = AVATARS.includes(req.body.avatar) ? req.body.avatar : AVATARS[0];
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
      throw new ApiError(400, 'ชื่อผู้ใช้ต้องเป็นภาษาอังกฤษ ตัวเลข หรือ _ ความยาว 3–20 ตัวอักษร');
    }
    if (password.length < 6) throw new ApiError(400, 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร');
    if (!displayName) throw new ApiError(400, 'กรุณาระบุชื่อที่ใช้แสดง');
    const exists = await db.get('SELECT id FROM Users WHERE username = ?', [username]);
    if (exists) throw new ApiError(409, 'ชื่อผู้ใช้นี้ถูกใช้งานแล้ว กรุณาเลือกชื่ออื่น');
    const { hash, salt } = hashPassword(password);
    const result = await db.run(
      `INSERT OR IGNORE INTO Users (username, password_hash, password_salt, display_name, avatar, last_login_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`,
      [username, hash, salt, displayName, avatar]
    );
    if (!result.changes) throw new ApiError(409, 'ชื่อผู้ใช้นี้ถูกใช้งานแล้ว กรุณาเลือกชื่ออื่น');
    const token = await createSession(result.lastID);
    const user = await db.get('SELECT * FROM Users WHERE id = ?', [result.lastID]);
    await broadcastActivity(`ยินดีต้อนรับนักปราชญ์คนใหม่ ${displayName}!`, '🎉');
    notifyLeaderboard();
    res.status(201).json({ token, user: publicUser(user) });
  }));

  app.post('/api/auth/login', wrap(async (req, res) => {
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');
    const user = await db.get('SELECT * FROM Users WHERE username = ?', [username]);
    if (!user || !verifyPassword(password, user.password_salt, user.password_hash)) {
      throw new ApiError(401, 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
    }
    await db.run("UPDATE Users SET last_login_at = datetime('now') WHERE id = ?", [user.id]);
    const token = await createSession(user.id);
    res.json({ token, user: publicUser(user) });
  }));

  app.post('/api/auth/logout', requireAuth, wrap(async (req, res) => {
    await db.run('DELETE FROM Sessions WHERE token = ?', [req.token]);
    res.json({ ok: true });
  }));

  /* ---------------- Profile ---------------- */
  async function inventoryKeys(userId) {
    const rows = await db.all(
      `SELECT s.item_key FROM UserInventory i JOIN ShopItems s ON s.id = i.item_id WHERE i.user_id = ?`,
      [userId]
    );
    return rows.map((r) => r.item_key);
  }

  async function userRank(userId, xp) {
    const r = await db.get('SELECT COUNT(*) + 1 AS rank FROM Users WHERE xp > ? AND id != ?', [xp, userId]);
    return r.rank;
  }

  app.get('/api/me', requireAuth, wrap(async (req, res) => {
    const [inventory, rank, recent] = await Promise.all([
      inventoryKeys(req.user.id),
      userRank(req.user.id, req.user.xp),
      db.all(
        `SELECT id, mode, subject, total_questions, correct_count, score_percent, xp_earned, coins_earned, created_at
           FROM ExamHistory WHERE user_id = ? ORDER BY id DESC LIMIT 5`,
        [req.user.id]
      ),
    ]);
    res.json({ user: publicUser(req.user), inventory, rank, recentHistory: recent });
  }));

  app.put('/api/me/profile', requireAuth, wrap(async (req, res) => {
    const displayName = String(req.body.displayName || '').trim().slice(0, 30);
    const avatar = req.body.avatar;
    if (!displayName) throw new ApiError(400, 'ชื่อที่ใช้แสดงต้องไม่เว้นว่าง');
    if (!AVATARS.includes(avatar)) throw new ApiError(400, 'รูปโปรไฟล์ไม่ถูกต้อง');
    await db.run('UPDATE Users SET display_name = ?, avatar = ? WHERE id = ?', [displayName, avatar, req.user.id]);
    const user = await db.get('SELECT * FROM Users WHERE id = ?', [req.user.id]);
    notifyLeaderboard();
    res.json({ user: publicUser(user) });
  }));

  app.post('/api/me/equip', requireAuth, wrap(async (req, res) => {
    const { category } = req.body;
    const key = req.body.key || null;
    const columns = { theme: 'equipped_theme', frame: 'equipped_frame', effect: 'equipped_effect', particle: 'equipped_particle', title: 'equipped_title' };
    if (!columns[category]) throw new ApiError(400, 'ประเภทไอเทมไม่ถูกต้อง');

    let value = key;
    if (category === 'title') {
      if (!key || !TITLE_MAP[key]) throw new ApiError(400, 'ไม่พบฉายานี้');
      if (!TITLE_MAP[key].check(req.user)) throw new ApiError(403, 'คุณยังไม่ได้ปลดล็อกฉายานี้');
    } else if (key) {
      const item = await db.get('SELECT * FROM ShopItems WHERE item_key = ? AND category = ?', [key, category]);
      if (!item) throw new ApiError(404, 'ไม่พบไอเทมนี้');
      if (item.price > 0) {
        const owned = await db.get('SELECT id FROM UserInventory WHERE user_id = ? AND item_id = ?', [req.user.id, item.id]);
        if (!owned) throw new ApiError(403, 'คุณยังไม่ได้เป็นเจ้าของไอเทมนี้');
      }
    } else if (category === 'theme') {
      value = 'theme_default';
    }
    await db.run(`UPDATE Users SET ${columns[category]} = ? WHERE id = ?`, [value, req.user.id]);
    const user = await db.get('SELECT * FROM Users WHERE id = ?', [req.user.id]);
    notifyLeaderboard();
    res.json({ user: publicUser(user) });
  }));

  /* ---------------- Shop ---------------- */
  app.get('/api/shop', wrap(async (req, res) => {
    const items = await db.all('SELECT * FROM ShopItems ORDER BY category, sort_order');
    const owned = req.user ? new Set(await inventoryKeys(req.user.id)) : new Set();
    res.json({
      categories: SHOP_CATEGORIES,
      items: items.map((it) => ({
        key: it.item_key, category: it.category, name: it.name, description: it.description,
        price: it.price, rarity: it.rarity, preview: it.preview,
        owned: it.price === 0 || owned.has(it.item_key),
      })),
    });
  }));

  app.post('/api/shop/buy', requireAuth, wrap(async (req, res) => {
    const itemKey = String(req.body.itemKey || '');
    // Written so it stays correct even on databases without rollback (Cloudflare D1):
    // claim the item first, then charge with a conditional update, and undo the claim if that fails.
    const result = await db.transaction(async (tx) => {
      const item = await tx.get('SELECT * FROM ShopItems WHERE item_key = ?', [itemKey]);
      if (!item) throw new ApiError(404, 'ไม่พบสินค้านี้ในร้านค้า');
      if (item.price === 0) throw new ApiError(400, 'ไอเทมนี้ใช้งานได้ฟรีอยู่แล้ว');
      const claim = await tx.run('INSERT OR IGNORE INTO UserInventory (user_id, item_id) VALUES (?, ?)', [req.user.id, item.id]);
      if (!claim.changes) throw new ApiError(409, 'คุณมีไอเทมนี้อยู่แล้ว');
      const charge = await tx.run('UPDATE Users SET coins = coins - ? WHERE id = ? AND coins >= ?', [item.price, req.user.id, item.price]);
      if (!charge.changes) {
        await tx.run('DELETE FROM UserInventory WHERE user_id = ? AND item_id = ?', [req.user.id, item.id]);
        const user = await tx.get('SELECT coins FROM Users WHERE id = ?', [req.user.id]);
        throw new ApiError(400, `เหรียญนักปราชญ์ไม่พอ (ขาดอีก ${item.price - user.coins} เหรียญ)`);
      }
      if (req.body.equip) {
        const col = { theme: 'equipped_theme', frame: 'equipped_frame', effect: 'equipped_effect', particle: 'equipped_particle' }[item.category];
        await tx.run(`UPDATE Users SET ${col} = ? WHERE id = ?`, [item.item_key, req.user.id]);
      }
      return item;
    });
    const user = await db.get('SELECT * FROM Users WHERE id = ?', [req.user.id]);
    if (result.rarity === 'legendary' || result.rarity === 'epic') {
      await broadcastActivity(`${user.display_name} ได้ครอบครอง "${result.name}"`, result.preview);
    }
    notifyLeaderboard();
    res.json({ user: publicUser(user), item: { key: result.item_key, name: result.name }, inventory: await inventoryKeys(user.id) });
  }));

  /* ---------------- Exam engine ---------------- */
  app.get('/api/questions/count', wrap(async (req, res) => {
    const f = normalizeFilters({
      ...req.query,
      subcategories: req.query.subcategories ? String(req.query.subcategories).split(',').filter(Boolean) : [],
    });
    res.json(await countQuestions(f));
  }));

  app.post('/api/exam/start', requireAuth, wrap(async (req, res) => {
    await housekeeping();
    const mode = req.body.mode === 'mock' ? 'mock' : 'practice';
    const f = normalizeFilters(req.body);
    const count = clampInt(req.body.count, 1, 100, 10);
    const { questions, notes } = await selectQuestions(f, count);
    if (!questions.length) throw new ApiError(404, 'ไม่พบข้อสอบที่ตรงกับเงื่อนไข กรุณาปรับตัวกรองใหม่');
    if (questions.length < count) notes.push(`คลังข้อสอบในหมวดนี้มีเพียง ${questions.length} ข้อ ระบบจึงจัดให้ครบเท่าที่มี`);
    if (mode === 'mock') questions.sort((a, b) => a.difficulty - b.difficulty);

    const minutes = clampInt(req.body.durationMin, 1, 300, Math.max(5, Math.ceil(questions.length * 1.5)));
    const session = {
      id: crypto.randomUUID(),
      userId: req.user.id,
      mode,
      config: { ...f, count },
      questions,
      notes,
      answers: {},
      startedAt: Date.now(),
      timeLimitSec: mode === 'mock' ? minutes * 60 : null,
      earned: { xp: 0, coins: 0 },
    };
    await db.run(
      'INSERT INTO ExamSessions (id, user_id, mode, data, started_at) VALUES (?, ?, ?, ?, ?)',
      [session.id, session.userId, mode, sessionData(session), session.startedAt]
    );
    res.json({
      sessionId: session.id,
      mode,
      timeLimitSec: session.timeLimitSec,
      startedAt: session.startedAt,
      notes,
      questions: questions.map(clientQuestion),
    });
  }));

  // Practice mode: grade one question immediately
  app.post('/api/exam/:id/answer', requireAuth, wrap(async (req, res) => {
    const qid = Number(req.body.questionId);
    const choice = Number(req.body.choice);
    // Load, grade, reward and save in one transaction so double clicks cannot be rewarded twice
    const out = await db.transaction(async (tx) => {
      const session = await loadOwnSession(tx, req.params.id, req.user.id, 'practice');
      const question = session.questions.find((q) => q.id === qid);
      if (!question) throw new ApiError(400, 'ข้อสอบนี้ไม่อยู่ในชุดปัจจุบัน');
      if (Object.prototype.hasOwnProperty.call(session.answers, qid)) throw new ApiError(409, 'คุณตอบข้อนี้ไปแล้ว');
      const nChoices = JSON.parse(question.choices).length;
      if (!Number.isInteger(choice) || choice < 0 || choice >= nChoices) throw new ApiError(400, 'ตัวเลือกไม่ถูกต้อง');

      const correct = choice === question.correct_index;
      const xp = correct ? xpForDifficulty(question.difficulty) : 1;
      const coins = correct ? coinsForDifficulty(question.difficulty) : 0;
      session.answers[qid] = choice;
      session.earned.xp += xp;
      session.earned.coins += coins;
      // Save the answer only if nobody changed the session meanwhile, then grant the reward
      const saved = await tx.run('UPDATE ExamSessions SET data = ? WHERE id = ? AND data = ?', [sessionData(session), session.id, session.rawData]);
      if (!saved.changes) throw new ApiError(409, 'คุณตอบข้อนี้ไปแล้ว');
      const grant = await grantRewards(tx, req.user.id, { xp, coins, ...statDeltaFor(question, correct) });
      return { question, correct, xp, coins, grant };
    });
    const { question, correct, xp, coins, grant } = out;
    await announceProgress(grant.after, grant);
    res.json({
      correct,
      correctIndex: question.correct_index,
      explanation: question.explanation,
      xpGained: xp,
      coinsGained: coins,
      levelUp: grant.levelAfter > grant.levelBefore ? grant.levelAfter : null,
      newTitles: grant.newTitles,
      user: publicUser(grant.after),
    });
  }));

  // Practice mode: close the session and store history
  app.post('/api/exam/:id/finish', requireAuth, wrap(async (req, res) => {
    const timeSpent = req.body.timeSpent && typeof req.body.timeSpent === 'object' ? req.body.timeSpent : {};
    const out = await db.transaction(async (tx) => {
      const session = await loadOwnSession(tx, req.params.id, req.user.id, 'practice');
      const claimed = await tx.run('DELETE FROM ExamSessions WHERE id = ?', [session.id]);
      if (!claimed.changes) throw new ApiError(404, 'ชุดข้อสอบนี้ถูกส่งไปแล้ว');
      const elapsed = Math.round((Date.now() - session.startedAt) / 1000);
      const answeredIds = new Set(Object.keys(session.answers).map(Number));
      // Only include questions the user actually attempted in the practice report
      const attempted = { ...session, questions: session.questions.filter((q) => answeredIds.has(q.id)) };
      if (!attempted.questions.length) return { historyId: null, report: null, earned: { xp: 0, coins: 0 } };
      const report = buildReport(attempted, session.answers, timeSpent, [], elapsed);
      report.mode = 'practice';
      const historyId = await saveHistory(tx, attempted, report, session.earned.xp, session.earned.coins);
      return { historyId, report, earned: session.earned };
    });
    const user = await db.get('SELECT * FROM Users WHERE id = ?', [req.user.id]);
    res.json({ historyId: out.historyId, report: out.report, xpEarned: out.earned.xp, coinsEarned: out.earned.coins, user: publicUser(user) });
  }));

  // Mock exam: grade everything at once
  app.post('/api/exam/:id/submit', requireAuth, wrap(async (req, res) => {
    const rawAnswers = req.body.answers && typeof req.body.answers === 'object' ? req.body.answers : {};
    const timeSpent = req.body.timeSpent && typeof req.body.timeSpent === 'object' ? req.body.timeSpent : {};
    const flagged = Array.isArray(req.body.flagged) ? req.body.flagged.map(Number) : [];

    const out = await db.transaction(async (tx) => {
      const session = await loadOwnSession(tx, req.params.id, req.user.id, 'mock');
      const claimed = await tx.run('DELETE FROM ExamSessions WHERE id = ?', [session.id]);
      if (!claimed.changes) throw new ApiError(404, 'ชุดข้อสอบนี้ถูกส่งไปแล้ว');

      const answers = {};
      for (const q of session.questions) {
        const v = rawAnswers[q.id];
        if (v !== null && v !== undefined && Number.isInteger(Number(v))) answers[q.id] = Number(v);
      }
      const elapsed = Math.min(Math.round((Date.now() - session.startedAt) / 1000), session.timeLimitSec);
      const report = buildReport(session, answers, timeSpent, flagged, elapsed);
      report.mode = 'mock';

      // Rewards
      let xp = 0; let coins = 0;
      let delta = {};
      for (const q of session.questions) {
        const ok = answers[q.id] === q.correct_index;
        if (ok) {
          xp += Math.round(xpForDifficulty(q.difficulty) * MOCK_MULTIPLIER);
          coins += Math.round(coinsForDifficulty(q.difficulty) * MOCK_MULTIPLIER);
        }
        if (answers[q.id] !== undefined) delta = addDelta(delta, statDeltaFor(q, ok));
      }
      const { total, percent, points } = report.summary;
      const bonus = { completionCoins: 0, perfectXp: 0 };
      if (total >= 5) bonus.completionCoins = Math.round(percent / 10) * 2;
      if (total >= 5 && percent === 100) bonus.perfectXp = Math.round(xp * 0.25);
      xp += bonus.perfectXp;
      coins += bonus.completionCoins;
      report.rewards = { xp, coins, bonus, multiplier: MOCK_MULTIPLIER };

      const grant = await grantRewards(tx, req.user.id, {
        ...delta, xp, coins,
        mockPoints: points,
        mockPercent: total >= 5 ? percent : 0,
        mockCompleted: true,
      });
      const historyId = await saveHistory(tx, session, report, xp, coins);
      return { grant, historyId, report, xp, coins };
    });

    const { grant, historyId, report, xp, coins } = out;
    await announceProgress(grant.after, grant);
    if (report.summary.total >= 5 && report.summary.percent >= 80) {
      await broadcastActivity(`${grant.after.display_name} ทำคะแนนสอบจำลองได้ ${report.summary.percent}%!`, '📝');
    }
    res.json({
      historyId,
      report,
      xpEarned: xp,
      coinsEarned: coins,
      levelUp: grant.levelAfter > grant.levelBefore ? grant.levelAfter : null,
      newTitles: grant.newTitles,
      user: publicUser(grant.after),
    });
  }));

  /* ---------------- History ---------------- */
  app.get('/api/history', requireAuth, wrap(async (req, res) => {
    const rows = await db.all(
      `SELECT id, mode, subject, subcategories, education_level, exam_type, difficulty_min, difficulty_max,
              total_questions, correct_count, score_percent, score_points, time_limit_sec, time_spent_sec,
              xp_earned, coins_earned, created_at
         FROM ExamHistory WHERE user_id = ? ORDER BY id DESC LIMIT 100`,
      [req.user.id]
    );
    res.json({ history: rows.map((r) => ({ ...r, subcategories: JSON.parse(r.subcategories) })) });
  }));

  app.get('/api/history/:id', requireAuth, wrap(async (req, res) => {
    const row = await db.get('SELECT * FROM ExamHistory WHERE id = ?', [req.params.id]);
    if (!row || (row.user_id !== req.user.id && req.user.role !== 'admin')) throw new ApiError(404, 'ไม่พบประวัติการสอบนี้');
    res.json({ ...row, subcategories: JSON.parse(row.subcategories), details: JSON.parse(row.details) });
  }));

  /* ---------------- Leaderboard ---------------- */
  app.get('/api/leaderboard', wrap(async (req, res) => {
    const sorts = {
      xp: 'xp DESC, id ASC',
      level: 'level DESC, xp DESC, id ASC',
      hardest: 'hardest_cleared DESC, xp DESC, id ASC',
      mock: 'best_mock_points DESC, best_mock_percent DESC, xp DESC, id ASC',
    };
    const sort = sorts[req.query.sort] ? req.query.sort : 'xp';
    const rows = await db.all(
      `SELECT id, username, display_name, avatar, role, xp, level, hardest_cleared, best_mock_points, best_mock_percent,
              total_correct, total_answered, mock_count, equipped_title, equipped_theme, equipped_frame, equipped_effect
         FROM Users ORDER BY ${sorts[sort]} LIMIT 100`
    );
    const themes = Object.fromEntries((await db.all("SELECT item_key, name, preview FROM ShopItems WHERE category = 'theme'"))
      .map((t) => [t.item_key, t]));
    const online = await rt.online();
    res.json({
      sort,
      onlineUserIds: online.ids,
      entries: rows.map((r, i) => ({
        rank: i + 1,
        id: r.id,
        username: r.username,
        displayName: r.display_name,
        avatar: r.avatar,
        role: r.role,
        xp: r.xp,
        level: r.level,
        hardestCleared: r.hardest_cleared,
        bestMockPoints: r.best_mock_points,
        bestMockPercent: r.best_mock_percent,
        accuracy: r.total_answered ? Math.round((r.total_correct / r.total_answered) * 100) : 0,
        mockCount: r.mock_count,
        title: TITLE_MAP[r.equipped_title] ? { key: r.equipped_title, name: TITLE_MAP[r.equipped_title].name, icon: TITLE_MAP[r.equipped_title].icon } : null,
        theme: themes[r.equipped_theme] ? { key: r.equipped_theme, name: themes[r.equipped_theme].name, icon: themes[r.equipped_theme].preview } : null,
        frame: r.equipped_frame,
        effect: r.equipped_effect,
      })),
    });
  }));

  /* ---------------- Admin: question management & DB inspection ---------------- */
  registerDbDumpRoute(app, db, canReadDump);

  function validateQuestion(q, idx) {
    const where = `ข้อที่ ${idx + 1}: `;
    if (!q || typeof q !== 'object') throw new ApiError(400, `${where}รูปแบบข้อมูลไม่ถูกต้อง`);
    if (!SUBJECTS[q.subject]) throw new ApiError(400, `${where}subject ไม่ถูกต้อง (${Object.keys(SUBJECTS).join(', ')})`);
    if (!SUBJECTS[q.subject].subcategories[q.subcategory]) {
      throw new ApiError(400, `${where}subcategory ไม่ถูกต้องสำหรับวิชา ${q.subject} (${Object.keys(SUBJECTS[q.subject].subcategories).join(', ')})`);
    }
    if (!EDUCATION_LEVELS.some((l) => l.key === q.educationLevel)) throw new ApiError(400, `${where}educationLevel ไม่ถูกต้อง`);
    if (!EXAM_TYPES.some((t) => t.key === q.examType)) throw new ApiError(400, `${where}examType ไม่ถูกต้อง`);
    const difficulty = Number(q.difficulty);
    if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 10) throw new ApiError(400, `${where}difficulty ต้องเป็นจำนวนเต็ม 1–10`);
    if (!q.text || typeof q.text !== 'string') throw new ApiError(400, `${where}ต้องมีโจทย์ (text)`);
    if (!Array.isArray(q.choices) || q.choices.length < 2 || q.choices.length > 6 || q.choices.some((c) => typeof c !== 'string' || !c.trim())) {
      throw new ApiError(400, `${where}choices ต้องเป็นอาร์เรย์ข้อความ 2–6 ตัวเลือก`);
    }
    const correctIndex = Number(q.correctIndex);
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= q.choices.length) {
      throw new ApiError(400, `${where}correctIndex ต้องอยู่ระหว่าง 0 ถึง ${q.choices.length - 1}`);
    }
    if (!q.explanation || typeof q.explanation !== 'string') throw new ApiError(400, `${where}ต้องมีคำอธิบายเฉลย (explanation)`);
    return { ...q, difficulty, correctIndex };
  }

  app.get('/api/admin/questions', requireAdmin, wrap(async (req, res) => {
    const rows = await db.all('SELECT * FROM Questions ORDER BY id DESC');
    res.json({ questions: rows.map((r) => ({ ...r, choices: JSON.parse(r.choices) })) });
  }));

  // Accepts a single question object or an array (bulk JSON import)
  app.post('/api/admin/questions', requireAdmin, wrap(async (req, res) => {
    const list = Array.isArray(req.body) ? req.body : (Array.isArray(req.body.questions) ? req.body.questions : [req.body]);
    if (!list.length) throw new ApiError(400, 'ไม่มีข้อสอบที่จะเพิ่ม');
    if (list.length > 500) throw new ApiError(400, 'นำเข้าได้สูงสุดครั้งละ 500 ข้อ');
    const valid = list.map(validateQuestion);
    const ids = await db.transaction(async (tx) => {
      const out = [];
      for (const q of valid) {
        const r = await tx.run(
          `INSERT INTO Questions (subject, subcategory, education_level, exam_type, difficulty, question_text, passage, choices, correct_index, explanation, source, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [q.subject, q.subcategory, q.educationLevel, q.examType, q.difficulty, q.text.trim(), q.passage || null,
            JSON.stringify(q.choices.map((c) => c.trim())), q.correctIndex, q.explanation.trim(), q.source || 'เพิ่มโดยผู้ดูแลระบบ',
            req.user ? req.user.id : null]
        );
        out.push(r.lastID);
      }
      return out;
    });
    res.status(201).json({ inserted: ids.length, ids });
  }));

  app.delete('/api/admin/questions/:id', requireAdmin, wrap(async (req, res) => {
    const r = await db.run('DELETE FROM Questions WHERE id = ?', [req.params.id]);
    if (!r.changes) throw new ApiError(404, 'ไม่พบข้อสอบนี้');
    res.json({ deleted: true });
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'ไม่พบ API ที่ร้องขอ' }));

  /* ---------------- Error handler ---------------- */
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'รูปแบบ JSON ไม่ถูกต้อง' });
    const status = err.status || 500;
    if (status >= 500) console.error('[error]', err);
    // err.expose marks server-side errors whose message is safe and useful to show (e.g. setup problems)
    const message = status >= 500 && !err.expose ? 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์ กรุณาลองใหม่อีกครั้ง' : err.message;
    return res.status(status).json({ error: message });
  });

  return app;
}

module.exports = { createApp, createPollingRealtime };
