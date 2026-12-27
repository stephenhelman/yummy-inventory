# Environments setup (Sprint 0, task 4)

Steps you do by hand, in order. Nothing here is done by Claude Code.
Background and rules: `docs/SPRINT_PLAN.md` section 3.

## What goes where (summary)

| Variable | Local `.env` | Vercel Production | Vercel Preview | Vercel Development |
| --- | --- | --- | --- | --- |
| `DATABASE_URL` (pooled) | **dev** pooled | **prod** pooled | **dev** pooled | leave empty |
| `DIRECT_URL` (direct) | **dev** direct | **prod** direct | **dev** direct | leave empty |

- The prod strings exist **only** in Vercel's Production scope. They never go in a local file, chat, commit or screenshot.
- Both Vercel variables are marked **Sensitive**. Sensitive variables can only be set for Production and Preview, which matches the table.
- `SESSION_SECRET`, `REPORT_ENDPOINT_SECRET` and `SEED_OWNER_PIN` are not set in Sprint 0. They are added in the sprint that needs them.

## 1. Neon

1. Sign in at neon.com and create a project named `yummy-inventory`. Choose a US region. For Vercel's default function region, US East (N. Virginia) is the usual match. Postgres 17 or the current default is fine.
2. The default branch is `main`. It is **prod**. Leave it empty. The default database is `neondb` and the default role is `neondb_owner`.
3. Create a second branch:
   - Branches, then **Create branch**.
   - Name: `dev`. Parent: `main`. Parent data: current data (it is empty today).
4. Do **not** enable the Neon Vercel integration. It auto-creates branches and injects variables, which would bypass the scoping above.
5. Collect four connection strings. For each branch (select the branch, then **Connect**):
   - **Pooled**: turn "Connection pooling" **on**. The hostname contains `-pooler`.
   - **Direct**: turn "Connection pooling" **off**. The hostname has no `-pooler`.
   - Choose the `neondb` database and the `neondb_owner` role. Copy the full string, which ends in `?sslmode=require`.

   You end up with `prod pooled`, `prod direct`, `dev pooled` and `dev direct`. Keep them in a password manager, not a file in this repo.
6. Find the **prod endpoint ID**. It is the first part of the prod hostname, for example `ep-cool-name-a1b2c3d4`. In the pooled host it is the part before `-pooler`.
   - The dev branch has a different `ep-...` ID. Check that the two differ.
   - Tell Claude Code the prod ID. It goes into `scripts/prod-endpoint.txt` (replacing `REPLACE_WITH_PROD_ENDPOINT_ID`). It is not a secret, since it holds no password. That file arms the guard in `scripts/check-env.ts`.

## 2. Local `.env`

1. Copy `.env.example` to `.env`. It is gitignored.
2. Paste `dev pooled` into `DATABASE_URL` and `dev direct` into `DIRECT_URL`. **Dev strings only.**
3. Run `npm run check:env`. Once `prod-endpoint.txt` holds the real ID, it must print `check-env passed`. If it fails, you pasted a prod string, so fix `.env` before doing anything else.
4. `npm run dev` and `npm run db:migrate:dev` run this check first.

## 3. GitHub

1. Create the private repo `yummy-inventory` (no README, no .gitignore, no license).
2. In the project folder: add it as `origin` and push `main`. Claude Code does not push.

## 4. Vercel

1. **Add New, Project**, import the `yummy-inventory` GitHub repo.
2. Framework Preset: **Next.js**. Root Directory: leave as the repo root.
3. **Build and Output Settings**: turn on **Override** for Build Command and enter `npm run vercel-build`.
   This runs `scripts/vercel-build.sh`, which generates the Prisma client, runs `prisma migrate deploy` **only** when `VERCEL_ENV=production`, then runs `next build`. Leave Install Command, Output Directory and Development Command at their defaults.
4. Under **Settings, General**, set Node.js Version to **22.x**.
5. **Environment Variables**, add each one separately so the scoping is right:

   | Name | Value | Environments (tick only these) | Sensitive |
   | --- | --- | --- | --- |
   | `DATABASE_URL` | prod pooled | **Production** only | yes |
   | `DIRECT_URL` | prod direct | **Production** only | yes |
   | `DATABASE_URL` | dev pooled | **Preview** only | yes |
   | `DIRECT_URL` | dev direct | **Preview** only | yes |

   Vercel defaults a new variable to all three environments. Untick Development every time. Do not tick both Production and Preview on one row.
6. **Settings, Git**: Production Branch is `main`. Preview deployments stay on for all other branches.
7. **Settings, Deployment Protection**: Vercel may put Preview deployments behind Vercel login by default. That is fine. Open the Preview URL while signed in to Vercel, or choose a different protection level.

   Production stays public. The `/status` page shows only the app name, the environment label and "database: ok/error". It also carries `data-env` and `data-db` attributes on its `<main>` element, which `npm run smoke:prod` reads (see `docs/PROD_SEED.md`).

## 5. Deploy and verify (Sprint 0, task 5 checks)

Do this once `/status` exists and is pushed (since Sprint 2 the home page `/` is sign-in protected; the check page is `/status`).

1. Push a sprint branch (for example `sprint/0-foundation`). Vercel builds a **Preview**.
   - In the build log, the line `VERCEL_ENV='preview': skipping migrations` must appear.
   - `/status` shows environment `preview` and `database: ok`. It is reading the **dev** branch.
2. Merge to `main`. Vercel builds **Production**.
   - In the build log, `Production build: running prisma migrate deploy` must appear. It should report no pending migrations, because Sprint 0 has none.
   - `/status` shows environment `production` and `database: ok`. It is reading the **prod** branch.
3. If either shows `database: error`:
   - Check that the variables are in the right scope. This is the most common cause.
   - Check that the pooled URL contains `-pooler` and the direct one does not.
   - Redeploy after changing any variable. Vercel applies new values only to new builds.

## Preview and dev data safety (Sprint 2)

- **Previews are public.** To test the installed app on a real phone, Deployment Protection must be off for Previews. So anyone with a Preview URL can see the login name grid.
- **Dev holds no real secrets or real data.** Only the seeded catalog and throwaway test users.
- **The dev owner PIN must never be a value that has appeared in a log, report, chat or screenshot.** If it has, re-seed dev with `npm run db:reset:dev` and a new `SEED_OWNER_PIN` (see "Resetting dev and creating test users").
- **`ALLOW_BROWSER_STAFF_LOGIN`** is for local `.env` only (optionally Preview). Never add it to the Production scope: the Production build fails if it exists.

## Resetting dev and creating test users

**`npm run db:reset:dev` is the ONLY way to reset the dev database.** Do not run `prisma migrate reset` or `prisma db push` by hand.

1. Put your own owner PIN in `.env` as `SEED_OWNER_PIN` (6 digits, not all the same, not a straight sequence). It must never be a value that has appeared in a log, report, chat or screenshot.
2. Run `npm run db:reset:dev`. It does these steps in order and stops at the first failure:
   - the prod guard (`assertNotProd`), then refuses if `VERCEL_ENV=production`;
   - checks that `DATABASE_URL` and `DIRECT_URL` name the same endpoint;
   - validates `SEED_OWNER_PIN` **before** dropping anything;
   - prints `TARGET: dev database, endpoint ep-...`;
   - runs `prisma migrate reset --force`, then the seed.
3. `npm run db:reset:dev -- --dry-run` runs every check and prints the target but changes nothing. Use it if you are unsure which database `.env` points at.
4. `--prod-confirm` is not accepted by this script. It never runs against prod.

Test users for phone testing (dev only, same guards, never accepts `--prod-confirm`):

```
npm run dev:user -- --name "Test Staff" --role STAFF --pin 4821 [--locale es]
npm run dev:user -- --name "Test Manager" --role MANAGER --pin 482916
npm run dev:user -- --reset-device "Test Staff"
```

- The PIN is checked with the app's rules (STAFF 4 digits, MANAGER/OWNER 6, no all-same or straight sequences) and is never printed.
- A PIN typed on the command line lands in your shell history, so use a throwaway value, never a real one.
- `--reset-device` revokes that user's devices and sessions, acting as the owner, and writes an audit row. The same phone can bind again afterward.
- A name that already exists (any capitalization) is refused.

## Setting the dev store location (Sprint 3)

STAFF can only sign in inside the fence, and a store with no coordinates blocks every STAFF login. Until the Owner screen exists (Sprint 4), set it on dev with:

```
npm run dev:store-geo -- --lat 31.7619 --lng -106.485 [--radius 150]
npm run dev:store-geo        # show the current setting
```

- Same guards as `dev:user`: the prod guard, refuses `VERCEL_ENV=production`, never accepts `--prod-confirm`.
- It acts as the Owner, so each change is audited (`store.geo.update`).
- Radius is a whole number from 25 to 1000 meters.
- There is no setting that skips the fence. To test from your desk or home, set the store to your own coordinates, then set the shop's later.
- `npm run db:reset:dev` clears the location (the seed leaves it unset), so set it again afterwards.
- Real coordinates for the shop go in only through the Owner screen (Sprint 4) on prod. Prod is never touched by these scripts.

## Rehearsal units for the count screen (Sprint 5)

Imported products have no count unit until they are reviewed, so they do not show on the count screen. To rehearse counting on dev:

```
npm run dev:countable -- --dry-run
npm run dev:countable                              # every uncountable product
npm run dev:countable -- --location "Kitchen Area"
```

- **Rehearsal data only.** The units are made up: `countUnit` "pcs", and `packSize` 12 on every third product. Do not judge par or orders from them.
- Only products with no count unit are touched; reviewed units are never overwritten and `needsReview` is unchanged.
- Each change writes an `AuditLog` row as the Owner, and par is recomputed from the target, as in the app.
- Same guards as `dev:user`: the prod guard, refuses `VERCEL_ENV=production`, never accepts `--prod-confirm`.
- To undo it, `npm run db:reset:dev`.

## Rules to remember

- `prisma migrate dev` and `db push` only ever run against dev (locally). Resetting dev goes only through `npm run db:reset:dev`. If unsure which database a command targets, stop and check `.env`.
- Preview builds never migrate. Apply a branch's migration to dev with `migrate dev` locally **before** pushing the branch, so Preview matches its code.
- Production builds migrate before the new code goes live, so each migration must be backward compatible with the code currently in production. Add first, remove in a later release.
- `CountEntry` and `AuditLog` are append-only at the database level: triggers reject UPDATE, DELETE and TRUNCATE. To clear counts or audit rows on **dev**, run `npm run db:reset:dev` (it drops and recreates all tables, so it also removes the seed and users, and the script re-seeds). Deleting them row by row or with SQL will fail by design. Never do this on prod.
- Re-branching dev from prod is your call, not Claude Code's. After launch it copies real data (including PIN hashes) into dev. That is accepted.
- The prod seed (end of Sprint 4) is run by you, once, following `docs/PROD_SEED.md`: the prod `DIRECT_URL` and a brand-new owner PIN are typed for that one command (never saved to a file), and `--force` is impossible against prod. The seed uses only `DIRECT_URL`; your dev `DATABASE_URL` can stay in `.env`.
