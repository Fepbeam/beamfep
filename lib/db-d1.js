/**
 * Cloudflare D1 backend. Used by worker.js on Cloudflare Workers.
 *
 * D1 has no interactive transactions, so `transaction(fn)` runs fn's statements
 * one by one (serialized inside this isolate). The routes that need atomicity are
 * written to stay safe without rollback: they claim the row first with a conditional
 * UPDATE/DELETE/INSERT OR IGNORE and only then apply rewards or charges.
 */
const { Serialized, splitStatements, toArgs } = require('./serialized');

class D1Database extends Serialized {
  constructor(d1) {
    super();
    if (!d1 || typeof d1.prepare !== 'function') {
      throw new Error('D1 binding "DB" is missing. Check d1_databases in wrangler.jsonc.');
    }
    this.kind = 'd1';
    this.file = '(binding DB)';
    this.d1 = d1;
    const stmt = (sql, params) => this.d1.prepare(sql).bind(...toArgs(params));
    this._exec = {
      run: async (sql, params) => {
        const r = await stmt(sql, params).run();
        return { lastID: r.meta.last_row_id, changes: r.meta.changes };
      },
      get: async (sql, params) => {
        const row = await stmt(sql, params).first();
        return row === null ? undefined : row;
      },
      all: async (sql, params) => (await stmt(sql, params).all()).results,
    };
  }

  run(sql, params) { return this._withLock(() => this._exec.run(sql, params)); }
  get(sql, params) { return this._withLock(() => this._exec.get(sql, params)); }
  all(sql, params) { return this._withLock(() => this._exec.all(sql, params)); }

  /** D1 exec() takes one statement per line, so each statement is collapsed onto a single line. */
  exec(sql) {
    const script = splitStatements(sql, { dropPragmas: true }).map((s) => s.replace(/\s+/g, ' ')).join(';\n');
    return this._withLock(() => this.d1.exec(script));
  }

  batch(statements) {
    return this._withLock(async () => {
      const results = await this.d1.batch(statements.map(([sql, params]) => this.d1.prepare(sql).bind(...toArgs(params))));
      return results.map((r) => ({ lastID: r.meta.last_row_id, changes: r.meta.changes }));
    });
  }

  transaction(fn) {
    return this._withLock(() => fn(this._exec));
  }

  close() { return Promise.resolve(); }
}

module.exports = { D1Database };
