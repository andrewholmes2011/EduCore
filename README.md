# EduCore

Classroom screen sharing on Cloudflare Workers, D1, Durable Objects and the
Realtime SFU.

- **Teacher console** — `/teacher.html` (sign in, pick a classroom, share a screen)
- **Student view** — `/` (join with a six-character code, watch the share)
- **TeachControl agent** — `/teachcontrol.html` (host agent for device commands)

## Layout

```
migrations/0001_init.sql     D1 schema
public/                      static assets (served by the ASSETS binding)
  common.js                  shared helpers: api(), connectSocket(), waitForIceGathering()
  index.html + student.js    student join + viewer
  teacher.html + teacher.js  teacher console
  teachcontrol.html          device agent (script inline)
  styles.css                 shared theme
scripts/hash-password.mjs    generates a password_hash for the teachers table
src/auth.ts                  HMAC session tokens, PBKDF2 verification
src/classroom.ts             ClassroomRoom Durable Object (one per classroom code)
src/index.ts                 router + API
src/sfu.ts                   Realtime SFU client
src/types.ts                 Env and row types
wrangler.jsonc               bindings, assets, D1, DO migrations
```

## First-time setup

```bash
npm install
```

1. **Create the D1 database** (skip if it already exists):

   ```bash
   npx wrangler d1 create screencast
   ```

   Copy the returned `database_id` into `wrangler.jsonc`.

2. **Apply the schema:**

   ```bash
   npm run db:migrate
   ```

3. **Create a teacher account:**

   ```bash
   npm run hash-password -- 'your-password'
   ```

   Then insert the row (paste the hash the script printed):

   ```bash
   npx wrangler d1 execute screencast --remote --command \
     "INSERT INTO teachers (username, password_hash) VALUES ('teacher', 'pbkdf2\$100000\$...\$...')"
   ```

4. **Create a Realtime SFU app** in the dashboard (Realtime → SFU), then set the
   secrets:

   ```bash
   npx wrangler secret put SESSION_SECRET      # any long random string
   npx wrangler secret put SFU_APP_ID
   npx wrangler secret put SFU_APP_SECRET
   ```

5. **Deploy:**

   ```bash
   npm run deploy
   ```

## Local development

```bash
cp .dev.vars.example .dev.vars   # fill in the values
npm run db:migrate:local
npm run dev
```

## Notes

- **Every `wrangler deploy` drops all live WebSockets.** Don't deploy during a
  lesson — teacher and student pages will show a reconnect banner.
- The SFU uses **non-trickle ICE**. Both `teacher.js` and `student.js` call
  `waitForIceGathering()` before posting SDP; without it the SFU accepts the
  request but never routes media.
- Workers Logs are enabled in `wrangler.jsonc`. If a request 500s, the response
  body now carries the real error message instead of a generic string.
- If your Durable Object already exists under a different migration tag, keep
  your original `migrations` block in `wrangler.jsonc` — changing the tag on an
  existing class will fail to deploy.
