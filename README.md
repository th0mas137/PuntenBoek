# Puntenboek doelen

Gradebook per learning goal (“doel”) for teachers. Node.js + Express + SQLite (built-in `node:sqlite`), Google sign-in, hosted with pm2.

## Requirements
- Node.js **≥ 22.13** (built-in SQLite, no native build step); Node 24 LTS recommended. Debian/Ubuntu's own `nodejs` package is too old – use NodeSource:
  `curl -fsSL https://deb.nodesource.com/setup_24.x | sudo bash - && sudo apt-get install -y nodejs`
- pm2 (`npm i -g pm2`)
- HTTPS in front (e.g. Cloudflare Tunnel, Caddy or nginx). **Pupil data = personal data (GDPR).**
- A Google OAuth client (Web application) with redirect URI `<BASE_URL>/callback`

## Install
```bash
npm ci --omit=dev
npm run import-html -- "/path/to/Puntenboek doelen.html"   # optional, one-time: start data (data/seed.json)
npm run import-html -- --goals "/path/to/Puntenboek doelen RAVI.html"   # optional: goal lists (data/goals.json)
cp .env.example .env && chmod 600 .env                      # fill in BASE_URL, Google client, secret, allow-list
pm2 start ecosystem.config.cjs && pm2 save && pm2 startup
pm2 install pm2-logrotate
```
Health check: `GET /healthz` → `ok`. Without seed files the app starts empty: create everything under **Beheer**.

## Access control
- **Authentication:** Google (OpenID Connect, authorization-code flow + PKCE) via `express-openid-connect`.
- **Authorization:** `ALLOWED_EMAILS` in `.env`: exact addresses and/or `@domain` (whole Workspace domain). Google must report the email as verified.
- Add/remove a teacher: edit `ALLOWED_EMAILS`, then `pm2 restart puntenboek`. Removal takes effect immediately, also for open sessions (the list is checked on every request).
- Teachers need a Google account. It does not have to be Gmail: create one with an existing (school) address via accounts.google.com → *Create account* → *Use my current email address instead*.
- Sessions: encrypted HttpOnly cookie, 2 h idle / 12 h maximum. *Afmelden* ends the app session (not the Google session).

| Path | Access |
|---|---|
| `/healthz`, `/style.css`, `/logged-out.html`, `/denied.html` | public (no data) |
| `/login`, `/callback`, `/logout` | SSO flow |
| `/api/*` | allow-listed users only (401/403 JSON otherwise) |
| everything else (the app) | allow-listed users only (redirect to Google otherwise) |

## Cloudflare Tunnel
`BASE_URL` = the public `https://` hostname of the tunnel.
- **cloudflared on the same machine:** tunnel service `http://127.0.0.1:3000` (not `localhost`: may resolve to `::1`); `.env`: `TRUST_PROXY=1`.
- **cloudflared on another machine:** `.env`: `HOST=<this server's LAN IP>`, `TRUST_PROXY=<cloudflared IP>`; tunnel service `http://<LAN IP>:3000`; firewall port 3000 to the cloudflared IP only (see below).

## Using the app
One **shared** puntenboek for all allow-listed teachers (everyone sees and edits the same data; every change is logged with the teacher's email).

| Tab | Purpose |
|---|---|
| **Punten invoeren** | pick klas · vak (top) and an EVA (left). Type scores 0–5 (`3,5` or `3.5`). <kbd>↑</kbd>/<kbd>↓</kbd> ±0,5 · <kbd>Enter</kbd> next row · <kbd>Esc</kbd> undo cell · paste a block from Excel. Any score cell also accepts points on a total (`14/20` → 3,5). **Toets op … punten:** fill in the total of the test (e.g. 20) and a row *Punten op 20* appears: type the points per pupil and the score on 5 and its colour are filled in for every goal of the EVA (empty total = row hidden). Saves automatically (status top right). "Doelen kiezen" selects the goals of the EVA. |
| **Per leerling** | one pupil, all goals × EVA's, editable, averages per period |
| **Overzicht** | class results per EVA or per doel, CSV export |
| **Rapport** | printable report (Afdrukken / PDF) per pupil or the whole class, period filter, optional comment (not stored), CSV |
| **Beheer** | manage everything: klassen & leerlingen, vakken, doelen (tree: titels and scorable doelen, examples), EVA's, periodes, prullenbak |

- **Deleting is reversible:** deleted items go to *Beheer → Prullenbak* (scores are kept) until permanently deleted.
- **Import:** leerlingen = paste a column of names (Excel/CSV). Doelen = paste/CSV with columns `Niveau | Code | Omschrijving | Voorbeeld | Scorebaar` (Niveau 1–4 = depth; Scorebaar `ja`/`nee`, `nee` = titel).
- A goal that already has scores cannot be turned into a titel, and a period with EVA's cannot be deleted.

## Data & backups
- Database: `data/puntenboek.db` (WAL mode). **Do not place it in a OneDrive/Dropbox-synced folder.**
- `npm run backup` → consistent online snapshot in `data/backups/` (keeps 30). Schedule daily, e.g. cron:
  `15 2 * * * cd /home/axluto/puntenboek && npm run backup >> data/backups/backup.log 2>&1`. Copy backups off the server, encrypted.
- Restore: `pm2 stop puntenboek`, replace `data/puntenboek.db` with a backup (delete `-wal`/`-shm`), `pm2 start puntenboek`.

### Upgrade from v2 (one-time, automatic)
On first start of v3 an empty shared model is filled from the existing v2 data:
- **Source:** the single v2 gradebook in the database (set `MIGRATE_FROM=<email>` if there are several), else the scores in `data/seed.json`.
- **Goals:** from `data/goals.json` (the RAVI goal lists, created with `npm run import-html -- --goals "Puntenboek doelen RAVI.html"`), else from the seed. Scores are mapped to goals **by code** (then by text), so the reworked Nederlands goals keep their scores. Scored goals that no longer exist end up under the titel *Vervangen doelen (met scores)* – nothing is lost.
- A backup `data/backups/pre-v2-<time>.db` is written first; the log shows `legacy data migrated` with counts.
- `data/seed.json` and `data/goals.json` are only read during this migration; afterwards everything is managed in **Beheer**.

## Logs
JSON lines (`pm2 logs puntenboek`): requests (method, path, status, ms, ip, user), logins, denied logins, every data change (`change`: user, action, ids), rejected changes, errors. Never logged: request bodies, query strings (OAuth codes), tokens, grades.

## Security summary
- No passwords in the app; Google handles sign-in (incl. 2-step verification). Client secret only server-side.
- Allow-list enforced at login (no session is created for others) **and** on every request.
- CSRF: SameSite=Lax cookie + JSON-only mutations + exact Origin check against `BASE_URL`; OAuth `state`, `nonce` and PKCE handled by the library.
- Strict CSP (`script-src 'self'; style-src 'self'`), helmet headers, HSTS.
- Every change validated server-side (types, lengths, score 0–5, ownership of ids, goal-tree cycles) and applied in one transaction; scores are saved per cell, so colleagues editing at the same time do not overwrite each other. Unsaved scores are retried and shown in the status.
- The UI builds the DOM without `innerHTML`, so names and goal texts cannot inject HTML.
- Config is validated at startup (missing/weak settings → the app refuses to start).
- Single pm2 instance (fork mode), **not** cluster mode.

## Local development
Add `http://localhost:3000/callback` as an extra redirect URI in the Google client, then in `.env`: `BASE_URL=http://localhost:3000` and `npm run dev`.

## Layout
```
src/start.js           entry point: Node version check, then loads server.js
src/server.js          routes, security headers, logging, lifecycle
src/auth.js            Google SSO, allow-list, CSRF guard
src/api.js             REST API (structure, scores, reorder, trash)
src/db.js              SQLite schema + migrations
src/migrate-legacy.js  one-time v2 → v3 data migration
src/config.js          .env configuration + validation
app/                   the app (ES modules, no build step) – only served to allow-listed users
  js/main.js           shell + router;  js/store.js state + score saving;  js/views/*.js tabs
public/                public assets: style.css, logged-out / denied pages
scripts/               import-html (seed/goals from the old HTML), backup
```
