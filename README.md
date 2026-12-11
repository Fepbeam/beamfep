# ScholarQuest – สนามสอบนักปราชญ์

A gamified academic exam and practice platform with a fully Thai UI. Built with Express, SQLite (`sqlite3`) and Socket.io.

## Run

```bash
npm install
node server.js
```

Then open http://localhost:3000.

- The database file `exam_platform.db` is created and seeded automatically on first start (71 Thai questions, 24 shop items).
- A default admin account is created on first start: `admin` / `admin1234`. Set `ADMIN_PASSWORD` before the first start to choose a different password.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `./exam_platform.db` | SQLite file location |
| `ADMIN_PASSWORD` | `admin1234` | Password for the seeded `admin` account |
| `ADMIN_KEY` | *(empty)* | If set, admin APIs and the DB dump also accept `?key=<ADMIN_KEY>` or the `x-admin-key` header |
| `NODE_ENV` | | Set to `production` to stop the DB dump being open to everyone |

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

- `server.js`: API, auth, exam engine, rewards, shop, leaderboard and realtime events
- `database.js`: schema, seed data and the db-dump route
- `public/`: the single-page frontend (`index.html`, `styles.css`, `app.js`)
