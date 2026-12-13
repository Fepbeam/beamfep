/**
 * Chooses the storage backend for the Node.js server from environment variables:
 *  - TURSO_DATABASE_URL (+ TURSO_AUTH_TOKEN)  -> Turso / libSQL
 *  - otherwise DB_PATH (default ./exam_platform.db) -> local SQLite file
 * Backends are required lazily so a missing optional driver only matters if it is used.
 */
const path = require('path');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'exam_platform.db');
const TURSO_URL = process.env.TURSO_DATABASE_URL || '';
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN || '';

/* eslint-disable global-require */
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
    const { LibsqlDatabase } = require('./db-libsql');
    return new LibsqlDatabase(url, token);
  }
  let SqliteFileDatabase;
  try {
    ({ SqliteFileDatabase } = require('./db-sqlite'));
  } catch (err) {
    throw new Error(`The sqlite3 package is not installed (${err.message}). Run "npm install" or set TURSO_DATABASE_URL.`);
  }
  return new SqliteFileDatabase(DB_PATH);
}

module.exports = { openDatabase, DB_PATH };
