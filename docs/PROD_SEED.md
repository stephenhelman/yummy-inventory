# Seeding prod (once, at the end of Sprint 4)

**Stephen runs this. Claude Code never does.** It fills the empty prod database with Gabe's catalog (208 products, 9 locations, 14 suppliers) and creates the first Owner account. Gabe and Stephen then do the review in prod, so none of it is lost.

There is deliberately **no re-seed**. After this runs, the seed refuses prod for good (see "What the seed refuses"). Mistakes are fixed in the app.

## Before you start

Tick all of these. If one is not true, stop.

- [ ] The Sprint 4 work is merged to `main` and the **Production deploy finished**. Its build log says migrations were applied (or "No pending migrations"). The seed cannot create tables; the deploy does.
- [ ] The prod site's `/status` page shows **database: ok**.
- [ ] The prod database is **empty** (no products). It is, unless this was run before.
- [ ] `scripts/prod-endpoint.txt` holds the prod Neon endpoint ID (it does, since Sprint 0).
- [ ] You are in the project folder, and your local `.env` still points at **dev**. Do not edit it for this.
- [ ] You have a **brand-new 6-digit PIN** for the Owner account: not all the same digit, not a straight run like 123456, and never one that has appeared in a chat, log, screenshot or file. It must not be the dev PIN in your `.env`. You will tell Gabe this PIN privately; he changes it on first login.
- [ ] You have the prod **direct** connection string from the Neon console (the one **without** `-pooler` in the host name).

## Run it

Paste these lines into your terminal, one at a time. `read -s` keeps the PIN and the connection string off the screen and out of your shell history, and nothing is written to a file.

```sh
read -rs "PRODURL?Prod DIRECT_URL (paste, then Enter): "; echo
read -rs "PRODPIN?New owner PIN, 6 digits: "; echo
DIRECT_URL="$PRODURL" SEED_OWNER_PIN="$PRODPIN" npm run db:seed -- --prod-confirm
unset PRODURL PRODPIN
```

What you will see:

1. `Seed target: ep-… (DIRECT_URL) [PROD]`. Check that endpoint ID is the prod one.
2. A prompt: `Type the endpoint ID to continue:`. Type the prod endpoint ID exactly.
3. The review report, then `Imported: 9 locations, 14 suppliers, 208 products, … Owner created`.

The import is **one transaction**: either everything is written or nothing is.

How it connects: the seed uses **only `DIRECT_URL`**, and the guard checks that same URL. Your dev `DATABASE_URL` from `.env` is not used and can stay as it is.

## What the seed refuses

| You try | What happens |
|---|---|
| `--force` against prod, with or without `--prod-confirm` | Refused. `--force` is impossible against prod. |
| A prod run when the database already has any products, locations or suppliers | Refused, with or without `--force`. |
| Prod `DIRECT_URL` without `--prod-confirm` | Refused. |
| `--prod-confirm` when `DIRECT_URL` is **not** the prod endpoint | Refused: a run may not claim prod while writing somewhere else. |
| A prod `DATABASE_URL` with a non-prod `DIRECT_URL` | Refused as a mix-up. |
| No terminal to type the endpoint ID into (a script, a pipe) | Refused. |
| `SEED_OWNER_PIN` with the same value as the one in `.env` or `.env.local` | Refused. The prod PIN must be brand new and not in a file. |
| A prod database with no tables | Refused: let the Production deploy finish first. |

`npm run check:admin` proves each of these, including spawned runs of the real command with no terminal.

## Right after it runs

1. **Smoke check** (read-only; nothing is written and nobody is logged in):

   ```sh
   read -rs "PRODURL?Prod DIRECT_URL (paste, then Enter): "; echo
   DIRECT_URL="$PRODURL" npm run smoke:prod -- --url https://<the live site>
   unset PRODURL
   ```

   It reads the live site as a stranger and counts rows in the prod database. It passes only if:
   - `/status` says the environment is **production** (so it cannot pass against a Preview site) and **database: ok**;
   - the sign-in page lists **Gabe**; `/install` is public; `/admin`, `/settings` and `/api/me` turn a stranger away;
   - the database has **208 products, 9 locations, 14 suppliers** (taken from the CSV with the seed's own parser), one store, an active Owner "Gabe" with a PIN, exactly one seed audit row, **no counts yet** and one report-settings row.

   It refuses to run if `DIRECT_URL` is not the prod endpoint, so it cannot pass against dev by mistake. Sign-in itself is not automated (it needs the PIN), so it is the next step, by hand.
2. **Log in** on the prod site as **Gabe** (the manual half of the smoke check: it should land on the home screen, and Admin, Review products should show "208 left") with the PIN you chose, from the installed app (Owners can also use a browser).
3. **Create your own Owner account.** Admin, People, add "Stephen", role Owner, with your own 6-digit PIN.
4. **Gabe changes his PIN** the first time he logs in (the header link "Change PIN"). The PIN you used for the seed then stops working.
5. **Each person reviews under their own account**, so the audit log shows who cleared what. Do not share one login.
6. **Set the shop location** (Settings, Store location) while standing in the shop, before staff are added.
7. **Print the staff QR sheet** (Settings, Staff setup sheet) **from the live site**. A sheet printed from a Preview address says "not the live app".

## If something looks wrong afterwards

- Wrong data in a product, supplier or location: fix it in the app. That is what the admin screens and the audit log are for.
- The whole catalog is wrong and **nobody has reviewed anything yet**: restoring the prod database to just before the seed from the Neon console is your call, in Neon, not through the seed. Do not do this once real review work exists.
- The seed stopped with an error: nothing was written (one transaction). Read the message, fix the cause, run it again. Nothing needs cleaning up first.
