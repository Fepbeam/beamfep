/**
 * worker.js
 * Cloudflare Workers entry point.
 *  - Static files in public/ are served by Workers Static Assets (see wrangler.jsonc)
 *  - /api/* runs the same Express app as the Node server (app-core.js) via node:http support
 *  - Data lives in Cloudflare D1 (binding "DB"); live updates use client polling
 *
 * Secrets (set in the Cloudflare dashboard or with `wrangler secret put`):
 *  ADMIN_PASSWORD - password for the "admin" account (no admin is created without it)
 *  ADMIN_KEY      - optional key for /api/admin/db-dump?key=...
 */
import { httpServerHandler } from 'cloudflare:node';
import { env } from 'cloudflare:workers';
import { createApp } from './app-core.js';
import { initDatabase } from './database.js';
import { D1Database } from './lib/db-d1.js';

const PORT = 8080;
const isProduction = (env.NODE_ENV || 'production') === 'production';
const db = new D1Database(env.DB);

// The database is prepared once per Worker isolate, on its first request
let initPromise = null;
function ready() {
  if (!initPromise) {
    initPromise = initDatabase(db, { adminPassword: env.ADMIN_PASSWORD || '', isProduction })
      .catch((err) => { initPromise = null; throw err; });
  }
  return initPromise;
}

const app = createApp({ db, config: { adminKey: env.ADMIN_KEY || '', isProduction }, ready });
app.listen(PORT);

export default httpServerHandler({ port: PORT });
