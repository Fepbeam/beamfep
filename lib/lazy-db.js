/**
 * A database handle whose real backend is opened later, on the first request.
 * Serverless hosts (Vercel) import the app before any request arrives, and opening
 * the database there could fail before an error can be shown to the user.
 */
class LazyDatabase {
  constructor() { this.inner = null; }

  attach(db) { this.inner = db; }

  get kind() { return this.inner ? this.inner.kind : 'pending'; }

  get file() { return this.inner ? this.inner.file : '(not connected)'; }

  _db() {
    if (!this.inner) throw new Error('Database is not initialized yet');
    return this.inner;
  }

  run(sql, params) { return this._db().run(sql, params); }

  get(sql, params) { return this._db().get(sql, params); }

  all(sql, params) { return this._db().all(sql, params); }

  exec(sql) { return this._db().exec(sql); }

  batch(statements) { return this._db().batch(statements); }

  transaction(fn) { return this._db().transaction(fn); }

  close() { return this.inner ? this.inner.close() : Promise.resolve(); }
}

module.exports = { LazyDatabase };
