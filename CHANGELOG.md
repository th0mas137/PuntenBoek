# Changelog

## 3.1.0 – 2026-12-27 · Points on a total

### Added
- **Punten invoeren → "Toets op … punten":** total per EVA (1–200, shared, column `tests.max_points`). When set, a row *Punten op 20* takes the points per pupil and fills the score on 5 (points ÷ total × 5, two decimals) and colour for every goal of the EVA. `5/7` = own total for one pupil. Asks before replacing different scores per goal.
- Every score cell (also in **Per leerling** and when pasting) accepts `14/20`.

### Changed
- Single scores show up to two decimals (was one), so the number always matches its colour and pressing Enter on a cell no longer rounds the stored score. Averages still show one decimal.

### Notes
- Only the score on 5 is stored; points are calculated back from it. Changing the total therefore does not change existing scores.
- Database schema v3 is applied automatically at the first start (one added, optional column). Make a backup first: `npm run backup`.

## 3.0.0 – 2026-12-09 · Shared puntenboek, full management, new layout

### Added
- **Beheer:** manage klassen, leerlingen, vakken, periodes, EVA's and the doelen tree (titels/doelen at any depth, code, omschrijving, voorbeeld, reorder, indent/outdent) in one place.
- **Prullenbak:** soft delete with restore; scores are kept until permanent deletion.
- **Import:** pupils (paste column / CSV) and goals (`Niveau | Code | Omschrijving | Voorbeeld | Scorebaar`).
- **Rapport:** printable / PDF report per pupil or whole class, period filter, comment, CSV.
- **Overzicht** per EVA and per doel; **Per leerling** is editable.
- Score entry: Dutch decimal comma, ↑/↓ ±0,5, Enter / Shift+Enter next/previous row, Esc undo, paste a block from Excel, goal search, example (ⓘ) per goal, averages per goal/pupil, autosave with status and retry.

### Changed
- **One shared dataset** for all allow-listed teachers with stable ids (was: one index-based JSON gradebook per teacher). Per-cell score saves, audit log of every change (`change` lines).
- **Goals replaced by the RAVI lists** (`Puntenboek doelen RAVI.html`): Nederlands Fase 1–3 reworked (bouwstenen → leerplandoelen → ik-doelen with examples); Frans and EVA's unchanged. Existing scores are remapped **by goal code** (all 611 kept in the dry run; NL Fase 2 `BV1_02.07` became scorable because it had scores).
- New frontend: ES modules without build step, tabs + klas·vak picker, `<dialog>` dialogs, dark mode, print styles. Strict CSP kept.

### Upgrade
Automatic on first start (backup `data/backups/pre-v2-*.db`); requires `data/goals.json`. See README → *Upgrade from v2*.

### Removed
- `npm run gradebook` (per-teacher gradebooks no longer exist), `src/seed.js`, `src/validate.js`.

## 2.0.4 – 2026-12-06
- Fix: Google login failed with `invalid_client: The OAuth client was not found`. The library's default token-endpoint auth (HTTP Basic) percent-encodes `-`/`.` in the client ID per RFC 6749, which Google does not decode. Now uses `client_secret_post` (supported by Google). Not caught by the mock-provider tests because that provider decodes correctly.

## 2.0.3 – 2026-12-06
- Log the identity provider's error code/description on failed SSO callbacks (was only a generic message).

## 2.0.2 – 2026-12-06
- `TRUST_PROXY` accepts the proxy's IP address(es) besides a hop count, so only the real cloudflared host may set the client IP.
- `HOST`/`TRUST_PROXY` moved from `ecosystem.config.cjs` to `.env`; README covers cloudflared on another machine.

## 2.0.1 – 2026-12-06
- Fix: pm2 crash-loop `node: bad option: --disable-warning` on servers with older Node. The flag is removed; the SQLite notice is filtered in the new entry point `src/start.js`, which also refuses to start on Node < 22.13 with a clear message.
- pm2: `min_uptime` 10 s / `max_restarts` 10 to stop endless restart loops.
- README: Node installation via NodeSource.

## 2.0.0 – 2026-12-06 · Google SSO replaces the custom login

**Why:** use an established, well-tested sign-in instead of self-written password/session code.

### Changed
- **Authentication:** Google OpenID Connect via `express-openid-connect` (Auth0/Okta, built on the OpenID-certified `openid-client`). Authorization-code flow + PKCE, `state`/`nonce` checks, encrypted HttpOnly session cookie (2 h idle / 12 h max), telemetry off.
- **Authorization:** `ALLOWED_EMAILS` allow-list (exact emails and/or `@domain`, verified emails only). Checked in `afterCallback`, so no session is created for others, and again on every request.
- **Everything behind SSO:** the app (`app/`) and `/api/*`. Only `/healthz`, `style.css` and the logged-out/denied pages are public; they contain no data.
- **Origin check:** now compares exactly against `BASE_URL` (Origin header required on mutations).
- **Database:** `gradebooks` keyed by Google email; `users` and `sessions` tables removed.
- **Config:** `BASE_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET` (≥ 32 chars) and `ALLOWED_EMAILS` are required and validated at startup. `PUBLIC_ORIGIN` and `COOKIE_SECURE` are removed (derived from `BASE_URL`). `OIDC_ISSUER_TEST` exists for tests only and is ignored when `NODE_ENV=production`.
- **Client:** logout → `/logout`, 401 → `/login`, 403 → denied page.

### Removed
- `scripts/user.js` (passwords), login page, scrypt/session code, `express-rate-limit` (Google handles sign-in abuse).

### Added
- `scripts/gradebook.js`: `list` / `import <email> <file>` / `remove <email>`.
- `public/logged-out.html`, `public/denied.html`.

### Verification
26/26 end-to-end checks with a local OpenID mock provider (`oidc-provider`) and headless Chrome:
- **Without a session:** every app and API path redirects to login or returns 401. The auth request uses code + PKCE S256 + the right scopes and redirect URI. A forged callback is rejected.
- **Allowed user:** lands in the app, edits save and survive a reload, the cookie is HttpOnly, logout works and the API returns 401 afterwards.
- **Domain allow-list:** a domain match works, including mixed-case addresses.
- **Refused:** a non-listed account gets the denied page with no session; an unverified email gets the denied page.
- **Browser:** no JS errors or CSP violations.

Startup config validation was also tested, and the production build ignores the test issuer override.

## 1.0.0 – 2026-12-06 · Conversion from single-file Claude artifact to hostable Node app

### Origin
`Puntenboek doelen.html` (83 KB, one file): all data (6 subjects, class lists with pupil names, tests, goals, scores) embedded in a `<script id="data">` block; saves went to `localStorage` and the Claude-only `claude.use('db')` API; CSV export used the Claude-only `claude.use('downloads')`. It could not run outside Claude, and had no access control.

### Architecture
- **Runtime:** Node ≥ 22.13, Express 5, helmet, express-rate-limit (3 deps, 0 audit findings).
- **Database:** SQLite via built-in `node:sqlite`: one file, no server, no native compilation. WAL mode, foreign keys, busy timeout. Tables: `users`, `sessions`, `gradebooks`.
- **Data model kept:** one JSON state per teacher in the same format the original used (`"goal,test,student" → score` etc.). This means the proven UI logic did not need rewriting, and old saves can be imported 1:1.
- **Process:** pm2, single fork instance (`ecosystem.config.cjs`), graceful shutdown on SIGINT/SIGTERM, `/healthz`.

### Changes to the app
- Split into `public/index.html`, `public/app.js`, `public/style.css`; view/grid logic **unchanged in behaviour**.
- Pupil data moved out of the HTML into `data/seed.json` (server-side), served only to logged-in users via `GET /api/bootstrap`.
- Saving: `PUT /api/state`, 500 ms debounce, one request in flight, optimistic locking (`version`), retry on network/5xx errors.
- Inline `style="…"` attributes replaced by classes (needed for a strict CSP without `unsafe-inline`).
- CSV export: plain Blob download; CRLF; cells starting with `= + - @` prefixed with `'` (CSV/formula-injection protection).
- `esc()` now also escapes `'`. Test titles limited to 200 chars, max 100 extra tests per subject (UI + server).
- Added: login page, logout button, logged-in user display.

### Security
- Login required. scrypt password hashes; passwords generated by CLI (never typed or stored in shell history).
- Session tokens: 256-bit random, only SHA-256 stored; `__Host-` cookie, HttpOnly, Secure, SameSite=Strict; 2 h idle / 12 h absolute.
- CSRF: SameSite=Strict + JSON-only mutations + Origin check (`PUBLIC_ORIGIN` or Host/X-Forwarded-Host).
- Login rate limiting per account+IP and per IP; constant-time-ish response for unknown users (dummy hash).
- helmet headers, strict CSP, HSTS (production), `X-Powered-By` off, `Cache-Control: no-store` on API.
- Strict server-side validation of every save (allowed keys only, index bounds vs. seed, score 0–5, text length).
- Structured JSON logs (requests, logins, failures, rejections, errors) without bodies, passwords, tokens or grades.

### Operations
- `npm run import-html`: extract seed from the original HTML.
- `npm run user -- add|reset|remove|list|import`.
- `npm run backup`: online `VACUUM INTO` snapshot with retention.

### Independent review (subagent) – findings fixed
| Finding | Fix |
|---|---|
| Origin check failed behind nginx without `Host` header → every login 403 | `PUBLIC_ORIGIN` setting + `X-Forwarded-Host` support; documented |
| Per-IP login limit: one pupil behind school NAT locks out all teachers | limit per account+IP (10), looser per IP (100) |
| "Browser close = logout" not reliable; no absolute session cap | 2 h idle + 12 h absolute cap; comment corrected |
| Body limit (1 MB) below a full gradebook (~2 MB); extra-test cap only server-side | 5 MB limit; cap enforced in UI |
| Saves silently dropped after a 400/409/401 | grid becomes read-only with alert; 401 edits stashed in `sessionStorage` and restored after re-login |
| Lost response → false "changed elsewhere" conflict | 409 returns server copy; client accepts if identical |
| No save on tab close during debounce | `pagehide` keepalive save (≤ 60 KB) |
| Stored state incompatible with a changed seed crashed the UI | validated on load, clear error + log |
| Old edits in localStorage/Claude storage not migrated | `user import` command + README procedure |
| Failed-login log could contain a password typed as username | logs account name only if it exists |
| DB/backups in OneDrive folder / unencrypted | documented (`DB_PATH`, off-site encrypted backups) |

### Verification
- API end-to-end (23 checks): auth, 401/403/415/409/400 paths, validation bounds, persistence, headers/CSP, logout, proxy origin, rate-limit isolation, import CLI.
- Headless Chrome end-to-end: login → edit score (colour band) → rename test → add test → 3 views → CSV export → reload persistence → session expiry + automatic restore → logout. No JS errors, no CSP violations.
