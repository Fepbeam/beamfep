/**
 * server.js
 * Node.js entry point: serves the SPA from public/, mounts the API from app-core.js
 * and pushes live updates (presence, leaderboard, activity) over Socket.io.
 *
 * Storage: local SQLite file by default, or Turso when TURSO_DATABASE_URL is set.
 * Run: npm install && node server.js
 */
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { initDatabase } = require('./database');
const { openDatabase } = require('./lib/open-node-db');
const { createApp } = require('./app-core');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

async function main() {
  const config = {
    adminKey: process.env.ADMIN_KEY || '',
    isProduction: process.env.NODE_ENV === 'production',
  };
  const db = await initDatabase(openDatabase(), {
    adminPassword: process.env.ADMIN_PASSWORD || '',
    isProduction: config.isProduction,
  });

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

main().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});
