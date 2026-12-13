/**
 * Serializes all queries of one database connection so a transaction never
 * interleaves with statements from other concurrent requests.
 */
class Serialized {
  constructor() { this._lock = Promise.resolve(); }
  _withLock(fn) {
    const result = this._lock.then(() => fn());
    this._lock = result.catch(() => {});
    return result;
  }
}


/** Splits a multi-statement SQL script into single statements (no semicolons inside our literals). */
function splitStatements(sql, { dropPragmas = false } = {}) {
  return sql.split(';')
    .map((stmt) => stmt.trim())
    .filter((stmt) => stmt && !(dropPragmas && /^PRAGMA\b/i.test(stmt)));
}

/** Converts undefined parameters to NULL, which every driver accepts. */
const toArgs = (params = []) => params.map((v) => (v === undefined ? null : v));

module.exports = { Serialized, splitStatements, toArgs };
