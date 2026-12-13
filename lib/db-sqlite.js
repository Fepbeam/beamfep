/**
 * Local SQLite file backend (node-sqlite3). Used by `node server.js`.
 */
const sqlite3 = require('sqlite3');
const { Serialized } = require('./serialized');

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

module.exports = { SqliteFileDatabase };
