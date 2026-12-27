# Yummy Inventory — Sprint Plan

Status: planning approved, no code written yet.
Owner: Stephen Helman (OP Web Studio). Client: Gabe, La Michoacana Yummy (El Paso, TX).
This file is the source of truth for scope, decisions and order of work. Claude Code reads it at the start of every sprint and does not deviate from it without Stephen's explicit approval. When a decision changes, this file is updated first.

---

## 1. What we are building

A standalone, mobile-first inventory app that replaces Gabe's Apple Numbers spreadsheet.

- Staff log in on their own phone (tap name, enter PIN) while physically at the shop, and enter on-hand counts. Counts work with no internet and sync automatically when the connection returns.
- Managers and the Owner manage products, suppliers, locations, target amounts (par), units, users and settings, from anywhere.
- Every Sunday night (configurable), an email lists what to buy, grouped by supplier, calculated from par minus the latest count, converted into the units each supplier sells.
- Every count and every admin change is permanently logged by person, time and GPS reading, and is downloadable as CSV.

### Non-goals (this project)

- No connection to Yummy Finances, Plaid, bank data or Gabe's other businesses. Fully separate repo, database, hosting project and env vars.
- No Clover integration (Product.cloverItemId is reserved for later).
- No automatic ordering or payments. No prices or costs.
- No time clock. The auth, device and geofence layers are built so a time clock can be added later as a separate project, but nothing time-clock specific is built now.
- One store. `storeId` exists on business tables so a second location does not require a rewrite, but there is no multi-store UI.

---

## 2. Dev flow (non-negotiable)

1. **Audit first.** Each sprint starts with a read-only pass: Claude Code reads this file and the relevant code, summarizes the current state and its plan for the sprint, lists any conflicts with this document, and stops. Coding starts only after Stephen says go.
2. **One sprint at a time, one task at a time** within it. No work from a later sprint.
3. **Claude Code never commits.** It ends each task with the commit message(s); Stephen runs them.
4. **Verification per task:** `tsc --noEmit`, `next build`, `npm run check:i18n`, and only the checks for the feature being built. No full test-suite runs unless a sprint says so.
5. **Ask before adding dependencies** not named in this file.
6. **Never propose an approach this file marks as rejected** (section 4).
7. Each sprint ends with: a summary, anything deferred, and an update to the "Sprint status" table (section 9) in this file.

### Branches

- `main` is the deployable trunk and the **migration trunk**.
- Work happens on `sprint/<n>-<slug>` branches, merged to `main` by Stephen.
- Every Prisma migration is authored once, on the sprint branch, against the DEV database, and reaches prod only through `migrate deploy` after merge. Never hand-edit a committed migration. New migrations always sort last.

---

## 3. Environments and databases

Two Neon databases from day one, in one Neon project:

|             | Prod                             | Dev                        |
| ----------- | -------------------------------- | -------------------------- |
| Neon branch | `main` (primary)                 | `dev` (child of main)      |
| Used by     | Vercel Production                | Local dev + Vercel Preview |
| Migrations  | `prisma migrate deploy` only     | `prisma migrate dev`       |
| Seeded with | Real CSV import, once, at launch | Same import, re-runnable   |

Rules:

- The prod connection string **never** goes in any local `.env` file. It exists only in Vercel's Production environment variables. Local `.env` points at dev. This is the main safeguard.
- Env vars: `DATABASE_URL` (pooled) and `DIRECT_URL` (unpooled, used by Prisma for migrations).
- `prisma migrate dev`, `prisma migrate reset` and `prisma db push` are only ever run against dev. If Claude Code is unsure which database a command targets, it stops and asks.
- Prod migrations: the Vercel build command runs `prisma migrate deploy` only when `VERCEL_ENV=production`, then `next build`. Preview builds do not migrate.
- Dev can be reset or re-branched from prod when needed. That is Stephen's call, not Claude Code's. After launch, re-branching copies real data (including PIN hashes) into dev; that is accepted.
- **Prod guard:** `scripts/check-env.ts` fails if `DATABASE_URL` or `DIRECT_URL` points at the prod Neon endpoint (the endpoint ID is committed in `scripts/prod-endpoint.txt`; it holds no password and is not a secret). It runs before `dev`, `db:migrate:dev` and `db:seed`. The only bypass is the one prod seed at the end of Sprint 4 (below).
- **Preview builds** use the dev database and never migrate it. Rule: a sprint branch's migration is applied to dev with `migrate dev` locally before that branch is pushed, so Preview always matches its code.
- **Production builds** run `migrate deploy` before the new code goes live, so every migration must be backward compatible with the code currently in production (add first, remove in a later release).
- **Prod seed (end of Sprint 4):** Stephen, not Claude Code, runs `npm run db:seed -- --prod-confirm` once, following `docs/PROD_SEED.md`, with the prod `DIRECT_URL` and a brand-new owner PIN typed for that one command and never saved to a file. The guard allows prod only with that flag, never with `--force`, and only into an empty catalog.
- **Git:** the project is its own repository (`git init` inside the project folder), pushed to a private GitHub repo `yummy-inventory`. It is never part of any parent repository.

Other env vars (added in the sprint that needs them): `SESSION_SECRET`, `REPORT_ENDPOINT_SECRET`, `SEED_OWNER_PIN`.

---

## 4. Locked decisions

### Stack

Next.js (App Router, TypeScript 5.9.x, `src/`), Prisma 7.10.1 + `@prisma/adapter-neon` + `@neondatabase/serverless` on Neon Postgres (connection config in `prisma.config.ts`, no `url`/`directUrl` in the schema), next-intl (en/es), plain CSS modules (no Tailwind), date-fns + date-fns-tz, bcryptjs, Vercel hosting. Node 22, npm. Dev tooling: `tsx`, `dotenv`. No release candidates of anything. PWA with a service worker for offline (Sprint 6; Serwist vs hand-written decided in that sprint's audit). Email via Google Apps Script (Sprint 8). No Resend, no Upstash, no NextAuth, no ESLint for now.

### Time

All business times are in `America/Denver` (El Paso is Mountain time). Stored as UTC, displayed and filtered in the store's time zone. Week boundaries, report periods and export ranges use the store time zone.

### Language

Whole app is translated (staff and admin screens). Each user has a `locale`; it is applied at login and can be switched from the menu. `npm run check:i18n` fails if `en.json` and `es.json` keys differ.

### Roles (fixed, no permission editor)

| Role    | Can                                                                                                                                                                                                           |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| STAFF   | Count items. See and correct their own counts from the last 3 days.                                                                                                                                           |
| MANAGER | Everything STAFF can, plus products, suppliers, locations, units, par, review queue; create/deactivate STAFF, reset their PINs, unlock them, reset their device; view and export logs; send the report early. |
| OWNER   | Everything, plus manage MANAGERs, store settings (geofence, report schedule and recipients, showParToStaff), and QR code sheets.                                                                              |

Deny by default. Every page, server action and route handler goes through one guard: `requireUser(minRole)`. Role and active status are re-read from the database on every request, never trusted from a cookie.

### Login

- Name grid, then PIN keypad (pattern from the Comfy Clean time clock, rewritten, not copied).
- PIN length: STAFF 4 digits; MANAGER and OWNER 6 digits.
- PINs hashed with bcryptjs. A PIN is only ever checked against the user whose name was tapped, so PINs do not need to be unique.
- Lockout: 5 wrong PINs lock that user for 15 minutes. The attempt counter is a single atomic update (a wrong PIN counts as attempt 1 if the previous failure was over 24 hours ago). A Manager or Owner can unlock early. Every attempt (success or failure) is written to `AuthAttempt`.
- The PIN is verified **before** any device or session check, and a device-check rejection does **not** count as a failed attempt. The "user not found" path takes the same time as a wrong PIN.

### Sessions and devices

- **STAFF: one device only.** The first successful login binds that user to a device ID (random ID stored on the phone). A login from a different device is refused with "This account is set up on another phone. Ask a manager." A Manager or Owner can reset the device binding.
- **STAFF session lifetime:** expires at 4:00 AM store time the next day (one business day at most). No "remember me".
- **MANAGER/OWNER:** may have up to 3 bound devices (phone, office computer, home), session idle timeout 30 minutes, absolute 12 hours.
- Session tokens are 32 random bytes, stored as SHA-256 hashes (not bcrypt). Cookie is httpOnly, secure, `sameSite=lax`, host-only (no hard-coded domain).
- There is a visible Log out button. Logging out with unsynced offline counts is blocked until they sync, with a clear message.
- **STAFF must use the installed Home Screen app.** On iOS the Safari tab and the Home Screen app have separate storage and cookies, so the same phone would look like two devices, and Safari deletes storage after 7 days without use unless the app is installed. Staff login only works in installed mode (`display-mode: standalone` / `navigator.standalone`). In a browser tab, staff see step-by-step "Add to Home Screen" instructions (iPhone and Android, en/es) instead of the PIN pad. The device ID is created inside the installed app. MANAGER and OWNER may use a normal browser.
- QR codes open the browser, not the installed app (an iOS limitation), so a QR cannot take staff to a screen inside the app. There is **one** QR code, to `/install`, used for first-time setup. Inside the installed app, staff pick a location from a list.
- **Session cookie and offline grace:** the session cookie's max age is the session expiry plus 48 hours. The server enforces the real expiry everywhere except `POST /api/counts/sync`, which accepts entries from an expired (not revoked) session when `countedAt` is before that session's `expiresAt`, within 48 hours. The session token itself is the proof. Expired sessions are kept (not deleted) for this window.
- Designed to be reused later by a time clock: devices and sessions are not inventory-specific.

### Geofence (replaces "stations")

- The store has a default location: `geoLat`, `geoLng`, `geoRadiusMeters` (default 150, allowed range 25-1000), set by the Owner on a "use my current location" screen (screen is Sprint 4; until then `npm run dev:store-geo` on dev).
- The browser's location is captured at **login** and at **the start of each count session**, together with its accuracy.
- **STAFF:** may only log in and start counting when the reading is inside the fence. The check is `distance - accuracy <= radius`, so a poor indoor reading near the shop still passes, **but a reading whose accuracy is worse than `MAX_ACCURACY_METERS` (100 m, in `src/lib/geo/fence.ts`) is never trusted**: without that cap a 5 km-accurate reading would pass from anywhere. If the cap is the only failing condition the app says "step near the door or a window and tap Try again" instead of "you are not at the shop". If location permission is denied or unavailable, or the store has no coordinates yet (fail closed), staff see instructions and cannot log in or count. Counts are refused, never accepted and flagged (Q1 settled).
- **MANAGER/OWNER:** not fenced. They can use every screen from anywhere. Their location is still recorded when the browser provides it.
- Each count entry stores the last verified fence check (lat, lng, accuracy, time, inside/outside, and `detail` when the reason needs more than OK/OUTSIDE/DENIED/UNAVAILABLE). The log and the CSV export show it.
- Spoofing GPS is possible. That is accepted. The goal is to stop casual "counting from the couch", and the log makes anything else visible.
- The login screen asks for location **before** showing the staff name grid. Off-site, only Manager and Owner names are shown.
- Staff see one line: "This app records your location when you log in and start a count." (under the PIN pad and on `/install`; no acknowledgment is stored).

### QR codes

There is **one** QR code, on a printable sheet headed "Yummy Inventory — staff setup" (en/es), pointing to `/install` on the production address. It opens the install instructions in the browser, because an installed app cannot be opened from a QR code. It carries no secret and no location link. The Owner prints it from `/settings/qr`; on a Preview deployment the sheet warns that the code points to a Preview address. Security comes from name + PIN + device + geofence, not the QR code.

### Measuring and ordering

Each product has: `orderUnit` (how it's bought), `countUnit` (how staff count it), `packSize` (count units per order unit), `par` (target, in count units), `cadence` (WEEKLY / BIWEEKLY / MONTHLY), `orderType` (AUTO / AS_NEEDED / TRACK_ONLY), a primary supplier and optional alternates, and `sortOrder` within its location.

Order quantity = `ceil(max(par - onHand, 0) / packSize)` in order units.

- A product is only included in a report when its cadence is due (based on `lastOrderedAt`) and it is AUTO.
- AS_NEEDED products appear in a separate "Check these" section with their latest count.
- TRACK_ONLY products are counted and logged but never ordered.
- **Hard rule for Sprint 7: a product with `needsReview = true` NEVER appears in the order email** (not in "to buy", not in "check these"), whatever its `orderType`. Such products appear only in a "still in review" count. `orderType` is stored freely while `needsReview` is true (so a half-finished review keeps the reviewer's choice); it takes effect only after a Manager clears the flag with "Looks good".
- **Target and par.** The product form edits the **target in buy units**; `par = target x packSize` (count units, `packSize` missing counts as 1), recomputed only when the target or pack size changes. An unreviewed imported product (for example par 4, orderUnit "cases", no packSize) therefore already reads as "target 4 cases".
- "On hand" for a report = the latest non-superseded count per product within the report period, by `countedAt`. A product with no count in the period goes in "Not counted", never treated as zero.
- **Changed unit (Sprint 7 rule).** When building "on hand", an entry whose stored `countUnit` differs from the product's current `countUnit` is not used, and no older count is used in its place. The product goes in a "recount: unit changed" list instead of being ordered.
- Staff may enter full order units plus loose count units (for example, 2 cases + 5 tubs) when a product has `packSize`. Stored as one quantity in count units.
- `showParToStaff` (store setting, default **false**): staff do not see par on the count screen unless the Owner turns it on.

### Records

- `CountEntry` is append-only. No update or delete code paths exist. A correction is a new row with `supersedesId`. A correction **inherits the original's `countedAt`** (it fixes what was observed then); `receivedAt` records when it was made.
- Each entry has `clientId` (UUID made on the phone, unique), `countedAt` (phone time when counted), `receivedAt` (server time when synced) and the geofence snapshot.
- Every admin change writes an `AuditLog` row with before/after JSON, user and time.
- CSV exports filter by store time zone and include user, role, location reading and fence result.

### Count sessions (decided in the Sprint 5 audit)

- **Countable:** active product, active location, `countUnit` set. A reviewed or unreviewed product with a count unit is countable whatever its `orderType`. Others are hidden; Managers see "N items can't be counted yet" with a link to Review mode.
- **Location entry:** the in-app location list only. "Start counting" is a count-session start: `recordCountStartCheck`, which returns a `geoCheckId`. Blocked STAFF see the same panels as at login. A new check is needed after switching location, and after 30 minutes, **re-asked only when online**.
- **Server window:** an entry's `countedAt` must be from 5 minutes before its check to 2 hours after, and no more than 5 minutes ahead of the server. All these numbers are the exported `COUNT_TIMING` constant in `src/lib/count/rules.ts`.
- **Which checks are accepted:** the user's own, with result `OK` (STAFF) or `EXEMPT` (MANAGER/OWNER), made in the current session or in an earlier session of the same user **on the same Device**. The entry is stored with the check's session.
- **Submitting:** `POST /api/counts/start` and `POST /api/counts/sync` are route handlers (JSON content type and a matching `Origin`). The phone makes `clientId` and `countedAt`. The duplicate check runs before validation; entries are accepted or rejected one by one; 100 per request.
- **Entry:** an untouched item submits nothing ("not counted"); an explicit 0 means "we're out"; "Can't count" sets `notCounted` with no quantity. With `packSize` above 1 the person enters full order units plus loose count units. Par is not sent to STAFF unless `showParToStaff` is on.
- **Unsent input** is kept in `localStorage`, keyed by user and versioned (Sprint 6 replaces it with IndexedDB). Sign out offers Review or Discard (with a confirm).
- **Corrections:** STAFF see and correct their own entries from today and the two store days before; a correction needs a passing location check.

### Offline counts

- The app is a PWA. A service worker caches the app shell, the count screen and the current product list, so the count screen opens and works with no signal, including after a reload inside the walk-in freezer.
- Every count is written to the phone **first** (IndexedDB via `idb-keyval`; localStorage is the fallback if IndexedDB is unavailable), then sent to the server. The local copy is deleted only after the server confirms it.
- Sync runs when the app loads, when the browser reports `online`, when the app comes back to the foreground, and every 30 seconds while anything is pending. iOS does not support Background Sync, so counts left on a closed app sync the next time it is opened.
- The server accepts each `clientId` once (idempotent), so retries never duplicate.
- A badge always shows the number of unsent counts ("3 waiting to send"), and turns into a confirmation when sent.
- **Expired session grace:** handled as described under "Sessions and devices" (session token is the proof, 48-hour window, user must still be active). After 48 hours, the app shows the stuck counts and asks a Manager to log in on that phone to release them.
- Logout and device reset clear the service worker's cached product data and the local queue (after sync).
- Cached app shells must not carry another user's locale; locale is applied client-side from the logged-in user (Sprint 6 audit confirms the approach).
- The geofence check happens at login and at the start of the count session (at the door, online). Entries made offline inside the freezer carry that check.

### Email

Google Apps Script in a Google Sheet owned by the business account. An hourly time-driven trigger calls `GET /api/report/due` with `REPORT_ENDPOINT_SECRET`. The app decides whether a report is due (store time zone, `ReportSettings`), builds it, stores it as a `SentReport` and returns the email content. The script sends it with MailApp and posts back the result. Owners and Managers have a "Send now" and a "Preview" button. After transferring the Sheet to the business account, the new owner runs `setup()` once to recreate the trigger under their account.

### Rejected (do not propose again)

- Building inside Yummy Finances or sharing its database.
- MongoDB.
- Station tokens as an auth mechanism (replaced by the geofence).
- Multiple concurrent devices for STAFF.
- Resend, Upstash, NextAuth.
- Overwriting or deleting count entries.

---

### As built in Sprint 2 (these refine the decisions above)

- **Device cookie:** `device` (httpOnly, secure in production, `sameSite=lax`, 1 year) holds a random 256-bit ID; only its SHA-256 is stored. It is issued on the first visit to `/login` in any mode. STAFF still must be in the installed app to log in, unless the dev-only `ALLOW_BROWSER_STAFF_LOGIN=true` is set. That flag cannot be enabled in production: it throws at import, `browserStaffLoginAllowed()` is false in any production build, and `scripts/vercel-build.sh` fails a Production build if the variable exists.
- **Installed mode** is reported by the browser (`navigator.standalone` / `display-mode: standalone`); the server cannot verify it. It is a UX guard, not a security control.
- **Binding** locks the user row (`SELECT ... FOR UPDATE`) so two simultaneous first logins cannot both bind. A revoked device row for the same phone is reused (un-revoked) when it binds again.
- **Session expiry:** STAFF next 04:00 store time strictly after login; MANAGER/OWNER absolute 12h plus idle 30 min from `lastSeenAt` (touch throttled to once a minute). A new login revokes older live sessions on that device. Session cookie max age is `expiresAt` plus 48h.
- **Auth reason codes** (`AuthAttempt.reason`): SUCCESS, WRONG_PIN, LOCKED_NOW, LOCKED, UNKNOWN_USER, INACTIVE_USER, BAD_FORMAT, NOT_INSTALLED, DEVICE_LIMIT.
- **Guard:** `requireUser(minRole)` for pages (redirects to `/login`, or 404 for a too-low role); `withAuth(minRole, handler)` for route handlers (JSON 401/403). Role and active flag are re-read from the database on every request in one cached query.
- **Server functions with no UI yet (Sprint 4 adds the screens):** `unlockUser` and `resetUserDevices` (both check `canManage`, write an audit row, and reset also revokes sessions).
- **Routes:** `/login`, `/install` (public, en/es, iPhone and Android steps), `/status` (public environment + database check; moved from `/`), `/api/me`, `/manifest.webmanifest`, `/pwa-icon/{192,512,maskable}`, `/icon`, `/apple-icon`. `/` is now the signed-in home inside the `(app)` shell.
- **Shell:** `(app)` layout calls `requireUser()` once, shows name and role, language switch, sign out, and a bottom nav from `visibleNav(role)`. Sign out revokes the session and clears the `session` cookie but keeps `device`. It first asks `getPendingCount()` (stub returning 0 until Sprint 6) and blocks with a message if counts are waiting.
- **Icons are placeholders** (white "Y" on orange, `next/og`). Replace `src/components/AppIcon.tsx` with Gabe's logo later. No service worker yet.

### As built in Sprint 3 (these refine the decisions above)

- **Decision lives on the server.** The phone sends `{ kind: "fix", lat, lng, accuracy, timestamp }` or `{ kind: "error", error: DENIED | UNAVAILABLE | TIMEOUT }`. `src/lib/geo/fence.ts` (`evaluateFence`, pure) decides; any client "inside" flag is ignored. The client never receives the store's location, the radius or the distance.
- **Reasons.** STAFF in order: store has no coordinates (UNAVAILABLE / NOT_CONFIGURED); no or malformed input (UNAVAILABLE / BAD_INPUT); browser said denied (DENIED); unavailable or timeout (UNAVAILABLE, detail TIMEOUT for a timeout); fix older than 2 min or more than 1 min in the future (UNAVAILABLE / STALE); `distance - accuracy <= radius` (OK); accuracy over 100 m and it would otherwise pass (UNAVAILABLE / POOR_ACCURACY); otherwise OUTSIDE. MANAGER and OWNER are always EXEMPT and allowed, and their location is kept when valid.
- **Login order:** PIN, installed check, **fence**, device bind, session. A fence block is not a counted attempt and binds no device. A wrong PIN outside the fence still counts as a wrong PIN.
- **Where checks are stored.** Blocked logins: `AuthAttempt` only, with the reading and the server's verdict, and a specific reason: `GEO_OUTSIDE`, `GEO_DENIED`, `GEO_UNAVAILABLE`, `GEO_POOR_ACCURACY`, `GEO_NOT_CONFIGURED`, `GEO_STALE`, `GEO_TIMEOUT`, `GEO_BAD_INPUT`. Successful logins: `AuthAttempt` plus a `GeoCheck` tied to the new session (created in the session transaction). Count-session start: one `GeoCheck` per call, allowed or not. The name-grid location check writes nothing.
- **Name grid.** The page HTML holds only Manager and Owner names. Staff names are returned by the `checkLocation` action only when the server judges the reading OK. The seam for this is `listLoginUsers({ includeStaff })` plus `locateForLoginGrid`.
- **Count start (Sprint 5 calls it).** `recordCountStartCheck(client, user, sessionId, rawInput)` in `src/lib/auth/geo.ts` returns `{ allowed, reason, detail, geoCheckId }`; Sprint 5 attaches `geoCheckId` to each entry and decides what "start" means (each tap of Start counting, or a time window). Nothing is re-checked mid-session. The Sprint 6 sync route should check that an entry's `geoCheckId` belongs to the same user and session.
- **Store location.** `updateStoreGeo(client, actor, { lat, lng, radiusMeters })` is OWNER-only, validates (radius 25-1000 m), and writes a `store.geo.update` audit row with before and after. `npm run dev:store-geo` calls it on dev. There is no dev flag that bypasses the fence: move the dev store to where you are testing.
- **Capture.** `src/lib/geo/client.ts`: `enableHighAccuracy`, 12 s timeout, `maximumAge: 0`, one coarser retry after a timeout. STAFF names tapped on the grid trigger a fresh reading so it is ready when the PIN is typed.

### As built in Sprint 4 (these refine the decisions above)

- **One wrapper for every admin write.** `adminAction(minRole, handler)` (`src/lib/admin/action.ts`, testable core in `core.ts`) re-reads the user from the database on each call, refuses a role below `minRole`, and returns a typed result: `UNAUTHORIZED`, `FORBIDDEN`, `INVALID` (with issues), `CONFLICT`, `NOT_FOUND` or `ERROR`. Nothing is thrown at the browser. Every write adds an `AuditLog` row with before and after, and no PIN or hash is ever put in one.
- **Edit conflicts.** Forms send the `updatedAt` they loaded; an update that matches no row is a `CONFLICT` ("someone else changed this"). Location, supplier, store and report-settings rows got `updatedAt` in the `admin_updated_at` migration. Reordering swaps two neighbours in one statement under a lock and does not change `updatedAt`, so it never causes a false conflict; positions stay dense.
- **Par.** `par` is stored in COUNT units = target (in buy units) x `packSize` (null or 0 counts as 1). A target and pack size the reviewer did not touch keep the stored `par` exactly, so opening and saving never drifts it. An imported unreviewed product shows its imported par as the target.
- **Review mode.** `/admin/review` resumes at the first flagged product in shop order. The shared `ProductForm` is lenient on Save (stays in the queue) and strict on "Looks good" (AUTO needs count unit, pack size, par > 0 and a primary supplier; AS_NEEDED needs count unit and a primary supplier; TRACK_ONLY needs a count unit), which clears `needsReview` and `reviewReasons`. A product that is not in the review queue is always saved strictly. An activity heartbeat pings `/api/me` while someone is typing so a long review is not idled out after 30 minutes.
- **People.** OWNER manages anyone and alone changes roles; MANAGER manages STAFF only (`canManage`). Nobody changes their own role or deactivates themselves, and the last active OWNER stays. A role change across the 4/6-digit line needs a new PIN; any role change signs the person out and releases their phones; deactivating signs them out at once. Setting someone's PIN signs them out and resets their lockout; Change my PIN checks the current PIN first, a wrong one counts toward the same 5-strike lockout, and other sessions are signed out.
- **Store settings (Owner, `/settings`).** Show-target switch, time zone (display only; it sets the 04:00 staff expiry), `/settings/location` (the geofence screen: "Use my current location" with the reading's accuracy, refused above `MAX_ACCURACY_METERS` both on the screen and on the server, readings older than 10 minutes refused, typed coordinates allowed, radius 25-1000 m; the audit row keeps the accuracy), `/settings/reports` (day, time, up to 10 recipients; cannot be on with nobody to send to; stored only, Sprint 7 sends), `/settings/qr`.
- **QR sheet.** ONE code to `/install` (`qrcode-generator` 2.0.4, drawn on the server as SVG), printed in English and Spanish whatever language the Owner uses. Only a Production deploy shows the Print button; anywhere else the sheet carries a "not the live app" warning that prints too.
- **Prod seed guard.** The seed connects only through `DIRECT_URL` and the guard judges that same URL (`scripts/seed/guard.ts`). Refused: `--force` against prod, `--prod-confirm` with a non-prod `DIRECT_URL`, a prod `DATABASE_URL` with a non-prod `DIRECT_URL`, a prod run into a database that already has products, locations or suppliers, and a prod owner PIN equal to the one in `.env`. A dev `DATABASE_URL` with a prod `DIRECT_URL` is the normal prod-seed setup. `npm run smoke:prod` (read-only) checks the live site and the prod counts afterwards.
- **Sprint 7 rule (decided in Sprint 4).** Products with `needsReview = true` NEVER appear in the order email, whatever their `orderType`; they only appear in a "still in review" count.

### As built in Sprint 5 (these refine the decisions above)

- **One page.** `/count` sends every countable product once; the location list, count list, review and success views are chosen by the URL hash, so moving between them needs no page load. `/count/recent` is a separate page. The bottom nav is hidden inside a location.
- **Rules in one place.** `src/lib/count/rules.ts` (countable filter, `COUNT_TIMING`, full + loose math, stepper, check acceptance, 3-day cutoff), `submit.ts` (drafts to entries and applying answers), `contract.ts` (request, response and reject codes), `server.ts` (start and sync).
- **The contract.** A request with another `userId` is 409 `WRONG_USER`; more than 100 entries or 100 KB is 413; an entry with no `clientId`, or a non-JSON post, is 400; a wrong `Origin` is 403. A blocked start returns no `geoCheckId` but is still logged. A `clientId` repeated with other content is `CLIENT_ID_CONFLICT`, and the phone retries once with a new one. A new value gets a new `clientId`.
- **Drafts.** `localStorage` key `count-drafts:v1:<userId>`, written as the person types. Each entry keeps the check that was valid when typed and the unit the person saw. An entry leaves the phone only on `accepted` or `duplicate`. Numbers typed for items no longer on the list are offered for removal.
- **Refused entries** stay on the review screen with a plain reason. For a refused location check or a fast phone clock, "Still correct" confirms the same number under a new check.
- **Unit snapshot.** The server writes `countUnit` and `packSize` from the product row on every accepted entry; a correction takes the product's values at correction time, and a duplicate resend changes nothing. Past counts are shown in their own unit (the product's only when the entry has none). Correcting a value whose unit has since changed starts with empty boxes.
- **Sign out.** `getPendingCount(userId)` counts that user's drafts.
- **Corrections** are sent at once and need a connection; one being typed is held in memory only. Products that can no longer be counted are read only. The server stores the original's `countedAt`.
- **Checks.** `npm run check:count`: pure rules and database cases that are rolled back, so no count rows are left on dev. `npm run dev:countable` gives dev products made-up units for rehearsal.
- **Also changed:** the app header wraps on narrow phones, and the location help panel is shared by sign-in and counting (`src/components/GeoHelp.tsx`).

**For the Sprint 6 audit:**
- Switching to another location needs a new check, which cannot be made offline. Someone who picks the walk-in after losing signal would be blocked.
- `POST /api/counts/sync` still needs the expired-session grace rule (section 4); the request and response shapes stay.
- Corrections are online only, and sign-out does not know about one being typed.

## 5. Data model (target end state)

All business tables carry `storeId`.

- **Store**: id, name, timezone (default `America/Denver`), geoLat, geoLng, geoRadiusMeters (default 150), showParToStaff (default false), createdAt, updatedAt.
- **enum Role**: STAFF, MANAGER, OWNER.
- **User**: id, storeId, name, role, pinHash, pinAttempts, pinLockedUntil, pinLastFailedAt (nullable; a wrong PIN counts as attempt 1 when the last failure is null or over 24h old), locale (default `en`), active, deactivatedAt, createdAt, updatedAt.
- **Device**: id, userId, deviceIdHash, label (user agent hint), boundAt, lastSeenAt, revokedAt.
- **Session**: id, userId, deviceId, tokenHash (sha256, unique), createdAt, lastSeenAt, expiresAt (the **absolute** expiry: 4:00 AM store time for STAFF, createdAt + 12h for MANAGER/OWNER; the 30-minute idle rule is computed from lastSeenAt), revokedAt.
- **AuthAttempt**: id, storeId, userId?, deviceIdHash?, success, reason, geoLat?, geoLng?, geoAccuracy?, insideFence?, createdAt.
- **GeoCheck**: id, userId, sessionId, lat?, lng?, accuracy?, insideFence, reason (OK / OUTSIDE / DENIED / UNAVAILABLE / EXEMPT), detail? (POOR_ACCURACY, NOT_CONFIGURED, STALE, TIMEOUT, BAD_INPUT, or null), createdAt.
- **Location**: id, storeId, name, nameEs?, slug (unique per store), sortOrder, active (default true), updatedAt.
- **Supplier**: id, storeId, name, kind (IN_STORE / ONLINE / DELIVERY), notes, active, updatedAt.
- **enum Cadence**: WEEKLY, BIWEEKLY, MONTHLY. **enum OrderType**: AUTO, AS_NEEDED, TRACK_ONLY.
- **Product**: id, storeId, name, nameEs?, locationId, sortOrder, orderUnit?, countUnit?, packSize? (Decimal 10,3), par? (Decimal 10,3), cadence, orderType, lastOrderedAt?, cloverItemId?, notes?, needsReview, reviewReasons[], active, createdAt, updatedAt.
- **ProductSupplier**: productId, supplierId, isPrimary (composite key).
- **CountEntry** (append-only): id, clientId (unique), storeId, productId, userId, sessionId, geoCheckId?, quantity? (Decimal 10,3, count units; null when notCounted), notCounted, countUnit?, packSize? (Decimal 10,3) (both a snapshot of the product's unit and pack size when the server accepted the entry, never sent by the client; null only on dev rows saved before the Sprint 5 snapshot migration), supersedesId? (unique, so corrections form one linear chain), countedAt, receivedAt. A database trigger rejects UPDATE, DELETE and TRUNCATE.
- **AuditLog** (append-only): id, storeId, userId?, action, entityType, entityId, before?, after?, createdAt. A database trigger rejects UPDATE, DELETE and TRUNCATE.
- **ReportSettings**: storeId (unique), sendDay (0 = Sunday), sendHour, sendMinute, recipients[], active, updatedAt.
- **SentReport**: id, storeId, periodStart, periodEnd, payload (JSON), status (BUILT / SENT / FAILED), triggeredBy (SCHEDULE / MANUAL), triggeredByUserId?, builtAt, sentAt?.

`updatedAt` on `Store`, `Location`, `Supplier` and `ReportSettings` (Sprint 4 migration) exists for edit-conflict checks: an admin save sends the `updatedAt` it loaded and is refused if the row changed since.

Conventions (as built in Sprint 1): string cuid ids; every foreign key is `onDelete: Restrict` except `ProductSupplier` (Cascade); nothing is hard-deleted in the app. App-level rules the database does not enforce: exactly one primary supplier per product; `notCounted` implies `quantity` is null; `needsReview` is enforced by the report engine, not by a stored `orderType` (see section 4: needsReview products never appear in the order email). The init migration also adds triggers that make `CountEntry` and `AuditLog` append-only.

---

## 6. Seed / CSV import rules

Source: `data/seed/inventory.csv` (Gabe's export; first row is a title, second is the header: name, place, should-have, store-has).

- A row with only a name, or a name ending in ":", is a location header. Clean the name. Products before the first header go in "Freezer". Skip blank rows. File order becomes `sortOrder` for locations and products.
- Supplier normalization is a constant in the seed (Stephen edits it): SAMS / Sams / SAMS\* → Sam's Club; WALMART / Walmart / WAL → Walmart; REST DEP / RD → Restaurant Depot; ECONOMY → Economy; SEGOVIA → Segovia; EL LOCO → El Loco; ELOSAN → Elosan; JUAREZ → Juarez; GOLOSO → Goloso; Cortez → Cortez; Farmers → Farmers; Ramirez Farm → Ramirez Farm; EL SUPER → El Super; ONLINE / Online / ONLINE-WEB → Online. Split "place" on "/"; first is primary. An unknown token creates the supplier and flags the product.
- "<number> <unit>" → par + orderUnit. "/mth" or "/month" → MONTHLY; "/biweekly" → BIWEEKLY. Anything else is kept in notes and flagged. Blank → flagged "no par".
- `countUnit` and `packSize` are never guessed. Every product is flagged "units unconfirmed" until reviewed with Gabe.
- Names containing "only for production" or "only when needed" → AS_NEEDED. No par → TRACK_ONLY. Flagged products are TRACK_ONLY until cleared.
- The "Chicken Ramen Noodles" row has a tab inside the place field: split, parse, flag.
- Trailing "\*" on a supplier is stripped and noted.
- Creates the store, one OWNER "Gabe" (PIN from `SEED_OWNER_PIN`), default ReportSettings (Sunday 20:00, inactive, no recipients).
- Refuses to run if products exist unless `--force`. **Against prod, `--force` is impossible**: the seed refuses `--force` together with `--prod-confirm`, and refuses any prod run if the target already has products, locations or suppliers. Prod is seeded once, at the end of Sprint 4 (see `docs/PROD_SEED.md`), and the review happens in prod. Prints a review report: product count per location, supplier list, and every flagged product with reasons.

### As built in Sprint 1 (these refine the rules above)

- **Location headers.** A name ending in ":" is a header. Other name-only rows are headers only if listed in `HEADER_NAMES` (`scripts/seed/config.ts`); every other name-only row is a product and is listed in the report ("Name-only rows treated as products"). Header text is cleaned (colon dropped, ALL CAPS title-cased). `LOCATION_ALIASES` merges `FREEZER "WIC" :` into the default "Freezer", so Base Prima is sortOrder 1 and the WIC rows follow.
- **Quantity parsing.** Accepted: a bare number (`6`), glued units (`6LBS`, `1lb`), `<number> <unit>` with the unit lowercased, a cadence suffix after "/" (`/mth`, `/month`, `/monthly`, `/biweekly`, spaces allowed), and fractions with numerator 1 and denominator 2, 3 or 4 (`1/2 case` = 0.5). Anything else (`2/4 production`, `2- 5lb bags`, `Set of 2`, `2/box`) leaves par empty and keeps the text in `notes`.
- **Import state.** Every product imports as `needsReview = true` and `orderType = TRACK_ONLY`. The name-based AS_NEEDED suggestion is kept only as the reason `SUGGEST_AS_NEEDED`. `nameEs` stays null. `Location` and `Supplier` rows are created from the file; supplier `kind` comes from `SUPPLIER_KINDS` in the config.
- **Reason codes** (`Product.reviewReasons`): `UNITS_UNCONFIRMED` (every product), `NO_PAR`, `PAR_UNPARSED`, `PAR_FRACTION`, `NO_SUPPLIER`, `UNKNOWN_SUPPLIER`, `SUPPLIER_ASTERISK`, `TAB_IN_PLACE`, `SUGGEST_AS_NEEDED`.
- **Running it.** `npm run db:seed:dry` parses and reports with no database. `npm run db:seed` imports into the database in `DIRECT_URL` (unpooled) in one transaction; it needs `SEED_OWNER_PIN` (6 digits, not all the same, not a straight sequence) only when the OWNER does not exist yet. `--force` deletes and re-imports locations, suppliers and products; it keeps the store, users and settings and fails (rolling back) if counts reference products. `--file <path>` overrides the CSV. The seed connects ONLY through `DIRECT_URL`, and the guard (`scripts/seed/guard.ts`) judges that same URL: a prod `DIRECT_URL` needs `--prod-confirm` plus the endpoint ID typed at a terminal; `--prod-confirm` with a non-prod `DIRECT_URL`, or a prod `DATABASE_URL` with a non-prod `DIRECT_URL`, is refused (a run can never claim prod while writing dev, or the reverse). A dev `DATABASE_URL` with a prod `DIRECT_URL` is the normal prod-seed setup. For prod the `SEED_OWNER_PIN` must not equal the one in `.env`/`.env.local` (it is typed for that one command). `check:admin` proves all of this, including spawned no-terminal runs.
- **Report.** Every run writes `data/seed/review-report.md` (gitignored) with a "Questions for Gabe" section.

---

## 7. Sprints

Each sprint lists its goal, tasks and done-when. Tasks run in order.

### Sprint 0 — Foundation

Goal: an empty app deployed to both environments with the correct database flow. 0. `git init` inside the project folder (Stephen creates the private GitHub repo and pushes).

1. Manual scaffold (not create-next-app): Next.js app, CSS modules baseline, `src/lib/db.ts` (Prisma client with the Neon adapter, pooled `DATABASE_URL`), `src/lib/time.ts` (small set of store-time-zone helpers). No empty placeholder folders.
2. next-intl setup (no locale URL prefix; cookie `locale`, non-httpOnly, 1 year, fallback `en`; user locale added in Sprint 2), `messages/en.json` + `es.json`, `scripts/check-i18n.ts` (via `tsx`), `npm run check:i18n`.
3. Prisma 7 setup: `prisma.config.ts` (CLI uses `DIRECT_URL`), schema with generator + datasource only (a throwaway placeholder model is allowed if generate requires one; **no migration is created in Sprint 0**; Sprint 1 removes it), `.env.example`, `scripts/vercel-build.sh` (generate; `migrate deploy` only when `VERCEL_ENV=production`; build), `scripts/check-env.ts` prod guard. No `db push` or `migrate reset` scripts.
4. Stephen creates the Neon project (main = prod, `dev` branch) and the Vercel project, and sets the env vars (Production and Preview scopes only; Development scope left empty; marked Sensitive). Claude Code writes `docs/ENVIRONMENTS.md` with the exact steps and which variable goes where.
5. Placeholder home page: translated app name, environment label from `VERCEL_ENV`, a `SELECT 1` showing only "database: ok/error", `robots: noindex`. Deployed to Preview (dev DB) and Production (prod DB).

Done when: both deploys load and show "database: ok", `check:i18n` passes, `check-env` passes locally, the local `.env` has no prod URL.

### Sprint 1 — Schema and seed

1. Full schema from section 5 as the first migration (authored against dev).
2. CSV import per section 6.
3. Seed review report.

Done when: the dev DB is seeded, the review report is produced, and the migration is ready to `migrate deploy` (prod is seeded once, at the end of Sprint 4).

### Sprint 2 — Auth core

1. `src/lib/auth/`: `pin.ts` (hash, rules, atomic lockout), `device.ts` (device ID, binding, reset), `session.ts` (create, verify, sliding/absolute expiry rules per role, revoke), `guard.ts` (`requireUser(minRole)` for pages, actions and routes), `roles.ts`, `audit.ts`.
2. Login flow: name grid then PIN keypad (en/es), device binding, error states (wrong PIN, locked, other device). Minimal PWA manifest so the app can be installed; STAFF in a browser tab get "Add to Home Screen" instructions instead of the PIN pad (full offline service worker is still Sprint 6).
3. Logout (blocked while offline counts are pending; stub until Sprint 6).
4. App layout that calls the guard once; role-aware navigation.

Done when: STAFF can't log in on a second device; lockout works and can't be exceeded with parallel requests; every protected route rejects with no session.

### Sprint 3 — Geofence

1. Store geofence settings. **Server function (`updateStoreGeo`) and the dev script land in Sprint 3; the Owner screen ("use my current location" button, radius, plain-coordinates preview, no paid map API) moves to Sprint 4.**
2. Location capture at login and count-session start; `GeoCheck` rows; staff blocked outside the fence or when permission is denied, with clear en/es instructions for iPhone and Android.
3. Login screen asks for location before showing names; off-site shows only Managers and Owner.

Done when: a staff login from outside the radius is refused, a Manager login from anywhere works, and every check is logged.

### Sprint 4 — Admin and Review mode

Order of work: (1) foundation (`updatedAt` migration, `adminAction`, shared rules, hub, `check:admin`); (2) **Review mode** and the shared `ProductForm`; (3) products list, editor, reorder and move; (4) locations and suppliers; (5) users and "Change my PIN"; (6) store settings, the geofence screen and the QR sheet; (7) prod-seed guards and docs; (8) the prod seed procedure and `smoke:prod`.

1. **Review mode** (Manager and up, `/admin/review`): the 208 imported products reviewed on one phone, inside the app. One product per screen, in shop order (location `sortOrder`, then product `sortOrder`), Back / Next, resuming at the first unreviewed product. Shows the product's `reviewReasons` as plain-language en/es sentences plus the original spreadsheet text kept in `notes`. Editable: name, Spanish name, location, orderUnit, countUnit, packSize, target in buy units (stored as par = target x packSize), cadence, order type, primary and alternate suppliers, notes, active. "Looks good" validates, clears `needsReview` and `reviewReasons`, writes an `AuditLog` row with before and after, and goes to the next product. Validation: AUTO needs countUnit, packSize, target > 0 and a primary supplier; AS_NEEDED needs countUnit and a primary supplier; TRACK_ONLY needs only countUnit; what is missing is shown in plain words. "Save" (and Back/Next on a changed form) is lenient and keeps the product in the queue. A progress line reads "143 left · Kitchen Area". Built for a phone held by two people: big targets, nothing behind hover, no tables. A review-screen heartbeat keeps the 30-minute idle timeout from ending a long discussion (only while there was recent input).
2. **Users:** create, edit, role (Owner only), language, PIN set/reset, unlock, reset device, deactivate (Manager limited to STAFF via `canManage`; the last active Owner and yourself are protected). **Change my PIN** (current PIN + new PIN twice) for everyone, so Gabe replaces the seeded PIN.
3. **Locations, suppliers (with kind), products** (list, editor, add, deactivate, reorder within a location with up/down buttons kept dense, move between locations). Edit conflicts are caught with `updatedAt`.
4. **Store settings (Owner, `/settings`):** `showParToStaff`, time zone (display only), report schedule and recipients (stored for Sprint 7), and the **geofence screen** ("Use my current location" shows the reading's accuracy and refuses to save above `MAX_ACCURACY_METERS`; radius; plain coordinates; calls `updateStoreGeo`).
5. **QR sheet (Owner, `/settings/qr`):** one QR code to `/install`, headed "Yummy Inventory — staff setup" (en/es), printable.
6. **Prod is seeded at the end of Sprint 4** (moved from Sprint 10) so the review is done in prod and not lost. Stephen runs it, never Claude: `docs/PROD_SEED.md` is the procedure, followed by `npm run smoke:prod` (read-only: `/status` says production and database ok, the sign-in page lists the owner, the prod database has the 208 / 9 / 14 counts and an active owner) and then the owner sign-in by hand, which is not automated because it needs the PIN. `--force` is impossible against prod (section 6). Post-seed: log in as the seeded owner, create the second OWNER account, and Gabe changes his PIN; each person reviews under their own account so the audit log is accurate.
7. All admin writes go through `AuditLog`.

Done when: prod is seeded and smoke-checked, and Gabe could clear the review queue on his phone. (Reviewing on dev is rehearsal only; dev data does not carry to prod.)

### Sprint 5 — Count screen (online)

1. Location picker (in-app list; there is no QR deep link).
2. Product list in shelf order, big tap targets, stepper and keyboard entry, "order units + loose" entry where `packSize` exists, "skip / not counted".
3. Par shown only per `showParToStaff` and role.
4. Submit writes `CountEntry` rows with `clientId`; staff "my recent counts" with correction (new superseding entry).

Done when: a full walk-through of the shop can be counted on a phone in one pass.

### Sprint 6 — Offline

1. PWA manifest and service worker: app shell, count screen and product list cached; versioned cache with update prompt.
2. Local-first write queue (IndexedDB, localStorage fallback), sync loop (load / online / foreground / 30s), idempotent `POST /api/counts/sync`.
3. Pending badge, sent confirmation, logout block, expired-session grace (48h) per section 4.
4. Manual test script in `docs/OFFLINE_TEST.md` (airplane mode in the walk-in, reload while offline, close app with pending counts, session expiring with pending counts).

Done when: every scenario in the test script passes on an iPhone and an Android phone.

### Sprint 7 — Report engine

1. Order calculation per section 4 (cadence, order type, packSize rounding, primary supplier grouping, "Check these", "Not counted", who counted). **Products with `needsReview = true` never appear in the order email**, whatever their `orderType`; they only add to a "still in review" count.
2. `GET /api/report/due` (secret-protected, store-time-zone aware, builds once per period), `POST /api/report/result`.
3. In-app Preview and Send now (Manager+); `lastOrderedAt` updated when a report is marked sent.
4. HTML email template (en; plain-text fallback).

Done when: the preview for the seeded data matches a hand calculation for 10 sample products.

### Sprint 8 — Apps Script mailer

1. `apps-script/` folder in the repo: `Code.gs` (hourly trigger, fetch, MailApp send, result post-back, log tab in the Sheet), `setup()` that installs the trigger.
2. `docs/APPS_SCRIPT_SETUP.md`: creating the Sheet, script properties (endpoint URL, secret), running `setup()`, transferring ownership to the business account and re-running `setup()` as the new owner.

Done when: a scheduled send arrives from the test account at the configured time.

### Sprint 9 — Logs and exports

1. Count log screen: filters by date range (store time zone), user, location, product, fence result; paginated.
2. Audit log screen.
3. CSV export for both (Manager+).

Done when: Gabe can answer "who counted strawberries last Sunday and were they at the shop" in under a minute.

### Sprint 10 — Launch

1. Production deploy (`migrate deploy`). Prod was already seeded at the end of Sprint 4.
2. With Gabe: confirm the review queue is clear (it is done in prod in Sprint 4), add staff, set the geofence at the shop, print the QR sheet.
3. Field test: one full count with real staff, including the walk-in with no signal.
4. Enable the report schedule; transfer the Apps Script Sheet; `docs/HANDOFF.md` for Gabe (plain language).

---

## 8. Open questions

- **Q1 — Outside the fence or location denied (STAFF):** settled in Sprint 3: **blocked** from logging in and from starting a count; counts are never accepted off-site and flagged.
- **Q2 — showParToStaff:** waiting on Gabe; defaults to off and is a setting, so it doesn't block any sprint.
- **Q3 — Report recipients and send time:** Gabe to confirm before Sprint 10.
- **Q4 — Units on count entries:** settled and built in Sprint 5: each `CountEntry` stores its `countUnit` and `packSize` (section 5), and Sprint 7 does not order from a count in an old unit (section 4).

---

## 9. Sprint status

| Sprint             | Status      | Notes |
| ------------------ | ----------- | ----- |
| 0 Foundation       | Done        | Preview and Production both show "database: ok"; Production build logged "No pending migrations". |
| 1 Schema and seed  | Done        | Init migration (with append-only triggers) applied to dev; dev seeded with 208 products, 9 locations, 14 suppliers, owner Gabe; prod is seeded at the end of Sprint 4 (`docs/PROD_SEED.md`). Dev owner PIN is a throwaway (re-seed after `migrate reset` with your own `SEED_OWNER_PIN`). Open items for Gabe are in `data/seed/review-report.md`. |
| 2 Auth core        | Done        | Phone test passed on Preview (iPhone). Android not yet tested; the service-worker question for Android is still open (ask Stephen before adding one). |
| 3 Geofence         | Done        | Phone test passed on Preview at the shop. The Owner geofence screen moved to Sprint 4. |
| 4 Admin            | Done        | All 8 tasks built and checked (`check:admin` 74, `check:auth` 42). Prod seeded and `smoke:prod` passed. Rehearsal note: entering numbers on the phone works correctly; the UI could use improvement. |
| 5 Count screen     | Code complete, awaiting phone test | All tasks built and checked, including the unit snapshot migration `count_entry_units` (additive; applied to dev, reaches prod on merge) (`check:count` 48, `check:admin` 74, `check:auth` 42). Remaining, by Stephen: push the branch, run the phone checklist section I on Preview, then merge. Done when a full walk-through of the shop can be counted on a phone in one pass. |
| 6 Offline          | Not started |       |
| 7 Report engine    | Not started |       |
| 8 Apps Script      | Not started |       |
| 9 Logs and exports | Not started |       |
| 10 Launch          | Not started |       |

---

## 10. Later (separate projects)

- Time clock for Gabe, reusing User, Device, Session and the geofence.
- Clover sales to estimate usage between counts (`cloverItemId`).
- Optional link to Yummy Finances for cost per item. Read-only, one direction.
