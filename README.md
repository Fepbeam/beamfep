# ScholarQuest – สนามสอบนักปราชญ์

A gamified academic exam and practice platform with a fully Thai UI. Built with Express 5, SQLite and Socket.io. It runs as a normal Node.js server or on Cloudflare Workers with D1.

## Run

```bash
npm install
node server.js
```

Then open http://localhost:3000.

- The database file `exam_platform.db` is created and seeded automatically on first start (71 Thai questions, 24 shop items).
- A default admin account is created on first start: `admin` / `admin1234`. Set `ADMIN_PASSWORD` to choose a different password (it is re-applied on every start).

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `./exam_platform.db` | SQLite file location (used when `TURSO_DATABASE_URL` is unset) |
| `TURSO_DATABASE_URL` | *(empty)* | Use a Turso/libSQL cloud database instead of the local file, e.g. `libsql://name-org.turso.io` |
| `TURSO_AUTH_TOKEN` | *(empty)* | Auth token for the Turso database |
| `ADMIN_PASSWORD` | `admin1234` (dev only) | Password for the `admin` account. When set, it is re-applied on start, so changing it changes the admin password. With `NODE_ENV=production` and no password, no admin account is created |
| `ADMIN_KEY` | *(empty)* | If set, admin APIs and the DB dump also accept `?key=<ADMIN_KEY>` or the `x-admin-key` header |
| `NODE_ENV` | | Set to `production` to stop the DB dump being open to everyone |

## Hosting 24/7

Three free options, each with a step-by-step Thai guide:

- **Vercel + Turso (easiest):** see [DEPLOY_VERCEL_TH.md](DEPLOY_VERCEL_TH.md). Import the repo, set `ADMIN_PASSWORD`, then add Turso from the project's Storage tab (it sets `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`) and redeploy. When the `VERCEL` environment variable is present, `server.js` exports the Express app instead of listening, Vercel serves `public/` from its CDN, and live updates use polling.
- **Cloudflare Workers + D1:** see [DEPLOY_WORKERS_TH.md](DEPLOY_WORKERS_TH.md). It doesn't sleep, and the D1 database is created automatically on the first deploy. Static files are served as Workers Static Assets, `/api/*` runs the same Express app, and live updates use polling every 15 seconds instead of Socket.io. Set the `ADMIN_PASSWORD` secret to create the admin account.
- **Render + Turso:** see [DEPLOY_TH.md](DEPLOY_TH.md). The free instance sleeps after 15 minutes idle, so the data is kept in Turso to survive Render's ephemeral filesystem.

In-progress exams are stored in the database on every backend, so a restart in the middle of an exam doesn't lose it. `GET /healthz` can be used as a health check.

To run the Workers version locally:

```bash
npx wrangler dev --var ADMIN_PASSWORD:admin1234
```

## Inspecting the database

`GET /api/admin/db-dump` returns every table as JSON, with password hashes and session tokens redacted. Options:

- `?details=1` includes the full per-exam JSON reports.
- `?table=Users` returns a single table.

The dump is open to everyone when `ADMIN_KEY` is unset and `NODE_ENV` isn't `production`. Otherwise it requires an admin login or the admin key. Inside the app, the same data is shown in the **ตรวจสอบฐานข้อมูล** tab.

## Adding questions

You can add questions in the admin tab **จัดการข้อสอบ**, either one at a time with the form or in bulk by pasting JSON. You can also call the API directly:

```bash
curl -X POST http://localhost:3000/api/admin/questions \
  -H "Authorization: Bearer <admin token>" -H "Content-Type: application/json" \
  -d '[{"subject":"math","subcategory":"algebra","educationLevel":"m3","examType":"lower_secondary","difficulty":2,
        "text":"ถ้า 2x + 3 = 11 แล้ว x มีค่าเท่าใด","choices":["3","4","5","7"],"correctIndex":1,
        "explanation":"2x = 8 ดังนั้น x = 4"}]'
```

## Files

- `app-core.js`: the whole REST API (auth, exam engine, rewards, shop, leaderboard, activity feed, admin), shared by both entry points
- `server.js`: Node.js entry: static files, Socket.io realtime, SQLite file or Turso; exports the Express app on Vercel
- `worker.js` + `wrangler.jsonc`: Cloudflare Workers entry: static assets, D1, polling realtime
- `database.js`: schema, seed data, password hashing, initialization and the db-dump route
- `lib/`: storage backends (`db-sqlite.js`, `db-libsql.js`, `db-d1.js`) behind one interface, plus `lazy-db.js` for opening the database on the first request
- `public/`: the single-page frontend (`index.html`, `styles.css`, `app.js`)
