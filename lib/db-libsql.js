/**
 * Turso / libSQL backend (@libsql/client). Used by `node server.js` when TURSO_DATABASE_URL is set.
 */
const { createClient } = require('@libsql/client');
const { Serialized, toArgs } = require('./serialized');

/* ------------------------------------------------------------------ */
/* Backend 2: Turso / libSQL (@libsql/client)                          */
/* ------------------------------------------------------------------ */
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

module.exports = { LibsqlDatabase };
