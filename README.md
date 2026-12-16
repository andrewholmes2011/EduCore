# Classroom Broadcast

A self-hosted classroom screen-broadcast app on Cloudflare. A teacher signs in at `/teacher`, shares a screen, window, or tab, and students on the school network see it at `/` in a normal browser with no install.

## Status: read this first

This code is a complete implementation, but **it has not been deployed or tested against a live Cloudflare account**. I could not run `wrangler`, reach the Realtime SFU, or test with real browsers or 25–35 viewers. Treat the test checklist in section 7 as the acceptance plan, not as completed results.

The Realtime SFU call sequence in `src/sfu.ts` and `src/index.ts` follows the publish and subscribe flow as I understand it. **Check the paths and body shapes against the current Cloudflare Realtime SFU documentation before deploying.** If they differ, the fix is contained in `src/sfu.ts` and the two SFU handlers in `src/index.ts`.

## 1. What is included

```
classroom-broadcast/
├── package.json, tsconfig.json, wrangler.jsonc
├── .dev.vars.example              local secrets template
├── migrations/0001_init.sql       D1 schema (separate database)
├── scripts/hash-password.mjs      creates teacher password hashes
├── src/
│   ├── index.ts                   Worker: routing, auth, classrooms, broadcast, SFU, devices
│   ├── classroom.ts               Durable Object: broadcast state, WebSocket fan-out, safety timer
│   ├── auth.ts                    signed session tokens, PBKDF2 password checks
│   ├── sfu.ts                     Cloudflare Realtime SFU REST client
│   └── types.ts
└── public/                        static assets (served by Workers Static Assets)
    ├── index.html, student.js     student homepage (/)
    ├── teacher.html, teacher.js   teacher dashboard (/teacher)
    ├── common.js                  API helper, ICE config
    └── styles.css
```

## 2. How it works

- **Student page (`/`)** shows "Waiting for teacher to start screen sharing" and connects over a WebSocket to the Durable Object for the classroom code. It does not poll. When a broadcast starts, the student page subscribes to the Realtime SFU session and displays the stream.
- **Teacher page (`/teacher`)** requires login. The teacher picks a screen, window, or tab with `getDisplayMedia()`. The browser publishes it over WebRTC to the SFU, so the teacher uploads one stream no matter how many students are watching.
- **Durable Object (one per classroom code)** holds the active broadcast, counts viewers, and fans out state changes. If the teacher's publishing tab disappears, a 15-second timer ends the broadcast so students are not left on a dead stream.
- **Security:** the SFU App Secret and session secret live only in Worker secrets. Teacher APIs check the session cookie on every request. Students can only subscribe to the currently active publisher session, and they have no control channel to the teacher's computer.

## 3. Prerequisites

- Node.js 20 or newer
- A Cloudflare account with Workers, D1, and Realtime enabled
- HTTPS for the teacher page. Browsers only allow screen capture on secure origins. `localhost` also works for development.

## 4. Local development

```bash
npm install
cp .dev.vars.example .dev.vars          # then edit the two secret values
# Put any random 32+ character string in SESSION_SECRET.
# Put the Realtime App Secret in SFU_APP_SECRET.

# Create a local D1 database and apply the schema
npm run db:migrate:local

# Create a teacher account (run in a shell; the password ends up in shell history, so use a throwaway password for local testing)
npm run hash-password -- "a-test-password-123"
# Copy the printed hash, then:
npx wrangler d1 execute classroom-broadcast --local --command \
  "INSERT INTO teachers (username, password_hash) VALUES ('teacher1', 'PASTE_HASH_HERE');"

npm run dev
```

Open `http://localhost:8787/` for the student page and `http://localhost:8787/teacher` for the teacher page.

Note: a local Worker cannot reach the live Realtime SFU unless the App ID and secret are valid. Screen sharing needs a real Realtime app even in development.

## 5. Cloudflare setup (production)

1. **Create a separate D1 database.** Do not reuse the EduCore database.
   ```bash
   npx wrangler d1 create classroom-broadcast
   ```
   Copy the returned `database_id` into `wrangler.jsonc`, replacing `REPLACE_WITH_D1_DATABASE_ID`.

2. **Create a Realtime SFU app.** In the Cloudflare dashboard, go to Realtime → SFU → Create app. Copy the App ID into `SFU_APP_ID` in `wrangler.jsonc`. Create an App Secret and store it as a Worker secret in step 4.

3. **Apply the schema to production.**
   ```bash
   npm run db:migrate:remote
   ```

4. **Set secrets.**
   ```bash
   npx wrangler secret put SESSION_SECRET      # 32+ random characters, e.g. openssl rand -base64 48
   npx wrangler secret put SFU_APP_SECRET      # from step 2
   ```

5. **Create teacher accounts.** Use a password of at least 12 characters, and never store it in a file.
   ```bash
   npm run hash-password -- "your-strong-password"
   npx wrangler d1 execute classroom-broadcast --remote --command \
     "INSERT INTO teachers (username, password_hash) VALUES ('mrsmith', 'PASTE_HASH_HERE');"
   ```

6. **Deploy to a workers.dev subdomain first.**
   ```bash
   npm run deploy
   ```
   Test here before touching the production domain (section 8).

7. **Attach the domain only after testing.** Add a custom-domain route to `wrangler.jsonc`:
   ```jsonc
   "routes": [{ "pattern": "YOURDOMAIN.com", "custom_domain": true }]
   ```
   Then run `npm run deploy` again.

## 6. Configuration reference

| Name | Where | Purpose |
|---|---|---|
| `SFU_APP_ID` | `wrangler.jsonc` vars | Realtime app ID (not secret) |
| `EXCLUDED_IPS` | `wrangler.jsonc` vars | Comma-separated IPs excluded from device targeting. Default `10.224.168.7`. |
| `SESSION_SECRET` | Worker secret | Signs teacher session cookies |
| `SFU_APP_SECRET` | Worker secret | Authenticates calls to the Realtime SFU |
| `DB`, `ASSETS`, `CLASSROOM` | bindings | D1, static assets, Durable Object |

## 7. Test checklist (to be performed before use)

Mark each item only after it has been performed:

- [ ] `/` loads the waiting screen with "Waiting for teacher to start screen sharing"
- [ ] `/teacher` shows the teacher login, not the student page
- [ ] A wrong password is rejected; the correct password signs in
- [ ] Creating a classroom returns a 6-character code that a student can enter
- [ ] A student with a wrong code sees an error and no teacher controls
- [ ] `GET /api/devices` and `/api/broadcast/status` return 401 without a teacher cookie
- [ ] Teacher selects a window and starts; the status badge shows Live
- [ ] Student sees the screen within a few seconds without reloading
- [ ] Clicking "End broadcast" returns students to the waiting screen with the ended notice
- [ ] Closing the teacher tab during a broadcast ends it for students within about 15 seconds
- [ ] Browser "Stop sharing" ends the broadcast
- [ ] Student Wi-Fi/cable disconnect and reconnect resumes the stream
- [ ] Full screen works from the student page button
- [ ] Load test: 25–35 viewers on the school network, with teacher CPU and upload bandwidth observed
- [ ] `wrangler tail` shows no secrets or session tokens in logs
- [ ] Existing EduCore data is unchanged (compare row counts before and after)

## 8. EduCore preservation, domain switch, and rollback

1. **Inspect before changing.** Record the current EduCore architecture, deployed Worker or Pages project, routes, and database binding. Do not deploy this project onto the existing EduCore Worker or Pages project.
2. **Back up.** Export the EduCore database (`wrangler d1 export <name> --remote --output backup.sql`) and archive the current site files. Store the backup somewhere separate.
3. **Test separately.** Deploy this app to its own workers.dev URL and run the checklist in section 7.
4. **Switch the domain only after tests pass and migration is approved.** Keep the EduCore route configuration written down so it can be restored.
5. **Rollback.** Remove the `routes` entry from this project and redeploy, or re-point the domain to the previous EduCore Worker or Pages deployment. Restore the EduCore data from the backup only if it was changed. This app never touches EduCore tables because it uses its own D1 database.

## 9. Known limitations and recommended next steps

- **Authentication is password-only.** This is acceptable for a pilot. For production, put `/teacher` and `/api/auth/*` behind Cloudflare Access or school SSO.
- **No rate limiting in the code.** Add a Cloudflare rate-limiting rule for `/api/auth/login`.
- **No Content-Security-Policy header.** Add a `_headers` file in `public/` once the SFU and CDN requirements are confirmed.
- **Teacher stream does not auto-resume.** If the teacher's connection fails, the teacher must click Start again. Students reconnect automatically.
- **Students who reload** rejoin using the default active classroom, or the code saved in their browser.
- **Device registration is administrative only.** Devices are recorded and excluded per IP, but there is no UI yet for managing them. Viewers are not tied to devices. Stream access is controlled by classroom code, not device.
- **Classroom codes are not secret enough to stop a determined student from joining a different classroom.** Codes are short and shared. Use SSO for stronger access control.
- **Load testing has not been done.** Realtime SFU handles fan-out, but verify on the school network.
- **Student-to-session check.** `/api/sfu/answer` does not confirm that the session belongs to the requesting viewer. The risk is low because session IDs are random and only the publisher session is advertised, but it should be tightened with a viewer-session table.

## 10. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Teacher page says "Screen selection was cancelled or blocked" | Browser permission denied, or the page is not on HTTPS | Use the HTTPS domain and allow screen capture |
| "Realtime SFU POST ... failed (401/403)" | Wrong `SFU_APP_ID` or `SFU_APP_SECRET` | Recheck both values in the dashboard and re-run `wrangler secret put SFU_APP_SECRET` |
| Student stuck at "Connecting…" | Subscribe or answer call failed, or the publisher ended | Check `wrangler tail` for SFU errors; confirm the teacher is still live |
| Students never see the broadcast on the school network | Network blocks UDP/WebRTC or STUN | Ask IT to allow outbound UDP to Cloudflare; confirm `stun.cloudflare.com:3478` is reachable |
| Teacher page keeps showing "Another broadcast is still active" | Previous teacher tab closed less than 15 seconds ago | Wait for the grace period, or click End broadcast from the new tab after it expires |
| `Teacher sign-in required` after login | `SESSION_SECRET` changed, or the cookie was blocked | Sign in again; use HTTPS so the Secure cookie is sent |
| "Invalid publish request" | Mismatched `mid` or missing SDP | Hard-refresh the teacher page and check the browser console for errors |
| D1 errors about missing tables | Migrations not applied | Run `npm run db:migrate:remote` |
