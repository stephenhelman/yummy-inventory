// The checks behind `npm run smoke:prod` (docs/PROD_SEED.md). READ-ONLY: HTTP GETs and database counts.
// Nothing here writes, and nothing here logs in (a login needs a PIN, so that step is by hand).
import { readFileSync } from "node:fs";
import path from "node:path";
import type { PrismaClient } from "../../src/generated/prisma/client";
import { DEFAULT_SEED_FILE, OWNER_NAME } from "../seed/config";
import { parseSeedCsv } from "../seed/parse";

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

const pass = (name: string, detail = ""): CheckResult => ({ name, ok: true, detail });
const fail = (name: string, detail: string): CheckResult => ({ name, ok: false, detail });

/** What /status says, read from its data attributes (not from words that could be translated). */
export function parseStatusPage(html: string): { env: string | null; db: string | null } {
  const main = /<main\b[^>]*>/.exec(html)?.[0] ?? "";
  return {
    env: /\bdata-env="([^"]*)"/.exec(main)?.[1] ?? null,
    db: /\bdata-db="([^"]*)"/.exec(main)?.[1] ?? null,
  };
}

export interface ExpectedCatalog {
  products: number;
  locations: number;
  suppliers: number;
}

/** The counts the seed produces from the CSV, computed with the seed's own parser. */
export function expectedFromCsv(root: string = process.cwd()): ExpectedCatalog {
  const file = path.join(root, DEFAULT_SEED_FILE);
  const r = parseSeedCsv(readFileSync(file, "utf8"), DEFAULT_SEED_FILE);
  return { products: r.products.length, locations: r.locations.length, suppliers: r.suppliers.length };
}

async function get(url: string): Promise<{ status: number; location: string | null; body: string }> {
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { "User-Agent": "yummy-inventory-smoke" } });
  return { status: res.status, location: res.headers.get("location"), body: await res.text() };
}

/** The site, as a stranger sees it. `expectEnv` is what /status must say ("production" for the real thing). */
export async function httpChecks(baseUrl: string, expectEnv: string): Promise<CheckResult[]> {
  const base = baseUrl.replace(/\/+$/, "");
  const out: CheckResult[] = [];
  const run = async (name: string, fn: () => Promise<CheckResult>) => {
    try {
      out.push(await fn());
    } catch (e) {
      out.push(fail(name, `request failed: ${(e as Error).message}`));
    }
  };

  await run("/status says this is the right environment", async () => {
    const r = await get(`${base}/status`);
    if (r.status !== 200) return fail("/status", `HTTP ${r.status}`);
    const s = parseStatusPage(r.body);
    if (s.env !== expectEnv) return fail("/status", `environment is "${s.env}", expected "${expectEnv}". Wrong site?`);
    return pass("/status environment", s.env);
  });
  await run("/status says the database is reachable", async () => {
    const s = parseStatusPage((await get(`${base}/status`)).body);
    return s.db === "ok" ? pass("/status database", "ok") : fail("/status database", `database is "${s.db}"`);
  });
  await run("the sign-in page lists the owner", async () => {
    const r = await get(`${base}/login`);
    if (r.status !== 200) return fail("/login", `HTTP ${r.status}`);
    return r.body.includes(OWNER_NAME) ? pass("/login lists the owner", OWNER_NAME) : fail("/login", `the owner "${OWNER_NAME}" is not on the sign-in page (not seeded, or not active)`);
  });
  await run("the install page is public", async () => {
    const r = await get(`${base}/install`);
    return r.status === 200 ? pass("/install", "200") : fail("/install", `HTTP ${r.status}`);
  });
  await run("admin and settings send a stranger to sign in", async () => {
    for (const p of ["/admin", "/settings"]) {
      const r = await get(`${base}${p}`);
      if (!(r.status >= 300 && r.status < 400 && (r.location ?? "").includes("/login"))) return fail(p, `HTTP ${r.status}, expected a redirect to /login`);
    }
    return pass("/admin and /settings are protected", "redirect to /login");
  });
  await run("the session route refuses a stranger", async () => {
    const r = await get(`${base}/api/me`);
    return r.status === 401 ? pass("/api/me", "401") : fail("/api/me", `HTTP ${r.status}, expected 401`);
  });
  return out;
}

/** The catalog and owner, counted. SELECTs only. */
export async function databaseChecks(db: PrismaClient, expected: ExpectedCatalog): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const [products, locations, suppliers, flagged, entries, seedRows, reportRows] = await Promise.all([
    db.product.count(),
    db.location.count(),
    db.supplier.count(),
    db.product.count({ where: { needsReview: true } }),
    db.countEntry.count(),
    db.auditLog.count({ where: { action: "seed.import" } }),
    db.reportSettings.count(),
  ]);
  const eq = (name: string, actual: number, want: number) =>
    out.push(actual === want ? pass(name, String(actual)) : fail(name, `${actual}, expected ${want}`));
  eq("products", products, expected.products);
  eq("locations", locations, expected.locations);
  eq("suppliers", suppliers, expected.suppliers);
  eq("seed audit rows (the seed ran exactly once)", seedRows, 1);
  eq("count entries (nothing counted yet)", entries, 0);
  eq("report settings rows", reportRows, 1);
  // Informational: right after the seed every product is flagged; it falls as the review proceeds.
  out.push(pass("products still in review", `${flagged} of ${products}`));

  const owners = await db.user.findMany({ where: { role: "OWNER" }, select: { name: true, active: true, pinHash: true, locale: true } });
  const gabe = owners.find((u) => u.name === OWNER_NAME);
  out.push(
    gabe && gabe.active && gabe.pinHash.length > 20
      ? pass("owner account", `${OWNER_NAME} is an active Owner with a PIN`)
      : fail("owner account", `no active Owner named "${OWNER_NAME}" with a PIN (owners found: ${owners.length})`),
  );
  const store = await db.store.findMany({ select: { name: true, timezone: true } });
  out.push(store.length === 1 ? pass("one store", store[0].name) : fail("one store", `${store.length} stores`));
  return out;
}

/** Print results; returns how many failed. */
export function printResults(results: CheckResult[]): number {
  let failed = 0;
  for (const r of results) {
    if (!r.ok) failed += 1;
    console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? ` (${r.detail})` : ""}`);
  }
  return failed;
}
