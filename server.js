/**
 * server.js
 * Node.js entry point for the ScholarQuest web app.
 *
 * Normal Node hosts (Codespaces, Render, your own computer):
 *   `node server.js` serves public/, mounts the API from app-core.js and pushes
 *   live updates over Socket.io. Storage: local SQLite file, or Turso when
 *   TURSO_DATABASE_URL is set.
 *
 * Vercel (detected by the VERCEL environment variable):
 *   this file exports the Express app, which Vercel runs as a function, and
 *   Vercel serves public/ from its CDN. Storage must be Turso (Vercel → Storage),
 *   live updates use polling, and the database is opened on the first request.
 */
const path = require('path');
const http = require('http');
const express = require('express');
const { initDatabase } = require('./database');
const { openDatabase } = require('./lib/open-node-db');
const { LazyDatabase } = require('./lib/lazy-db');
const { createApp } = require('./app-core');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const config = {
  adminKey: process.env.ADMIN_KEY || '',
  isProduction: process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL),
};
const dbOptions = { adminPassword: process.env.ADMIN_PASSWORD || '', isProduction: config.isProduction };

/* ------------------------------------------------------------------ */
/* Vercel: export the app, open the database lazily                    */
/* ------------------------------------------------------------------ */
function createVercelApp() {
  const db = new LazyDatabase();
  let initPromise = null;
  const ready = () => {
    if (!initPromise) {
      initPromise = (async () => {
        db.attach(openDatabase());
        await initDatabase(db.inner, dbOptions);
      })().catch((err) => {
        initPromise = null; // retry on the next request (e.g. after Turso is connected)
        db.attach(null);
        throw err;
      });
    }
    return initPromise;
  };

  const app = express();
  app.disable('x-powered-by');
  app.use(createApp({ db, config, ready }));
  // Vercel's CDN serves the files in public/ (e.g. /index.html) but sends "/" and other
  // pages to this function, so point them at the app's page on the CDN
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
    return res.redirect(302, '/index.html');
  });
  return app;
}

/* ------------------------------------------------------------------ */
/* Everywhere else: a long-running server with Socket.io               */
/* ------------------------------------------------------------------ */
async function main() {
  // eslint-disable-next-line global-require
  const { Server } = require('socket.io');
  const db = await initDatabase(openDatabase(), dbOptions);

  const outer = express();
  const server = http.createServer(outer);
  const io = new Server(server);

  /* ---------------- Socket.io realtime ---------------- */
  const onlineUsers = new Map(); // userId -> number of open sockets
  let leaderboardTimer = null;
  const realtime = {
    mode: 'socket',
    leaderboardChanged() {
      if (leaderboardTimer) return;
      leaderboardTimer = setTimeout(() => { leaderboardTimer = null; io.emit('leaderboard:update'); }, 800);
    },
    activity(event) { io.emit('activity', event); },
    async online() { return { count: io.engine.clientsCount, ids: [...onlineUsers.keys()] }; },
  };
  const broadcastPresence = () => io.emit('presence', { online: io.engine.clientsCount, onlineUserIds: [...onlineUsers.keys()] });

  io.on('connection', async (socket) => {
    let userId = null;
    try {
      const token = socket.handshake.auth && socket.handshake.auth.token;
      const user = token && await db.get(
        `SELECT u.id FROM Sessions s JOIN Users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > datetime('now')`,
        [token]
      );
      if (user) {
        userId = user.id;
        onlineUsers.set(userId, (onlineUsers.get(userId) || 0) + 1);
      }
    } catch (err) {
      console.error('[socket] auth error', err.message);
    }
    broadcastPresence();
    socket.on('disconnect', () => {
      if (userId && onlineUsers.has(userId)) {
        const n = onlineUsers.get(userId) - 1;
        if (n <= 0) onlineUsers.delete(userId); else onlineUsers.set(userId, n);
      }
      broadcastPresence();
    });
  });

  /* ---------------- HTTP ---------------- */
  outer.disable('x-powered-by');
  outer.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));
  outer.use(createApp({ db, config, realtime }));
  // Single-page app fallback: any other GET renders index.html
  outer.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
    return res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  server.listen(PORT, () => {
    console.log(`[server] ScholarQuest running at http://localhost:${PORT}`);
    const open = !config.adminKey && !config.isProduction;
    console.log(`[server] DB dump: http://localhost:${PORT}/api/admin/db-dump ${open ? '(open - dev mode)' : '(admin only / ?key=ADMIN_KEY)'}`);
  });

  const shutdown = () => {
    console.log('\n[server] shutting down...');
    io.close();
    server.close(() => db.close().then(() => process.exit(0)));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.env.VERCEL) {
  module.exports = createVercelApp();
} else {
  main().catch((err) => {
    console.error('[fatal]', err);
    process.exit(1);
  });
}
