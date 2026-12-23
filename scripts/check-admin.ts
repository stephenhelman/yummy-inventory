// Admin checks (docs/SPRINT_PLAN.md Sprint 4).
//   npm run check:admin
// Pure rules (no database): par conversion, product rules, reason sentences, the action wrapper.
// Database cases (DEV only): saving products, review, conflicts, moves. They create throwaway "zz-adm-*"
// rows and remove them. AuditLog rows are append-only, so each run leaves a few "product.*" rows on dev until
// the next `npm run db:reset:dev`.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Prisma } from "../src/generated/prisma/client";
import { assertNotProd, readEndpoint } from "./check-env";
import { databaseChecks, expectedFromCsv, parseStatusPage } from "./smoke/checks";
import { SeedGuardError, decideSeedGuard, pinCameFromFile, prodCatalogBlockers } from "./seed/guard";
import { SeedError, importIntoDatabase } from "./seed/import";
import { parseSeedCsv } from "./seed/parse";
import { describeTarget, effectivePackSize, parFromTarget, resolvePar, targetFromPar } from "../src/lib/admin/par";
import { parseProductInput, reviewIssues, suggestOrderType, type ProductInput } from "../src/lib/admin/product-rules";
import { reasonSentences } from "../src/lib/admin/reasons";
import { ActionError, ConflictError, assertUpdated, parseVersion, runAdmin } from "../src/lib/admin/core";
import { ForbiddenError } from "../src/lib/auth/roles";
import type { AuthUser } from "../src/lib/auth/guard";
import type { AdminContext } from "../src/lib/admin/core";
import { assignableRoles, parseUserInput, pinFormatIssues, pinLengthChanges } from "../src/lib/admin/user-rules";
import { parseLocationInput, parseSupplierInput, slugify, uniqueSlug } from "../src/lib/admin/place-rules";
import { MAX_RECIPIENTS, parseCoordinate, parseGeoForm, parseRecipients, parseReportForm, parseStoreOptions } from "../src/lib/admin/settings-rules";
import { QR_SHEET_TEXT } from "../src/lib/admin/qr-sheet-text";
import { installUrl, isProductionDeploy, originFromHeaders, qrSvg } from "../src/lib/admin/qr";

const D = Prisma.Decimal;
type Check = { name: string; fn: () => Promise<void> | void };
const checks: Check[] = [];
const check = (name: string, fn: Check["fn"]) => checks.push({ name, fn });
function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
function eq<T>(actual: T, expected: T, label: string) {
  if (actual !== expected) throw new Error(`${label}: expected ${String(expected)}, got ${String(actual)}`);
}
const d = (v: string | number | null) => (v === null ? null : new D(v));
const s = (v: Prisma.Decimal | null) => (v === null ? null : v.toString());

async function main() {
  await assertNotProd(process.argv);
  const { db } = await import("../src/lib/db");
  const products = await import("../src/lib/admin/products");
  const { saveProductChanges, toFormState, loadReviewOrder, reviewPosition, resumeId, PRODUCT_INCLUDE, createProductRecord, moveProduct, loadProductList, blankFormState } = products;
  const places = await import("../src/lib/admin/places");
  const usersLib = await import("../src/lib/admin/users");
  const { hashPin, verifyPinHash } = await import("../src/lib/auth/pin");
  const { createSession } = await import("../src/lib/auth/session");

  // ---------- target <-> par ----------
  check("par: target x packSize, rounded to 3 decimals", () => {
    eq(s(parFromTarget(d(2), d(24))), "48", "2 cases x 24");
    eq(s(parFromTarget(d("0.5"), d(12))), "6", "half a case of 12");
    eq(s(parFromTarget(d("1.25"), d("2.5"))), "3.125", "decimals stay exact");
    eq(s(parFromTarget(null, d(12))), null, "no target, no par");
  });
  check("par: a missing, zero or 1 packSize counts as 1", () => {
    eq(effectivePackSize(null).toString(), "1", "null");
    eq(effectivePackSize(d(0)).toString(), "1", "zero");
    eq(s(parFromTarget(d(4), null)), "4", "null pack: par = target");
    eq(s(parFromTarget(d(4), d(1))), "4", "pack 1: par = target");
    eq(s(targetFromPar(d(4), null)), "4", "an imported '4 cases' reads as target 4");
  });
  check("par: target from par divides at full precision", () => {
    eq(s(targetFromPar(d(48), d(24))), "2", "48 / 24");
    eq(s(targetFromPar(null, d(24))), null, "no par");
    const t = targetFromPar(d(10), d(3));
    assert(t !== null && t.toString().startsWith("3.3333333"), "10 / 3 keeps precision");
    eq(s(parFromTarget(t, d(3))), "10", "10 / 3 x 3 comes back to exactly 10");
  });
  check("par: untouched target and packSize keep the stored par exactly", () => {
    const loaded = { par: d(10), packSize: d(3) };
    const r1 = resolvePar(loaded, { target: d("3.333"), packSize: d(3) }); // user retyped the rounded display value
    assert(r1.ok && s(r1.par) === "9.999", "retyping the rounded value is a real change: 9.999");
    const full = targetFromPar(loaded.par, loaded.packSize);
    const r2 = resolvePar(loaded, { target: full, packSize: d(3) });
    assert(r2.ok && s(r2.par) === "10", "the loaded full-precision target round-trips to 10");
    const r3 = resolvePar(loaded, { target: d("3.3333333333333333333"), packSize: d("3.000") });
    assert(r3.ok && s(r3.par) === "10", "same values written differently still keep 10");
  });
  check("par: changing packSize keeps the target and recomputes par", () => {
    const loaded = { par: d(24), packSize: d(12) }; // 2 cases of 12
    const r = resolvePar(loaded, { target: d(2), packSize: d(24) }); // fixed to 24 per case
    assert(r.ok && s(r.par) === "48", "target 2 stays, par 24 -> 48");
    const cleared = resolvePar(loaded, { target: d(2), packSize: null });
    assert(cleared.ok && s(cleared.par) === "2", "removing the pack size: par = target");
  });
  check("par: an imported unreviewed product (par 4, no pack size) becomes target x pack on first save", () => {
    const imported = { par: d(4), packSize: null };
    assert(s(targetFromPar(imported.par, imported.packSize)) === "4", "form shows target 4 cases");
    const unchanged = resolvePar(imported, { target: d(4), packSize: null });
    assert(unchanged.ok && s(unchanged.par) === "4", "untouched: par stays 4");
    const withPack = resolvePar(imported, { target: d(4), packSize: d(12) });
    assert(withPack.ok && s(withPack.par) === "48", "pack size 12 added: par 48 count units");
  });
  check("par: limits and bad numbers", () => {
    const big = resolvePar(null, { target: d("9999999"), packSize: d(2) });
    assert(!big.ok && big.code === "PAR_TOO_LARGE", "does not fit Decimal(10,3)");
    const edge = resolvePar(null, { target: d("9999999.999"), packSize: null });
    assert(edge.ok && s(edge.par) === "9999999.999", "the maximum fits");
    const neg = resolvePar(null, { target: d(-1), packSize: null });
    assert(!neg.ok && neg.code === "TARGET_INVALID", "negative target");
    const none = resolvePar(null, { target: null, packSize: d(12) });
    assert(none.ok && none.par === null, "no target stores no par");
  });
  check("par: the on-screen line reads '2 cases = 48 bags'", () => {
    const line = describeTarget({ target: d(2), packSize: d(24), orderUnit: "cases", countUnit: "bags" });
    eq(line?.target, "2 cases", "target");
    eq(line?.par, "48 bags", "par");
    eq(describeTarget({ target: null, packSize: null, orderUnit: null, countUnit: null }), null, "nothing to show");
    eq(describeTarget({ target: d("0.5"), packSize: null, orderUnit: null, countUnit: null })?.par, "0.5", "no units");
  });

  // ---------- product rules ----------
  const good = {
    name: "Tortillas", nameEs: "", locationId: "loc1", orderUnit: "case", countUnit: "bags", packSize: "12", target: "2",
    cadence: "WEEKLY", orderType: "AUTO", primarySupplierId: "sup1", alternateSupplierIds: ["sup2"], notes: "", active: true,
  };
  const parsed = (over: Record<string, unknown> = {}) => parseProductInput({ ...good, ...over });
  const value = (over: Record<string, unknown> = {}): ProductInput => {
    const r = parsed(over);
    if (!r.ok) throw new Error(`expected valid input, got ${JSON.stringify(r.issues)}`);
    return r.value;
  };
  const codes = (over: Record<string, unknown>) => {
    const r = parsed(over);
    return r.ok ? [] : r.issues.map((i) => i.code);
  };

  check("rules (lenient): a complete product parses, blanks become null", () => {
    const v = value({ nameEs: "  ", notes: "", orderUnit: "" });
    eq(v.nameEs, null, "blank Spanish name");
    eq(v.notes, null, "blank notes");
    eq(v.orderUnit, null, "blank unit");
    eq(s(v.packSize), "12", "pack size");
    eq(s(v.target), "2", "target");
  });
  check("rules (lenient): half-done products still save (they stay in the queue)", () => {
    const v = value({ countUnit: "", packSize: "", target: "", primarySupplierId: "", alternateSupplierIds: [], orderType: "AUTO" });
    eq(v.countUnit, null, "no count unit");
    eq(v.packSize, null, "no pack size");
    eq(v.target, null, "no target");
    eq(v.primarySupplierId, null, "no supplier");
  });
  check("rules (lenient): bad input is rejected with a specific code", () => {
    assert(codes({ name: "  " }).includes("NAME_REQUIRED"), "blank name");
    assert(codes({ name: "x".repeat(121) }).includes("NAME_TOO_LONG"), "long name");
    assert(codes({ locationId: "" }).includes("LOCATION_REQUIRED"), "no location");
    assert(codes({ countUnit: "x".repeat(41) }).includes("UNIT_TOO_LONG"), "long unit");
    for (const bad of ["0", "-3", "abc", "1e3", "2,5,1"]) assert(codes({ packSize: bad }).includes("PACK_INVALID"), `pack size ${bad}`);
    for (const bad of ["-1", "abc", "1/2"]) assert(codes({ target: bad }).includes("TARGET_INVALID"), `target ${bad}`);
    assert(codes({ cadence: "DAILY" }).includes("CADENCE_INVALID"), "cadence");
    assert(codes({ orderType: "SOMETIMES" }).includes("ORDER_TYPE_INVALID"), "order type");
    assert(codes({ alternateSupplierIds: ["sup1"] }).includes("SUPPLIER_DUPLICATE"), "primary listed again as alternate");
    assert(codes({ alternateSupplierIds: ["a", "a"] }).includes("SUPPLIER_DUPLICATE"), "alternate twice");
    assert(codes({ notes: "x".repeat(2001) }).includes("NOTES_TOO_LONG"), "long notes");
    eq(parseProductInput(null).ok, false, "null");
    eq(parseProductInput("x").ok, false, "string");
    eq(value({ target: "2,5" }).target?.toString(), "2.5", "a comma decimal is accepted");
  });
  check("rules (strict): AUTO needs count unit, pack size, target above 0 and a primary supplier", () => {
    eq(reviewIssues(value()).length, 0, "complete AUTO is ready");
    const need = (over: Record<string, unknown>) => reviewIssues(value(over)).map((i) => i.code);
    assert(need({ countUnit: "" }).includes("COUNT_UNIT_REQUIRED"), "count unit");
    assert(need({ packSize: "" }).includes("PACK_SIZE_REQUIRED"), "pack size");
    assert(need({ target: "" }).includes("TARGET_REQUIRED"), "target empty");
    assert(need({ target: "0" }).includes("TARGET_REQUIRED"), "target zero");
    assert(need({ primarySupplierId: "" }).includes("PRIMARY_SUPPLIER_REQUIRED"), "supplier");
    eq(need({ countUnit: "", packSize: "", target: "", primarySupplierId: "" }).length, 4, "all four are listed together");
  });
  check("rules (strict): AS_NEEDED needs count unit and a primary supplier only", () => {
    const need = (over: Record<string, unknown>) => reviewIssues(value({ orderType: "AS_NEEDED", ...over })).map((i) => i.code);
    eq(need({ packSize: "", target: "" }).length, 0, "no pack size or target is fine");
    assert(need({ countUnit: "" }).includes("COUNT_UNIT_REQUIRED"), "count unit");
    assert(need({ primarySupplierId: "" }).includes("PRIMARY_SUPPLIER_REQUIRED"), "supplier");
  });
  check("rules (strict): TRACK_ONLY needs only a count unit", () => {
    const need = (over: Record<string, unknown>) => reviewIssues(value({ orderType: "TRACK_ONLY", ...over })).map((i) => i.code);
    eq(need({ packSize: "", target: "", primarySupplierId: "", alternateSupplierIds: [] }).length, 0, "nothing else needed");
    eq(need({ countUnit: "" }).join(), "COUNT_UNIT_REQUIRED", "count unit only");
  });
  check("rules: the order type the picker starts on", () => {
    eq(suggestOrderType({ target: d(4), reasons: ["UNITS_UNCONFIRMED"] }), "AUTO", "has a target");
    eq(suggestOrderType({ target: null, reasons: ["NO_PAR"] }), "TRACK_ONLY", "no target");
    eq(suggestOrderType({ target: d(0), reasons: [] }), "TRACK_ONLY", "zero target");
    eq(suggestOrderType({ target: d(4), reasons: ["SUGGEST_AS_NEEDED"] }), "AS_NEEDED", "name says as needed");
  });

  // ---------- review reasons ----------
  check("reasons: plain sentences from codes, quoting the original spreadsheet text from notes", () => {
    const unparsed = reasonSentences({ reasons: ["UNITS_UNCONFIRMED", "PAR_UNPARSED"], notes: 'Quantity from source (not parsed): "2/4 production"' });
    eq(unparsed[0].key, "PAR_UNPARSED", "specific reasons come first, units last");
    eq(unparsed[0].params.text, "2/4 production", "quotes the spreadsheet text");
    eq(unparsed[1].key, "UNITS_UNCONFIRMED", "units unconfirmed is last");
    const tab = reasonSentences({ reasons: ["TAB_IN_PLACE"], notes: 'Place column had a tab: "Sams\\t2 Boxes"' });
    eq(tab[0].params.text, "Sams\\t2 Boxes", "tab text");
    const star = reasonSentences({ reasons: ["SUPPLIER_ASTERISK"], notes: "Source marked the supplier with *: EL LOCO*; Quantity from source" });
    eq(star[0].params.text, "EL LOCO*", "asterisk text stops at the next note");
    const frac = reasonSentences({ reasons: ["PAR_FRACTION"], notes: null, par: "0.5", orderUnit: "case" });
    eq(frac[0].params.par, "0.5", "fraction uses the stored par");
    eq(frac[0].params.unit, "case", "and unit");
  });
  check("reasons: missing notes, unknown codes and repeats do not break the screen", () => {
    eq(reasonSentences({ reasons: ["PAR_UNPARSED"], notes: null })[0].key, "PAR_UNPARSED_NOTEXT", "notes were edited away");
    eq(reasonSentences({ reasons: ["PAR_UNPARSED"], notes: "someone rewrote this" })[0].key, "PAR_UNPARSED_NOTEXT", "notes do not match");
    const unknown = reasonSentences({ reasons: ["FUTURE_CODE"], notes: null })[0];
    eq(unknown.key, "UNKNOWN", "unknown code");
    eq(unknown.params.code, "FUTURE_CODE", "unknown code is shown");
    eq(reasonSentences({ reasons: ["NO_SUPPLIER", "NO_SUPPLIER"], notes: null }).length, 1, "repeats collapse");
    eq(reasonSentences({ reasons: [], notes: null }).length, 0, "none");
  });

  // ---------- action wrapper ----------
  const user = (role: "STAFF" | "MANAGER" | "OWNER"): AuthUser => ({
    id: `u-${role}`, storeId: "store1", name: role, role, locale: "en", sessionId: "s1", deviceId: "d1", expiresAt: new Date(),
  });
  const noDb = null as never; // the wrapper only passes the client through
  check("adminAction: signed out and too-low roles are refused before the handler runs", async () => {
    let ran = 0;
    const handler = async () => { ran += 1; return "done"; };
    const out = await runAdmin(null, "MANAGER", handler, undefined, noDb);
    assert(!out.ok && out.code === "UNAUTHORIZED", "signed out");
    const staff = await runAdmin(user("STAFF"), "MANAGER", handler, undefined, noDb);
    assert(!staff.ok && staff.code === "FORBIDDEN", "STAFF on a MANAGER action");
    const mgrOnOwner = await runAdmin(user("MANAGER"), "OWNER", handler, undefined, noDb);
    assert(!mgrOnOwner.ok && mgrOnOwner.code === "FORBIDDEN", "MANAGER on an OWNER action");
    eq(ran, 0, "the handler never ran");
    const ok1 = await runAdmin(user("MANAGER"), "MANAGER", handler, undefined, noDb);
    const ok2 = await runAdmin(user("OWNER"), "MANAGER", handler, undefined, noDb);
    const ok3 = await runAdmin(user("OWNER"), "OWNER", handler, undefined, noDb);
    assert(ok1.ok && ok2.ok && ok3.ok, "allowed roles run");
    eq(ran, 3, "handler ran three times");
  });
  check("adminAction: the handler gets the user, an actor and the input", async () => {
    const out = await runAdmin(user("OWNER"), "MANAGER", async (ctx, input: { n: number }) => ({ id: ctx.user.id, actor: ctx.actor, n: input.n }), { n: 7 }, noDb);
    assert(out.ok && out.data.id === "u-OWNER" && out.data.n === 7, "user and input");
    assert(out.ok && out.data.actor.storeId === "store1" && out.data.actor.role === "OWNER", "actor is {id, storeId, role}");
  });
  check("adminAction: errors become typed results and nothing leaks", async () => {
    const run = (fn: () => Promise<unknown>) => runAdmin(user("MANAGER"), "MANAGER", fn, undefined, noDb);
    const conflict = await run(async () => { throw new ConflictError(); });
    assert(!conflict.ok && conflict.code === "CONFLICT", "conflict");
    const invalid = await run(async () => { throw new ActionError("INVALID", "bad", [{ field: "name", code: "NAME_REQUIRED" }]); });
    assert(!invalid.ok && invalid.code === "INVALID" && invalid.issues?.[0].code === "NAME_REQUIRED", "issues pass through");
    const missing = await run(async () => { throw new ActionError("NOT_FOUND"); });
    assert(!missing.ok && missing.code === "NOT_FOUND", "not found");
    const forbidden = await run(async () => { throw new ForbiddenError("You cannot manage this user."); });
    assert(!forbidden.ok && forbidden.code === "FORBIDDEN", "ForbiddenError from canManage");
    const quiet = console.error;
    console.error = () => undefined;
    try {
      const boom = await run(async () => { throw new Error("secret connection string postgres://user:pw@host"); });
      assert(!boom.ok && boom.code === "ERROR", "unexpected error");
      eq(JSON.stringify(boom).includes("secret"), false, "the message is not sent to the browser");
    } finally {
      console.error = quiet;
    }
  });
  check("adminAction: compare-and-set helpers", () => {
    assertUpdated({ count: 1 });
    let threw = false;
    try { assertUpdated({ count: 0 }); } catch (e) { threw = e instanceof ConflictError; }
    assert(threw, "no row updated means conflict");
    eq(parseVersion("2026-12-23T10:00:00.123Z").toISOString(), "2026-12-23T10:00:00.123Z", "version round trip");
    for (const bad of [undefined, null, 5, "", "not a date"]) {
      let err = false;
      try { parseVersion(bad); } catch (e) { err = e instanceof ActionError && e.code === "INVALID"; }
      assert(err, `rejects ${String(bad)}`);
    }
  });

  check("places: slugs are lower-case words, made unique with -2, -3", () => {
    eq(slugify("Back Hall Racks"), "back-hall-racks", "words");
    eq(slugify("  Cámara Frí\u00e1  "), "camara-fria", "accents and spaces");
    eq(slugify("***"), "", "nothing left");
    eq(uniqueSlug("Freezer", ["freezer"]), "freezer-2", "taken");
    eq(uniqueSlug("Freezer", ["freezer", "freezer-2"]), "freezer-3", "taken twice");
    eq(uniqueSlug("***", []), "location", "falls back");
  });

  check("places: location and supplier input rules", () => {
    const bad = parseLocationInput({ name: "   " });
    assert(!bad.ok && bad.issues[0].code === "NAME_REQUIRED", "blank name");
    const long = parseLocationInput({ name: "x".repeat(121) });
    assert(!long.ok && long.issues[0].code === "NAME_TOO_LONG", "long name");
    const good = parseLocationInput({ name: " Freezer ", nameEs: " ", active: true });
    assert(good.ok && good.value.name === "Freezer" && good.value.nameEs === null, "trimmed, blank Spanish name is null");
    const noKind = parseSupplierInput({ name: "A", kind: "TRUCK" });
    assert(!noKind.ok && noKind.issues.some((i) => i.code === "KIND_INVALID"), "bad kind");
    const ok = parseSupplierInput({ name: "Sysco", kind: "DELIVERY", notes: "" });
    assert(ok.ok && ok.value.notes === null && ok.value.kind === "DELIVERY", "good supplier");
  });

  check("users: input rules, assignable roles and PIN format messages", () => {
    const bad = parseUserInput({ name: " ", role: "BOSS", locale: "fr" });
    assert(!bad.ok && bad.issues.map((i) => i.code).sort().join() === "LOCALE_INVALID,NAME_REQUIRED,ROLE_INVALID", "three problems at once");
    const good = parseUserInput({ name: " Ana ", role: "STAFF", locale: "es", pin: "4821" });
    assert(good.ok && good.value.name === "Ana" && good.value.pin === "4821" && good.value.active === true, "good input");
    const noPin = parseUserInput({ name: "Ana", role: "STAFF", locale: "en", pin: "" });
    assert(noPin.ok && noPin.value.pin === null, "blank pin is null");
    eq(assignableRoles("OWNER").join(), "STAFF,MANAGER,OWNER", "owner hands out every role");
    eq(assignableRoles("MANAGER").join(), "STAFF", "manager hands out STAFF only");
    eq(assignableRoles("STAFF").length, 0, "staff hands out none");
    eq(pinLengthChanges("STAFF", "MANAGER"), true, "4 -> 6 digits");
    eq(pinLengthChanges("MANAGER", "OWNER"), false, "6 -> 6 digits");
    eq(pinFormatIssues("1234", "STAFF", "pin")[0]?.code, "PIN_SEQUENCE", "sequence");
    eq(pinFormatIssues("1111", "STAFF", "pin")[0]?.code, "PIN_ALL_SAME", "all the same");
    eq(pinFormatIssues("12", "STAFF", "pin")[0]?.code, "PIN_WRONG_LENGTH", "short");
    eq(pinFormatIssues("12ab", "STAFF", "pin")[0]?.code, "PIN_NOT_DIGITS", "letters");
    eq(pinFormatIssues("7391", "MANAGER", "pin")[0]?.code, "PIN_WRONG_LENGTH", "a manager needs 6 digits");
    eq(pinFormatIssues("7391", "STAFF", "pin").length, 0, "a good staff PIN");
  });

  // ---------- database: saving products, review, conflicts, moves ----------
  const store = await db.store.findFirstOrThrow({ select: { id: true } });
  const owner = await db.user.findFirstOrThrow({ where: { role: "OWNER", storeId: store.id } });
  const stamp = Date.now();
  const mkLocation = (tag: string, sortOrder: number, active = true) =>
    db.location.create({ data: { storeId: store.id, name: `zz-adm-${tag}`, slug: `zz-adm-${tag}-${stamp}`, sortOrder, active } });
  const locA = await mkLocation("A", 9001);
  const locB = await mkLocation("B", 9002);
  const locOff = await mkLocation("Off", 9003, false);
  const supplierNames = [`zz-adm-s1-${stamp}`, `zz-adm-s2-${stamp}`, `zz-adm-s3-${stamp}`];
  const [s1, s2, s3] = await Promise.all(supplierNames.map((name) => db.supplier.create({ data: { storeId: store.id, name, kind: "IN_STORE" } })));
  let seq = 0;
  const mkProduct = async (over: Record<string, unknown> = {}) => {
    const locationId = (over.locationId as string) ?? locA.id;
    const max = await db.product.aggregate({ where: { locationId }, _max: { sortOrder: true } });
    return db.product.create({
      data: {
        storeId: store.id, locationId, name: `zz-adm-p-${stamp}-${seq++}`, sortOrder: (max._max.sortOrder ?? 0) + 1,
        orderUnit: "cases", par: "4", orderType: "TRACK_ONLY", needsReview: true, reviewReasons: ["UNITS_UNCONFIRMED"],
        ...over,
        suppliers: over.suppliers ? { create: over.suppliers as { supplierId: string; isPrimary: boolean }[] } : undefined,
      } as never,
    });
  };
  const load = async (id: string) => {
    const row = await db.product.findUniqueOrThrow({ where: { id }, include: PRODUCT_INCLUDE });
    return row as unknown as Parameters<typeof toFormState>[0];
  };
  const ownerCtx = (role: "OWNER" | "MANAGER" = "OWNER"): AdminContext => ({
    user: { ...user(role), id: owner.id, storeId: store.id },
    actor: { id: owner.id, storeId: store.id, role },
    db,
    now: new Date(),
  });
  const save = async (id: string, edit: Record<string, unknown> = {}, opts: { clear?: boolean; version?: string } = {}) => {
    const row = await load(id);
    return saveProductChanges(ownerCtx(), {
      productId: id,
      version: opts.version ?? row.updatedAt.toISOString(),
      form: { ...toFormState(row), ...edit },
      clear: opts.clear ?? false,
    });
  };
  const audits = (id: string) => db.auditLog.findMany({ where: { entityType: "Product", entityId: id }, orderBy: { createdAt: "asc" } });
  const expectCode = async (promise: Promise<unknown>, code: string, label: string) => {
    try {
      await promise;
    } catch (e) {
      if (e instanceof ActionError && e.code === code) return e;
      throw new Error(`${label}: expected ${code}, got ${String(e)}`);
    }
    throw new Error(`${label}: expected ${code}, but it succeeded`);
  };
  const dense = async (locationId: string) => {
    const rows = await db.product.findMany({ where: { locationId }, orderBy: { sortOrder: "asc" }, select: { sortOrder: true } });
    return rows.every((r, i) => r.sortOrder === i + 1);
  };

  check("db: Save keeps the product in the queue, writes one audit row with before and after, and no-op saves write nothing", async () => {
    const p = await mkProduct();
    const r1 = await save(p.id, { name: "zz-adm-renamed", countUnit: "bags" });
    assert(r1.changed, "changed");
    const row = await db.product.findUniqueOrThrow({ where: { id: p.id } });
    eq(row.needsReview, true, "still flagged");
    eq(row.reviewReasons.join(), "UNITS_UNCONFIRMED", "reasons kept");
    eq(row.name, "zz-adm-renamed", "name saved");
    const log = await audits(p.id);
    eq(log.length, 1, "one audit row");
    eq(log[0].action, "product.update", "action");
    eq(log[0].userId, owner.id, "actor");
    eq((log[0].before as { name: string }).name, p.name, "before");
    eq((log[0].after as { countUnit: string }).countUnit, "bags", "after");
    const again = await save(p.id, {});
    eq(again.changed, false, "saving the same values again");
    eq((await audits(p.id)).length, 1, "no extra audit row");
  });

  check("db: an imported product (par 4, no pack size) becomes target x pack size; changing pack size keeps the target", async () => {
    const p = await mkProduct({ par: "4", orderUnit: "cases" });
    const f0 = toFormState(await load(p.id));
    eq(f0.target, "4", "the form starts at target 4 cases");
    await save(p.id, { packSize: "12", countUnit: "bags" });
    eq((await db.product.findUniqueOrThrow({ where: { id: p.id } })).par?.toString(), "48", "4 cases x 12 = 48 bags");
    await save(p.id, { packSize: "24" });
    eq((await db.product.findUniqueOrThrow({ where: { id: p.id } })).par?.toString(), "96", "pack size fixed to 24: target still 4 cases");
    await save(p.id, { name: "zz-adm-other-name" });
    eq((await db.product.findUniqueOrThrow({ where: { id: p.id } })).par?.toString(), "96", "an unrelated edit leaves par alone");
  });

  check("db: 10 count units in cases of 3 never drifts to 9.999 on unrelated saves", async () => {
    const p = await mkProduct({ par: "10", packSize: "3", countUnit: "bags" });
    const f = toFormState(await load(p.id));
    assert(f.target.startsWith("3.3333333"), "target kept at full precision");
    await save(p.id, { notes: "a note" });
    await save(p.id, { notes: "another note" });
    eq((await db.product.findUniqueOrThrow({ where: { id: p.id } })).par?.toString(), "10", "par is still exactly 10");
  });

  check("db: Looks good needs the strict fields, writes nothing when they are missing, and lists them all", async () => {
    const p = await mkProduct({ par: null });
    const before = await db.product.findUniqueOrThrow({ where: { id: p.id } });
    const err = await expectCode(save(p.id, { orderType: "AUTO", countUnit: "", packSize: "", target: "", primarySupplierId: "" }, { clear: true }), "INVALID", "missing fields");
    const codes = ((err as ActionError).issues ?? []).map((i) => i.code).sort().join();
    eq(codes, ["COUNT_UNIT_REQUIRED", "PACK_SIZE_REQUIRED", "PRIMARY_SUPPLIER_REQUIRED", "TARGET_REQUIRED"].sort().join(), "all four listed");
    const after = await db.product.findUniqueOrThrow({ where: { id: p.id } });
    eq(after.updatedAt.getTime(), before.updatedAt.getTime(), "nothing written");
    eq((await audits(p.id)).length, 0, "no audit row");
    await expectCode(save(p.id, { orderType: "TRACK_ONLY", countUnit: "" }, { clear: true }), "INVALID", "even TRACK_ONLY needs a count unit");
  });

  check("db: Looks good clears needsReview and reviewReasons and writes product.review.clear with before and after", async () => {
    const p = await mkProduct({ reviewReasons: ["UNITS_UNCONFIRMED", "NO_SUPPLIER"] });
    const r = await save(
      p.id,
      { orderType: "AUTO", countUnit: "bags", packSize: "12", target: "2", primarySupplierId: s1.id, alternateSupplierIds: [s2.id] },
      { clear: true },
    );
    assert(r.changed, "changed");
    const row = await db.product.findUniqueOrThrow({ where: { id: p.id }, include: PRODUCT_INCLUDE });
    eq(row.needsReview, false, "cleared");
    eq(row.reviewReasons.length, 0, "reasons cleared");
    eq(row.orderType, "AUTO", "order type");
    eq(row.par?.toString(), "24", "2 x 12");
    eq(row.suppliers.filter((x) => x.isPrimary).length, 1, "exactly one primary");
    eq(row.suppliers.find((x) => x.isPrimary)?.supplierId, s1.id, "the chosen primary");
    eq(row.suppliers.length, 2, "primary plus one alternate");
    const [entry] = await audits(p.id);
    eq(entry.action, "product.review.clear", "audit action");
    const b = entry.before as { needsReview: boolean; reviewReasons: string[]; suppliers: unknown[] };
    const a = entry.after as { needsReview: boolean; reviewReasons: string[]; suppliers: { supplierId: string; isPrimary: boolean }[] };
    eq(b.needsReview, true, "before: flagged");
    eq(b.reviewReasons.length, 2, "before: reasons");
    eq(a.needsReview, false, "after: cleared");
    eq(a.suppliers[0].isPrimary, true, "after: primary first");
    eq(r.left >= 0, true, "returns how many are left");
  });

  check("db: a stale version is refused (CONFLICT) and nothing is written; two saves racing, one wins", async () => {
    const p = await mkProduct();
    const stale = (await load(p.id)).updatedAt.toISOString();
    await save(p.id, { name: "zz-adm-first-writer" });
    await expectCode(save(p.id, { name: "zz-adm-second-writer" }, { version: stale }), "CONFLICT", "stale version");
    eq((await db.product.findUniqueOrThrow({ where: { id: p.id } })).name, "zz-adm-first-writer", "first writer kept");
    eq((await audits(p.id)).length, 1, "only the first save is in the log");

    const q = await mkProduct();
    const version = (await load(q.id)).updatedAt.toISOString();
    const form = toFormState(await load(q.id));
    const attempt = (name: string) =>
      saveProductChanges(ownerCtx(), { productId: q.id, version, form: { ...form, name }, clear: false }).then(
        () => "ok",
        (e: unknown) => (e instanceof ActionError ? e.code : "other"),
      );
    const results = await Promise.all([attempt("zz-adm-race-1"), attempt("zz-adm-race-2")]);
    eq(results.filter((r) => r === "ok").length, 1, `exactly one wins (${results.join(",")})`);
    eq(results.filter((r) => r === "CONFLICT").length, 1, "the other is a conflict");
    eq((await audits(q.id)).length, 1, "one audit row");
  });

  check("db: suppliers are replaced as a set, unknown suppliers and inactive locations are refused", async () => {
    const p = await mkProduct({ suppliers: [{ supplierId: s1.id, isPrimary: true }, { supplierId: s2.id, isPrimary: false }] });
    await save(p.id, { primarySupplierId: s3.id, alternateSupplierIds: [s1.id] });
    const row = await db.product.findUniqueOrThrow({ where: { id: p.id }, include: PRODUCT_INCLUDE });
    eq(row.suppliers.length, 2, "two links");
    eq(row.suppliers.find((x) => x.isPrimary)?.supplierId, s3.id, "new primary");
    eq(row.suppliers.some((x) => x.supplierId === s2.id), false, "old alternate removed");
    await save(p.id, { primarySupplierId: "", alternateSupplierIds: [] });
    eq((await db.productSupplier.count({ where: { productId: p.id } })), 0, "all links removed");
    await expectCode(save(p.id, { primarySupplierId: "no-such-supplier" }), "INVALID", "unknown supplier");
    await expectCode(save(p.id, { locationId: locOff.id }), "INVALID", "inactive location");
    await expectCode(save(p.id, { locationId: "no-such-location" }), "INVALID", "unknown location");
    await expectCode(save(p.id, { primarySupplierId: s1.id, alternateSupplierIds: [s1.id] }), "INVALID", "duplicate supplier");
    await expectCode(save(p.id, { name: "" }), "INVALID", "blank name");
    const template = toFormState(await load(p.id));
    await expectCode(saveProductChanges(ownerCtx(), { productId: "no-such-product", version: new Date().toISOString(), form: template, clear: false }), "NOT_FOUND", "unknown product");
    await expectCode(saveProductChanges(ownerCtx(), { productId: "", version: new Date().toISOString(), form: template, clear: false }), "NOT_FOUND", "blank product id");
  });

  check("db: moving to another location closes the gap and appends, keeping sort order dense", async () => {
    const a1 = await mkProduct({ locationId: locA.id });
    const a2 = await mkProduct({ locationId: locA.id });
    const a3 = await mkProduct({ locationId: locA.id });
    const b1 = await mkProduct({ locationId: locB.id });
    const b2 = await mkProduct({ locationId: locB.id });
    const aBefore = (await db.product.count({ where: { locationId: locA.id } }));
    const bBefore = (await db.product.count({ where: { locationId: locB.id } }));
    assert(await dense(locA.id) && await dense(locB.id), "dense before");
    const neighborVersion = (await load(a3.id)).updatedAt.getTime();
    await save(a2.id, { locationId: locB.id });
    const moved = await db.product.findUniqueOrThrow({ where: { id: a2.id } });
    eq(moved.locationId, locB.id, "moved");
    eq(moved.sortOrder, bBefore + 1, "appended at the end of B");
    eq(await db.product.count({ where: { locationId: locA.id } }), aBefore - 1, "A has one fewer");
    assert(await dense(locA.id), "A is dense again");
    assert(await dense(locB.id), "B is dense");
    eq((await db.product.findUniqueOrThrow({ where: { id: a3.id } })).sortOrder, a3.sortOrder - 1, "the product after it moved up one");
    eq((await db.product.findUniqueOrThrow({ where: { id: a3.id } })).updatedAt.getTime(), neighborVersion, "neighbors keep their version (no false conflicts)");
    eq((await db.product.findUniqueOrThrow({ where: { id: a1.id } })).sortOrder, a1.sortOrder, "the one before is untouched");
    eq((await db.product.findUniqueOrThrow({ where: { id: b1.id } })).sortOrder, b1.sortOrder, "B untouched");
    void b2;
    const log = (await audits(a2.id)).at(-1);
    eq((log?.before as { locationId: string }).locationId, locA.id, "audit before location");
    eq((log?.after as { locationId: string }).locationId, locB.id, "audit after location");
  });

  check("db: review order is shop order, resumes at the first flagged product, and counts what is left", async () => {
    const order = await loadReviewOrder(db, store.id);
    const mine = order.filter((o) => o.locationName === "zz-adm-A" || o.locationName === "zz-adm-B");
    assert(mine.length > 0, "test products are in the list");
    const firstB = mine.findIndex((o) => o.locationName === "zz-adm-B");
    assert(firstB > 0 && mine.slice(0, firstB).every((o) => o.locationName === "zz-adm-A"), "location A products come before location B");
    const idxA = order.findIndex((o) => o.locationName === "zz-adm-A");
    const idxReal = order.findIndex((o) => !o.locationName.startsWith("zz-adm-"));
    assert(idxReal < idxA, "the seeded locations (lower sortOrder) come first");

    const synthetic = [
      { id: "a", needsReview: false, locationName: "L1" },
      { id: "b", needsReview: true, locationName: "L1" },
      { id: "c", needsReview: false, locationName: "L2" },
      { id: "d", needsReview: true, locationName: "L2" },
    ];
    eq(resumeId(synthetic), "b", "first flagged");
    eq(resumeId(synthetic.map((x) => ({ ...x, needsReview: false }))), "d", "none flagged: the last product");
    eq(resumeId([]), null, "empty");
    const pos = reviewPosition(synthetic, "c");
    eq(pos?.index, 2, "index");
    eq(pos?.left, 2, "left");
    eq(pos?.prevId, "b", "prev");
    eq(pos?.nextId, "d", "next");
    eq(reviewPosition(synthetic, "a")?.prevId, null, "no prev at the start");
    eq(reviewPosition(synthetic, "d")?.nextId, null, "no next at the end");
    eq(reviewPosition(synthetic, "zzz"), null, "unknown id");
    const inactive = await mkProduct({ locationId: locA.id, active: false });
    assert(!(await loadReviewOrder(db, store.id)).some((o) => o.id === inactive.id), "inactive products are not in the review order");
  });

  check("db: the form starts untouched imports on the suggested order type, and keeps drafts as saved", async () => {
    const withPar = await mkProduct({ par: "4" });
    eq(toFormState(await load(withPar.id)).orderType, "AUTO", "imported with a quantity");
    const noPar = await mkProduct({ par: null });
    eq(toFormState(await load(noPar.id)).orderType, "TRACK_ONLY", "imported with no quantity");
    const asNeeded = await mkProduct({ par: "2", reviewReasons: ["UNITS_UNCONFIRMED", "SUGGEST_AS_NEEDED"] });
    eq(toFormState(await load(asNeeded.id)).orderType, "AS_NEEDED", "name says only when needed");
    const draft = await mkProduct({ par: "4", countUnit: "bags", orderType: "TRACK_ONLY" });
    eq(toFormState(await load(draft.id)).orderType, "TRACK_ONLY", "a draft with a count unit keeps its saved type");
    const reviewed = await mkProduct({ par: "4", needsReview: false, reviewReasons: [], orderType: "TRACK_ONLY" });
    eq(toFormState(await load(reviewed.id)).orderType, "TRACK_ONLY", "a reviewed product is never re-suggested");
    const f = toFormState(await load((await mkProduct({ suppliers: [{ supplierId: s2.id, isPrimary: false }, { supplierId: s1.id, isPrimary: true }, { supplierId: s3.id, isPrimary: false }] })).id));
    eq(f.primarySupplierId, s1.id, "primary");
    eq(f.alternateSupplierIds.join(), [s2.id, s3.id].sort().join(), "alternates, sorted");
  });

  check("db: the action wrapper keeps STAFF out and the handler never touches the database", async () => {
    const p = await mkProduct();
    const before = (await load(p.id)).updatedAt.getTime();
    const form = toFormState(await load(p.id));
    const out = await runAdmin(
      { ...user("STAFF"), id: owner.id, storeId: store.id },
      "MANAGER",
      (ctx, a: Parameters<typeof saveProductChanges>[1]) => saveProductChanges(ctx, a),
      { productId: p.id, version: new Date(before).toISOString(), form: { ...form, name: "zz-adm-hacked" }, clear: true },
      db,
    );
    assert(!out.ok && out.code === "FORBIDDEN", "STAFF refused");
    const after = await db.product.findUniqueOrThrow({ where: { id: p.id } });
    eq(after.name, p.name, "unchanged");
    eq(after.needsReview, true, "still flagged");
    const asManager = await runAdmin(
      { ...user("MANAGER"), id: owner.id, storeId: store.id },
      "MANAGER",
      (ctx, a: Parameters<typeof saveProductChanges>[1]) => saveProductChanges(ctx, a),
      { productId: p.id, version: new Date(before).toISOString(), form: { ...form, name: "zz-adm-by-manager" }, clear: false },
      db,
    );
    assert(asManager.ok && asManager.data.changed, "MANAGER may save");
  });

  check("db: a product that is out of the review queue cannot be saved half-finished", async () => {
    const p = await mkProduct({ needsReview: false, reviewReasons: [], orderType: "AUTO", countUnit: "bags", packSize: "12", par: "24", suppliers: [{ supplierId: s1.id, isPrimary: true }] });
    await save(p.id, { notes: "fine" });
    const err = await expectCode(save(p.id, { primarySupplierId: "" }), "INVALID", "AUTO without a supplier");
    eq(((err as ActionError).issues ?? []).map((i) => i.code).join(), "PRIMARY_SUPPLIER_REQUIRED", "says what is missing");
    eq((await db.productSupplier.count({ where: { productId: p.id } })), 1, "supplier link untouched");
    await save(p.id, { orderType: "TRACK_ONLY", primarySupplierId: "" });
    eq((await db.product.findUniqueOrThrow({ where: { id: p.id } })).orderType, "TRACK_ONLY", "TRACK_ONLY needs only a count unit");
  });

  check("db: Add product is strict, appends to its location, is not in review, and writes product.create", async () => {
    const blank = blankFormState(locA.id);
    await expectCode(createProductRecord(ownerCtx(), { form: blank }), "INVALID", "blank form");
    const before = await db.product.count({ where: { locationId: locA.id } });
    const form = { ...blank, name: "zz-adm-created", orderUnit: "cases", countUnit: "bags", packSize: "12", target: "2", primarySupplierId: s1.id };
    const r = await createProductRecord(ownerCtx(), { form });
    const row = await db.product.findUniqueOrThrow({ where: { id: r.id }, include: PRODUCT_INCLUDE });
    eq(row.needsReview, false, "not in review");
    eq(row.reviewReasons.length, 0, "no reasons");
    eq(row.par?.toString(), "24", "2 x 12");
    eq(row.sortOrder, before + 1, "appended");
    eq(row.suppliers.length, 1, "supplier");
    assert(await dense(locA.id), "still dense");
    const [log] = await audits(r.id);
    eq(log.action, "product.create", "audit action");
    eq((log.after as { name: string }).name, "zz-adm-created", "audit after");
    await expectCode(createProductRecord(ownerCtx(), { form: { ...form, name: "zz-adm-x", locationId: locOff.id } }), "INVALID", "inactive location");
    await expectCode(createProductRecord(ownerCtx(), { form: { ...form, name: "zz-adm-y", primarySupplierId: "nope" } }), "INVALID", "unknown supplier");
    eq(await db.product.count({ where: { locationId: locA.id } }), before + 1, "failed adds wrote nothing");
    const parallel = await Promise.all([1, 2, 3].map((n) => createProductRecord(ownerCtx(), { form: { ...form, name: `zz-adm-par-${n}` } })));
    assert(parallel.length === 3 && (await dense(locA.id)), "three adds at once leave positions dense and unique");
  });

  check("db: reordering swaps neighbours, stops at the ends, keeps positions dense, never bumps version stamps", async () => {
    const x1 = await mkProduct({ locationId: locB.id });
    const x2 = await mkProduct({ locationId: locB.id });
    const x3 = await mkProduct({ locationId: locB.id });
    const order = async () => (await db.product.findMany({ where: { locationId: locB.id }, orderBy: { sortOrder: "asc" }, select: { id: true } })).map((r) => r.id);
    const base = await order();
    const stamp0 = (await load(x2.id)).updatedAt.getTime();
    const down = await moveProduct(ownerCtx(), { productId: x1.id, direction: "down" });
    eq(down.moved, true, "moved");
    const o1 = await order();
    eq(o1.indexOf(x1.id), base.indexOf(x1.id) + 1, "x1 went down one");
    eq(o1.indexOf(x2.id), base.indexOf(x2.id) - 1, "x2 went up one");
    eq((await load(x2.id)).updatedAt.getTime(), stamp0, "no version bump");
    assert(await dense(locB.id), "dense");
    const up = await moveProduct(ownerCtx(), { productId: x1.id, direction: "up" });
    eq(up.moved, true, "moved back");
    eq((await order()).join(), base.join(), "back where it started");
    const last = base[base.length - 1];
    eq((await moveProduct(ownerCtx(), { productId: last, direction: "down" })).moved, false, "last cannot go down");
    eq((await moveProduct(ownerCtx(), { productId: base[0], direction: "up" })).moved, false, "first cannot go up");
    await expectCode(moveProduct(ownerCtx(), { productId: x3.id, direction: "sideways" }), "INVALID", "bad direction");
    await expectCode(moveProduct(ownerCtx(), { productId: "nope", direction: "up" }), "NOT_FOUND", "unknown product");
    // two people pressing at once: still a permutation with unique positions
    await Promise.all([moveProduct(ownerCtx(), { productId: x1.id, direction: "down" }), moveProduct(ownerCtx(), { productId: x2.id, direction: "down" }), moveProduct(ownerCtx(), { productId: x3.id, direction: "up" })]);
    assert(await dense(locB.id), "dense after concurrent moves");
    eq((await order()).slice().sort().join(), base.slice().sort().join(), "same products, none lost");
    const log = await audits(x1.id);
    assert(log.some((l) => l.action === "product.reorder"), "reorder is audited");
  });

  check("db: the products list is grouped by location in shop order and keeps inactive products in place", async () => {
    const inactive = await mkProduct({ locationId: locA.id, active: false });
    const groups = await loadProductList(db, store.id);
    const idx = (name: string) => groups.findIndex((g) => g.locationName === name);
    assert(idx("zz-adm-A") > 0 && idx("zz-adm-A") < idx("zz-adm-B"), "locations in shop order, test ones last");
    const g = groups[idx("zz-adm-A")];
    assert(g.products.some((p) => p.id === inactive.id && p.active === false), "inactive product still listed");
    assert(groups.some((x) => x.locationName === "zz-adm-Off" && !x.locationActive), "inactive location still listed");
  });

  check("db: Add location appends, makes a unique slug, refuses a name that is taken (any case) and writes an audit row", async () => {
    const r = await places.createLocationRecord(ownerCtx(), { form: { name: "zz-adm-Loc One", nameEs: "", active: true } });
    const row = await db.location.findUniqueOrThrow({ where: { id: r.id } });
    eq(row.slug, "zz-adm-loc-one", "slug");
    assert(row.sortOrder > 9003, "appended after every other location");
    const again = await expectCode(places.createLocationRecord(ownerCtx(), { form: { name: "ZZ-ADM-LOC ONE" } }), "INVALID", "same name, other case");
    eq(((again as ActionError).issues ?? [])[0]?.code, "NAME_TAKEN", "says the name is taken");
    const second = await places.createLocationRecord(ownerCtx(), { form: { name: "zz-adm-Loc  One!" } });
    eq((await db.location.findUniqueOrThrow({ where: { id: second.id } })).slug, "zz-adm-loc-one-2", "second slug gets -2");
    await expectCode(places.createLocationRecord(ownerCtx(), { form: { name: "" } }), "INVALID", "blank name");
    const [log] = await audits(r.id).then(() => db.auditLog.findMany({ where: { entityType: "Location", entityId: r.id } }));
    eq(log.action, "location.create", "audit action");
    const parallel = await Promise.all([1, 2, 3].map((n) => places.createLocationRecord(ownerCtx(), { form: { name: `zz-adm-Par ${n}` } }).then(() => "ok", () => "fail")));
    eq(parallel.filter((x) => x === "ok").length, 3, "three adds at once all succeed");
    const orders = (await db.location.findMany({ where: { name: { startsWith: "zz-adm-" } }, select: { sortOrder: true } })).map((l) => l.sortOrder);
    eq(new Set(orders).size, orders.length, "no two test locations share a position");
  });

  check("db: renaming a location keeps its slug; no-op saves write nothing; a stale version is a CONFLICT", async () => {
    const created = await places.createLocationRecord(ownerCtx(), { form: { name: "zz-adm-Rename Me" } });
    const row0 = await db.location.findUniqueOrThrow({ where: { id: created.id } });
    const r1 = await places.updateLocationRecord(ownerCtx(), { locationId: created.id, version: row0.updatedAt.toISOString(), form: { name: "zz-adm-Renamed", nameEs: "Renombrada", active: true } });
    assert(r1.changed, "changed");
    const row1 = await db.location.findUniqueOrThrow({ where: { id: created.id } });
    eq(row1.slug, row0.slug, "slug unchanged by a rename");
    eq(row1.nameEs, "Renombrada", "Spanish name saved");
    const r2 = await places.updateLocationRecord(ownerCtx(), { locationId: created.id, version: r1.version, form: { name: "zz-adm-Renamed", nameEs: "Renombrada", active: true } });
    eq(r2.changed, false, "same values");
    await expectCode(places.updateLocationRecord(ownerCtx(), { locationId: created.id, version: row0.updatedAt.toISOString(), form: { name: "zz-adm-Late" } }), "CONFLICT", "stale version");
    await expectCode(places.updateLocationRecord(ownerCtx(), { locationId: created.id, version: r1.version, form: { name: "zz-adm-A" } }), "INVALID", "name of another location");
    await expectCode(places.updateLocationRecord(ownerCtx(), { locationId: "nope", version: r1.version, form: { name: "x" } }), "NOT_FOUND", "unknown");
    const logs = await db.auditLog.findMany({ where: { entityType: "Location", entityId: created.id }, orderBy: { createdAt: "asc" } });
    eq(logs.map((l) => l.action).join(), "location.create,location.update", "one row per real change");
    eq((logs[1].before as { name: string }).name, "zz-adm-Rename Me", "before");
    eq((logs[1].after as { name: string }).name, "zz-adm-Renamed", "after");
  });

  check("db: a location with products in use cannot be switched off; once they are off it can, and back on", async () => {
    const loc = await places.createLocationRecord(ownerCtx(), { form: { name: "zz-adm-Busy" } });
    const p = await mkProduct({ locationId: loc.id });
    const form = (active: boolean) => ({ name: "zz-adm-Busy", nameEs: "", active });
    let v = (await db.location.findUniqueOrThrow({ where: { id: loc.id } })).updatedAt.toISOString();
    const err = await expectCode(places.updateLocationRecord(ownerCtx(), { locationId: loc.id, version: v, form: form(false) }), "INVALID", "products in use");
    eq(((err as ActionError).issues ?? [])[0]?.code, "LOCATION_HAS_PRODUCTS", "says why");
    eq((await db.location.findUniqueOrThrow({ where: { id: loc.id } })).active, true, "still on");
    await db.product.update({ where: { id: p.id }, data: { active: false } });
    const off = await places.updateLocationRecord(ownerCtx(), { locationId: loc.id, version: v, form: form(false) });
    eq((await db.location.findUniqueOrThrow({ where: { id: loc.id } })).active, false, "switched off");
    const on = await places.updateLocationRecord(ownerCtx(), { locationId: loc.id, version: off.version, form: form(true) });
    eq((await db.location.findUniqueOrThrow({ where: { id: loc.id } })).active, true, "back on");
    void on; void v;
    const logs = await db.auditLog.findMany({ where: { entityType: "Location", entityId: loc.id }, orderBy: { createdAt: "asc" } });
    eq(logs.map((l) => l.action).join(), "location.create,location.deactivate,location.update", "deactivation has its own audit action");
  });

  check("db: reordering locations swaps neighbours, stops at the ends, keeps positions unique and never bumps versions", async () => {
    const l1 = await places.createLocationRecord(ownerCtx(), { form: { name: "zz-adm-Order 1" } });
    const l2 = await places.createLocationRecord(ownerCtx(), { form: { name: "zz-adm-Order 2" } });
    const l3 = await places.createLocationRecord(ownerCtx(), { form: { name: "zz-adm-Order 3" } });
    const order = async () => (await db.location.findMany({ where: { id: { in: [l1.id, l2.id, l3.id] } }, orderBy: { sortOrder: "asc" }, select: { id: true } })).map((r) => r.id);
    eq((await order()).join(), [l1.id, l2.id, l3.id].join(), "created in order");
    const v0 = (await db.location.findUniqueOrThrow({ where: { id: l2.id } })).updatedAt.getTime();
    eq((await places.moveLocationRecord(ownerCtx(), { locationId: l1.id, direction: "down" })).moved, true, "moved");
    eq((await order()).join(), [l2.id, l1.id, l3.id].join(), "l1 went down one");
    eq((await db.location.findUniqueOrThrow({ where: { id: l2.id } })).updatedAt.getTime(), v0, "no version bump");
    await places.moveLocationRecord(ownerCtx(), { locationId: l1.id, direction: "up" });
    eq((await order()).join(), [l1.id, l2.id, l3.id].join(), "and back");
    const before = (await db.location.findMany({ select: { sortOrder: true } })).map((l) => l.sortOrder).sort((a, b) => a - b).join();
    await Promise.all([places.moveLocationRecord(ownerCtx(), { locationId: l1.id, direction: "down" }), places.moveLocationRecord(ownerCtx(), { locationId: l2.id, direction: "down" }), places.moveLocationRecord(ownerCtx(), { locationId: l3.id, direction: "up" })]);
    const after = (await db.location.findMany({ select: { sortOrder: true } })).map((l) => l.sortOrder).sort((a, b) => a - b).join();
    eq(after, before, "same set of positions after concurrent moves (none lost or duplicated)");
    const first = (await db.location.findFirstOrThrow({ where: { storeId: store.id }, orderBy: { sortOrder: "asc" } })).id;
    eq((await places.moveLocationRecord(ownerCtx(), { locationId: first, direction: "up" })).moved, false, "the first location cannot go up");
    await expectCode(places.moveLocationRecord(ownerCtx(), { locationId: l1.id, direction: "left" }), "INVALID", "bad direction");
    await expectCode(places.moveLocationRecord(ownerCtx(), { locationId: "nope", direction: "up" }), "NOT_FOUND", "unknown");
    const list = await places.loadLocationList(db, store.id);
    assert(list.findIndex((x) => x.id === l1.id) < list.length, "listed");
    eq(list[0].id, first, "list is in shop order");
  });

  check("db: suppliers - add, unique name (any case), kind, edit, audit", async () => {
    const r = await places.createSupplierRecord(ownerCtx(), { form: { name: "zz-adm-Sup One", kind: "ONLINE", notes: "net 30", active: true } });
    const row = await db.supplier.findUniqueOrThrow({ where: { id: r.id } });
    eq(row.kind, "ONLINE", "kind");
    eq(row.notes, "net 30", "notes");
    const dup = await expectCode(places.createSupplierRecord(ownerCtx(), { form: { name: "ZZ-ADM-SUP ONE", kind: "ONLINE" } }), "INVALID", "same name other case");
    eq(((dup as ActionError).issues ?? [])[0]?.code, "NAME_TAKEN", "name taken");
    await expectCode(places.createSupplierRecord(ownerCtx(), { form: { name: "zz-adm-Sup Bad", kind: "TRUCK" } }), "INVALID", "bad kind");
    const e1 = await places.updateSupplierRecord(ownerCtx(), { supplierId: r.id, version: r.version, form: { name: "zz-adm-Sup One", kind: "DELIVERY", notes: "", active: true } });
    assert(e1.changed, "changed");
    const after = await db.supplier.findUniqueOrThrow({ where: { id: r.id } });
    eq(after.kind, "DELIVERY", "kind updated");
    eq(after.notes, null, "blank notes become null");
    const e2 = await places.updateSupplierRecord(ownerCtx(), { supplierId: r.id, version: e1.version, form: { name: "zz-adm-Sup One", kind: "DELIVERY", notes: "", active: true } });
    eq(e2.changed, false, "no-op");
    await expectCode(places.updateSupplierRecord(ownerCtx(), { supplierId: r.id, version: r.version, form: { name: "zz-adm-Sup One", kind: "ONLINE" } }), "CONFLICT", "stale");
    const other = await places.createSupplierRecord(ownerCtx(), { form: { name: "zz-adm-Sup Two", kind: "IN_STORE" } });
    await expectCode(places.updateSupplierRecord(ownerCtx(), { supplierId: other.id, version: other.version, form: { name: "zz-adm-sup one", kind: "IN_STORE" } }), "INVALID", "rename onto another");
    const logs = await db.auditLog.findMany({ where: { entityType: "Supplier", entityId: r.id }, orderBy: { createdAt: "asc" } });
    eq(logs.map((l) => l.action).join(), "supplier.create,supplier.update", "audit rows");
    const list = await places.loadSupplierList(db, store.id);
    assert(list.some((x) => x.id === r.id && x.kind === "DELIVERY"), "listed with its kind");
  });

  check("db: a supplier that active products buy primarily from cannot be switched off; alternates and inactive products do not block", async () => {
    const sup = await places.createSupplierRecord(ownerCtx(), { form: { name: "zz-adm-Sup Busy", kind: "IN_STORE" } });
    const prod = await mkProduct({ suppliers: [{ supplierId: sup.id, isPrimary: true }] });
    const form = (active: boolean) => ({ name: "zz-adm-Sup Busy", kind: "IN_STORE", notes: "", active });
    const err = await expectCode(places.updateSupplierRecord(ownerCtx(), { supplierId: sup.id, version: sup.version, form: form(false) }), "INVALID", "primary supplier of an active product");
    eq(((err as ActionError).issues ?? [])[0]?.code, "SUPPLIER_IN_USE", "says why");
    const listed = (await places.loadSupplierList(db, store.id)).find((x) => x.id === sup.id);
    eq(listed?.primaryProducts, 1, "counted as primary for one product");
    await db.productSupplier.update({ where: { productId_supplierId: { productId: prod.id, supplierId: sup.id } }, data: { isPrimary: false } });
    const off = await places.updateSupplierRecord(ownerCtx(), { supplierId: sup.id, version: sup.version, form: form(false) });
    eq((await db.supplier.findUniqueOrThrow({ where: { id: sup.id } })).active, false, "alternates do not block");
    await db.productSupplier.update({ where: { productId_supplierId: { productId: prod.id, supplierId: sup.id } }, data: { isPrimary: true } });
    await db.product.update({ where: { id: prod.id }, data: { active: false } });
    const on = await places.updateSupplierRecord(ownerCtx(), { supplierId: sup.id, version: off.version, form: form(true) });
    await places.updateSupplierRecord(ownerCtx(), { supplierId: sup.id, version: on.version, form: form(false) });
    eq((await db.supplier.findUniqueOrThrow({ where: { id: sup.id } })).active, false, "an inactive product does not block");
    const logs = await db.auditLog.findMany({ where: { entityType: "Supplier", entityId: sup.id }, orderBy: { createdAt: "asc" } });
    eq(logs.map((l) => l.action).join(), "supplier.create,supplier.deactivate,supplier.update,supplier.deactivate", "audit actions");
  });

  check("db: STAFF is refused by the location and supplier actions", async () => {
    const out = await runAdmin({ ...user("STAFF"), id: owner.id, storeId: store.id }, "MANAGER", (ctx, a: { form: unknown }) => places.createLocationRecord(ctx, a), { form: { name: "zz-adm-Hack" } }, db);
    assert(!out.ok && out.code === "FORBIDDEN", "refused");
    eq(await db.location.count({ where: { name: "zz-adm-Hack" } }), 0, "nothing written");
  });

  // ---- users: the accounts that ACT are persistent and inactive (audit rows point at them and cannot be deleted) ----
  const STAFF_PIN = "7391";
  const MGR_PIN = "739150";
  const staffHash = await hashPin(STAFF_PIN);
  const mgrHash = await hashPin(MGR_PIN);
  const actorRow = async (tag: string, role: "STAFF" | "MANAGER" | "OWNER") => {
    const name = `zz-adm-actor-${tag}`;
    const data = { role, active: false, pinHash: role === "STAFF" ? staffHash : mgrHash, pinAttempts: 0, pinLockedUntil: null, pinLastFailedAt: null };
    const found = await db.user.findFirst({ where: { storeId: store.id, name } });
    const row = found ? await db.user.update({ where: { id: found.id }, data }) : await db.user.create({ data: { storeId: store.id, name, ...data } });
    await db.session.deleteMany({ where: { userId: row.id } });
    await db.device.deleteMany({ where: { userId: row.id } });
    return row;
  };
  const actorOwner = await actorRow("owner", "OWNER");
  const actorOwner2 = await actorRow("owner2", "OWNER");
  const actorMgr = await actorRow("manager", "MANAGER");
  const actorSelfMgr = await actorRow("self-manager", "MANAGER");
  const actorSelfStaff = await actorRow("self-staff", "STAFF");
  const ctxOf = (row: { id: string; role: "STAFF" | "MANAGER" | "OWNER" }, sessionId = "s-test"): AdminContext => ({
    user: { ...user(row.role), id: row.id, storeId: store.id, sessionId },
    actor: { id: row.id, storeId: store.id, role: row.role },
    db,
    now: new Date(),
  });
  let tseq = 0;
  /** A target user that never acts (so it can be deleted again). */
  const mkTarget = async (role: "STAFF" | "MANAGER" | "OWNER", over: Record<string, unknown> = {}) =>
    db.user.create({ data: { storeId: store.id, name: `zz-adm-t-${stamp}-${tseq++}`, role, pinHash: role === "STAFF" ? staffHash : mgrHash, ...over } });
  const addSession = async (userId: string, role: "STAFF" | "MANAGER" | "OWNER") => {
    const device = await db.device.create({ data: { userId, deviceIdHash: `zz-adm-dev-${stamp}-${tseq++}` } });
    const sess = await createSession(db, { userId, deviceId: device.id, role });
    return { device, ...sess };
  };
  const userAudit = (id: string) => db.auditLog.findMany({ where: { entityType: "User", entityId: id }, orderBy: { createdAt: "asc" } });
  const userForm = (over: Record<string, unknown> = {}) => ({ name: "", role: "STAFF", locale: "en", active: true, pin: "", ...over });
  const forbidden = async (promise: Promise<unknown>, label: string) => {
    try {
      await promise;
    } catch (e) {
      if (e instanceof ForbiddenError) return;
      throw new Error(`${label}: expected ForbiddenError, got ${String(e)}`);
    }
    throw new Error(`${label}: expected ForbiddenError, but it succeeded`);
  };

  check("db: adding a person hashes the PIN, never logs it, and follows who may add whom", async () => {
    const name = `zz-adm-t-${stamp}-add`;
    const r = await usersLib.createUserRecord(ctxOf(actorOwner), { form: userForm({ name, pin: STAFF_PIN, locale: "es" }) });
    const row = await db.user.findUniqueOrThrow({ where: { id: r.id } });
    assert(row.pinHash.startsWith("$2") && row.pinHash !== STAFF_PIN, "stored as a bcrypt hash");
    assert(await verifyPinHash(STAFF_PIN, row.pinHash), "the PIN verifies");
    eq(row.locale, "es", "language");
    eq(row.active, true, "active");
    const [log] = await userAudit(r.id);
    eq(log.action, "user.create", "audit action");
    const dump = JSON.stringify(log);
    assert(!dump.includes(STAFF_PIN) && !dump.includes("$2") && !dump.includes("pinHash"), "the audit row holds no PIN or hash");
    await expectCode(usersLib.createUserRecord(ctxOf(actorOwner), { form: userForm({ name: name.toUpperCase(), pin: STAFF_PIN }) }), "INVALID", "name taken any case");
    for (const [pin, role, code] of [["1234", "STAFF", "PIN_SEQUENCE"], ["1111", "STAFF", "PIN_ALL_SAME"], ["12", "STAFF", "PIN_WRONG_LENGTH"], ["73915", "STAFF", "PIN_WRONG_LENGTH"], ["7391", "MANAGER", "PIN_WRONG_LENGTH"], ["", "STAFF", "PIN_WRONG_LENGTH"]] as const) {
      const e = await expectCode(usersLib.createUserRecord(ctxOf(actorOwner), { form: userForm({ name: `zz-adm-t-${stamp}-bad`, role, pin }) }), "INVALID", `PIN ${pin}`);
      eq(((e as ActionError).issues ?? [])[0]?.code, code, `PIN "${pin}" for ${role}`);
    }
    eq(await db.user.count({ where: { name: `zz-adm-t-${stamp}-bad` } }), 0, "nothing written for bad PINs");
    const mgrAdds = await usersLib.createUserRecord(ctxOf(actorMgr), { form: userForm({ name: `zz-adm-t-${stamp}-bymgr`, pin: STAFF_PIN }) });
    assert(!!mgrAdds.id, "a manager may add STAFF");
    await forbidden(usersLib.createUserRecord(ctxOf(actorMgr), { form: userForm({ name: `zz-adm-t-${stamp}-m2`, role: "MANAGER", pin: MGR_PIN }) }), "manager adds a manager");
    await forbidden(usersLib.createUserRecord(ctxOf(actorMgr), { form: userForm({ name: `zz-adm-t-${stamp}-o2`, role: "OWNER", pin: MGR_PIN }) }), "manager adds an owner");
    eq(await db.user.count({ where: { name: { in: [`zz-adm-t-${stamp}-m2`, `zz-adm-t-${stamp}-o2`] } } }), 0, "refused adds wrote nothing");
    const ownerAdds = await usersLib.createUserRecord(ctxOf(actorOwner), { form: userForm({ name: `zz-adm-t-${stamp}-mg`, role: "MANAGER", pin: MGR_PIN }) });
    eq((await db.user.findUniqueOrThrow({ where: { id: ownerAdds.id } })).role, "MANAGER", "an owner may add a manager");
  });

  check("db: who may edit whom, renames, no-op and stale saves", async () => {
    const staff = await mkTarget("STAFF");
    const mgr = await mkTarget("MANAGER");
    const own = await mkTarget("OWNER");
    const ver = async (id: string) => (await db.user.findUniqueOrThrow({ where: { id } })).updatedAt.toISOString();
    const edit = async (ctx: AdminContext, id: string, over: Record<string, unknown>) => {
      const row = await db.user.findUniqueOrThrow({ where: { id } });
      return usersLib.updateUserRecord(ctx, { userId: id, version: await ver(id), form: userForm({ name: row.name, role: row.role, locale: row.locale, active: row.active, ...over }) });
    };
    const r = await edit(ctxOf(actorMgr), staff.id, { name: `zz-adm-t-${stamp}-renamed`, locale: "es" });
    assert(r.changed, "a manager edits STAFF");
    eq((await db.user.findUniqueOrThrow({ where: { id: staff.id } })).locale, "es", "language saved");
    eq((await edit(ctxOf(actorMgr), staff.id, {})).changed, false, "same values: no change");
    await forbidden(edit(ctxOf(actorMgr), mgr.id, { locale: "es" }), "manager edits a manager");
    await forbidden(edit(ctxOf(actorMgr), own.id, { locale: "es" }), "manager edits an owner");
    assert((await edit(ctxOf(actorOwner), mgr.id, { locale: "es" })).changed, "an owner edits a manager");
    const stale = await ver(staff.id);
    await edit(ctxOf(actorOwner), staff.id, { locale: "en" });
    await expectCode(usersLib.updateUserRecord(ctxOf(actorOwner), { userId: staff.id, version: stale, form: userForm({ name: "zz-adm-t-late", role: "STAFF" }) }), "CONFLICT", "stale version");
    const taken = await expectCode(edit(ctxOf(actorOwner), staff.id, { name: mgr.name.toUpperCase() }), "INVALID", "name of someone else");
    eq(((taken as ActionError).issues ?? [])[0]?.code, "NAME_TAKEN", "name taken");
    await expectCode(usersLib.updateUserRecord(ctxOf(actorOwner), { userId: "nope", version: new Date().toISOString(), form: userForm({ name: "x" }) }), "NOT_FOUND", "unknown user");
    const logs = await userAudit(staff.id);
    eq(logs.map((l) => l.action).join(), "user.update,user.update", "one audit row per real change");
    eq((logs[0].before as { locale: string }).locale, "en", "before");
    eq((logs[0].after as { locale: string }).locale, "es", "after");
  });

  check("db: only an owner changes roles; a role change that changes PIN length needs a new PIN and signs the person out", async () => {
    const staff = await mkTarget("STAFF");
    const sess = await addSession(staff.id, "STAFF");
    const ver = async () => (await db.user.findUniqueOrThrow({ where: { id: staff.id } })).updatedAt.toISOString();
    const base = { name: staff.name, locale: "en", active: true };
    const e1 = await expectCode(usersLib.updateUserRecord(ctxOf(actorMgr), { userId: staff.id, version: await ver(), form: userForm({ ...base, role: "MANAGER", pin: MGR_PIN }) }), "INVALID", "manager changes a role");
    eq(((e1 as ActionError).issues ?? [])[0]?.code, "ROLE_NOT_ALLOWED", "owner only");
    const e2 = await expectCode(usersLib.updateUserRecord(ctxOf(actorOwner), { userId: staff.id, version: await ver(), form: userForm({ ...base, role: "MANAGER" }) }), "INVALID", "no PIN");
    eq(((e2 as ActionError).issues ?? [])[0]?.code, "ROLE_CHANGE_NEEDS_PIN", "needs a 6-digit PIN");
    const e3 = await expectCode(usersLib.updateUserRecord(ctxOf(actorOwner), { userId: staff.id, version: await ver(), form: userForm({ ...base, role: "MANAGER", pin: "7391" }) }), "INVALID", "4-digit PIN for a manager");
    eq(((e3 as ActionError).issues ?? [])[0]?.code, "PIN_WRONG_LENGTH", "wrong length");
    eq((await db.user.findUniqueOrThrow({ where: { id: staff.id } })).role, "STAFF", "refused changes wrote nothing");
    await usersLib.updateUserRecord(ctxOf(actorOwner), { userId: staff.id, version: await ver(), form: userForm({ ...base, role: "MANAGER", pin: MGR_PIN }) });
    const after = await db.user.findUniqueOrThrow({ where: { id: staff.id } });
    eq(after.role, "MANAGER", "role changed");
    assert(await verifyPinHash(MGR_PIN, after.pinHash), "the new PIN works");
    assert((await db.session.findUniqueOrThrow({ where: { id: sess.sessionId } })).revokedAt !== null, "session revoked");
    assert((await db.device.findUniqueOrThrow({ where: { id: sess.device.id } })).revokedAt !== null, "phone binding revoked");
    const [, log] = await userAudit(staff.id).then((l) => [null, l.at(-1)] as const);
    eq(log?.action, "user.role.change", "audit action");
    // 6 -> 6 digits needs no PIN, and a PIN sent anyway is ignored
    await usersLib.updateUserRecord(ctxOf(actorOwner), { userId: staff.id, version: await ver(), form: userForm({ ...base, role: "OWNER", pin: "" }) });
    eq((await db.user.findUniqueOrThrow({ where: { id: staff.id } })).role, "OWNER", "manager -> owner without a new PIN");
    assert(await verifyPinHash(MGR_PIN, (await db.user.findUniqueOrThrow({ where: { id: staff.id } })).pinHash), "PIN untouched");
  });

  check("db: nobody switches themselves off or changes their own role, and the last active owner stays", async () => {
    await db.user.update({ where: { id: actorSelfMgr.id }, data: { active: true } }); // switched back off below
    const selfCtx = ctxOf(actorSelfMgr);
    const selfVer = async () => (await db.user.findUniqueOrThrow({ where: { id: actorSelfMgr.id } })).updatedAt.toISOString();
    const own = { name: actorSelfMgr.name, locale: "en" };
    const e1 = await expectCode(usersLib.updateUserRecord(selfCtx, { userId: actorSelfMgr.id, version: await selfVer(), form: userForm({ ...own, role: "MANAGER", active: false }) }), "INVALID", "deactivate self");
    eq(((e1 as ActionError).issues ?? [])[0]?.code, "SELF_PROTECTED", "self protected");
    eq((await db.user.findUniqueOrThrow({ where: { id: actorSelfMgr.id } })).active, true, "still active");
    const ownerSelf = ctxOf(actorOwner);
    const e2 = await expectCode(usersLib.updateUserRecord(ownerSelf, { userId: actorOwner.id, version: (await db.user.findUniqueOrThrow({ where: { id: actorOwner.id } })).updatedAt.toISOString(), form: userForm({ name: actorOwner.name, role: "MANAGER", pin: MGR_PIN }) }), "INVALID", "owner demotes self");
    eq(((e2 as ActionError).issues ?? [])[0]?.code, "SELF_PROTECTED", "own role protected");
    assert((await usersLib.updateUserRecord(selfCtx, { userId: actorSelfMgr.id, version: await selfVer(), form: userForm({ ...own, role: "MANAGER", locale: "es" }) })).changed, "your own name and language are yours to change");
    await usersLib.updateUserRecord(selfCtx, { userId: actorSelfMgr.id, version: await selfVer(), form: userForm({ ...own, role: "MANAGER", locale: "en" }) });
    await db.user.update({ where: { id: actorSelfMgr.id }, data: { active: false } });

    // Last active owner: park Gabe for a moment so only `sole` is an active owner (restored in the finally).
    const sole = await mkTarget("OWNER");
    const parked = (await db.user.findMany({ where: { storeId: store.id, role: "OWNER", active: true, id: { not: sole.id } }, select: { id: true } })).map((u) => u.id);
    await db.user.updateMany({ where: { id: { in: parked } }, data: { active: false } });
    try {
      const soleVer = async () => (await db.user.findUniqueOrThrow({ where: { id: sole.id } })).updatedAt.toISOString();
      const a = await expectCode(usersLib.updateUserRecord(ctxOf(actorOwner2), { userId: sole.id, version: await soleVer(), form: userForm({ name: sole.name, role: "OWNER", active: false }) }), "INVALID", "deactivate the last owner");
      eq(((a as ActionError).issues ?? [])[0]?.code, "LAST_OWNER", "last owner (deactivate)");
      const b = await expectCode(usersLib.updateUserRecord(ctxOf(actorOwner2), { userId: sole.id, version: await soleVer(), form: userForm({ name: sole.name, role: "MANAGER", pin: MGR_PIN }) }), "INVALID", "demote the last owner");
      eq(((b as ActionError).issues ?? [])[0]?.code, "LAST_OWNER", "last owner (demote)");
      eq((await db.user.findUniqueOrThrow({ where: { id: sole.id } })).active, true, "still active");
      await db.user.update({ where: { id: owner.id }, data: { active: true } });
      assert((await usersLib.updateUserRecord(ctxOf(actorOwner2), { userId: sole.id, version: await soleVer(), form: userForm({ name: sole.name, role: "OWNER", active: false }) })).changed, "with another active owner it is allowed");
    } finally {
      await db.user.updateMany({ where: { id: { in: parked } }, data: { active: true } }); // exactly the ones parked above
    }
    eq((await db.user.findUniqueOrThrow({ where: { id: owner.id } })).active, true, "the real owner is active again");
  });

  check("db: deactivating signs a person out at once; reactivating brings them back; both are audited", async () => {
    const staff = await mkTarget("STAFF");
    const sess = await addSession(staff.id, "STAFF");
    const ver = async () => (await db.user.findUniqueOrThrow({ where: { id: staff.id } })).updatedAt.toISOString();
    const base = { name: staff.name, role: "STAFF", locale: "en" };
    await usersLib.updateUserRecord(ctxOf(actorMgr), { userId: staff.id, version: await ver(), form: userForm({ ...base, active: false }) });
    const off = await db.user.findUniqueOrThrow({ where: { id: staff.id } });
    eq(off.active, false, "inactive");
    assert(off.deactivatedAt !== null, "deactivatedAt set");
    assert((await db.session.findUniqueOrThrow({ where: { id: sess.sessionId } })).revokedAt !== null, "session revoked");
    assert((await db.device.findUniqueOrThrow({ where: { id: sess.device.id } })).revokedAt === null, "the phone stays bound");
    await usersLib.updateUserRecord(ctxOf(actorMgr), { userId: staff.id, version: await ver(), form: userForm({ ...base, active: true }) });
    const on = await db.user.findUniqueOrThrow({ where: { id: staff.id } });
    eq(on.active, true, "active again");
    eq(on.deactivatedAt, null, "deactivatedAt cleared");
    eq((await userAudit(staff.id)).map((l) => l.action).join(), "user.deactivate,user.reactivate", "audit actions");
  });

  check("db: set a PIN for someone else - format by their role, signs them out, resets the lockout, never your own, never in the log", async () => {
    const staff = await mkTarget("STAFF", { pinAttempts: 3, pinLockedUntil: new Date(Date.now() + 600_000), pinLastFailedAt: new Date() });
    const sess = await addSession(staff.id, "STAFF");
    const e = await expectCode(usersLib.setUserPinRecord(ctxOf(actorMgr), { userId: staff.id, pin: "739150" }), "INVALID", "6 digits for STAFF");
    eq(((e as ActionError).issues ?? [])[0]?.code, "PIN_WRONG_LENGTH", "STAFF PINs are 4 digits");
    await expectCode(usersLib.setUserPinRecord(ctxOf(actorMgr), { userId: staff.id, pin: "4321" }), "INVALID", "a run");
    const r = await usersLib.setUserPinRecord(ctxOf(actorMgr), { userId: staff.id, pin: "5286" });
    eq(r.sessionsRevoked, 1, "one session ended");
    const row = await db.user.findUniqueOrThrow({ where: { id: staff.id } });
    assert(await verifyPinHash("5286", row.pinHash), "the new PIN works");
    eq(row.pinAttempts, 0, "attempts reset");
    eq(row.pinLockedUntil, null, "unlocked");
    assert((await db.session.findUniqueOrThrow({ where: { id: sess.sessionId } })).revokedAt !== null, "signed out");
    const dump = JSON.stringify(await userAudit(staff.id));
    assert(!dump.includes("5286") && !dump.includes("$2"), "no PIN or hash in the audit log");
    eq((await userAudit(staff.id)).at(-1)?.action, "user.pin.set", "audit action");
    const own = await expectCode(usersLib.setUserPinRecord(ctxOf(actorMgr), { userId: actorMgr.id, pin: "739150" }), "INVALID", "your own PIN");
    eq(((own as ActionError).issues ?? [])[0]?.code, "SELF_PROTECTED", "use Change my PIN");
    const mgr = await mkTarget("MANAGER");
    await forbidden(usersLib.setUserPinRecord(ctxOf(actorMgr), { userId: mgr.id, pin: "739150" }), "manager sets a manager's PIN");
    assert((await usersLib.setUserPinRecord(ctxOf(actorOwner), { userId: mgr.id, pin: "528614" })).sessionsRevoked >= 0, "an owner may");
    await expectCode(usersLib.setUserPinRecord(ctxOf(actorOwner), { userId: "nope", pin: "528614" }), "NOT_FOUND", "unknown");
  });

  check("db: unlock and reset phones follow the same rules, and you cannot reset your own phones", async () => {
    const staff = await mkTarget("STAFF", { pinAttempts: 4, pinLockedUntil: new Date(Date.now() + 600_000) });
    await usersLib.unlockUserRecord(ctxOf(actorMgr), { userId: staff.id });
    const row = await db.user.findUniqueOrThrow({ where: { id: staff.id } });
    assert(row.pinLockedUntil === null && row.pinAttempts === 0, "unlocked");
    const mgr = await mkTarget("MANAGER", { pinLockedUntil: new Date(Date.now() + 600_000) });
    await forbidden(usersLib.unlockUserRecord(ctxOf(actorMgr), { userId: mgr.id }), "manager unlocks a manager");
    await usersLib.unlockUserRecord(ctxOf(actorOwner), { userId: mgr.id });
    const sess = await addSession(staff.id, "STAFF");
    const r = await usersLib.resetPhonesRecord(ctxOf(actorMgr), { userId: staff.id });
    eq(r.devicesRevoked, 1, "phone released");
    eq(r.sessionsRevoked, 1, "signed out");
    assert((await db.device.findUniqueOrThrow({ where: { id: sess.device.id } })).revokedAt !== null, "device revoked");
    await forbidden(usersLib.resetPhonesRecord(ctxOf(actorMgr), { userId: mgr.id }), "manager resets a manager");
    const self = await expectCode(usersLib.resetPhonesRecord(ctxOf(actorMgr), { userId: actorMgr.id }), "INVALID", "reset own phones");
    eq(((self as ActionError).issues ?? [])[0]?.code, "SELF_PROTECTED", "own phones protected");
    eq((await userAudit(staff.id)).map((l) => l.action).join(), "user.unlock,device.reset", "audit rows");
    const detail = await usersLib.loadUserDetail(db, store.id, staff.id);
    eq(detail?.devices.length, 0, "no live phones listed after a reset");
  });

  check("db: Change my PIN checks the current PIN first, counts wrong ones toward the lockout, and keeps this session", async () => {
    const mine = actorSelfStaff;
    await db.user.update({ where: { id: mine.id }, data: { active: true } }); // an inactive account cannot change its PIN; switched off again below
    const here = await addSession(mine.id, "STAFF");
    const other = await addSession(mine.id, "STAFF");
    // createSession revokes older sessions on the SAME device only; these are on different devices
    const ctx = ctxOf({ id: mine.id, role: "STAFF" }, here.sessionId);
    const issue = async (a: { currentPin: string; newPin: string; confirmPin: string }) => {
      const e = await expectCode(usersLib.changeMyPinRecord(ctx, a), "INVALID", JSON.stringify(a));
      return ((e as ActionError).issues ?? []).map((i) => i.code).join();
    };
    const attempts = async () => (await db.user.findUniqueOrThrow({ where: { id: mine.id } })).pinAttempts;
    // format problems never reach the lockout counter
    eq(await issue({ currentPin: STAFF_PIN, newPin: "1234", confirmPin: "1234" }), "PIN_SEQUENCE", "a run");
    eq(await issue({ currentPin: STAFF_PIN, newPin: "5286", confirmPin: "5287" }), "PIN_MISMATCH", "mismatch");
    eq(await issue({ currentPin: STAFF_PIN, newPin: STAFF_PIN, confirmPin: STAFF_PIN }), "PIN_SAME_AS_OLD", "same as old");
    eq(await issue({ currentPin: "", newPin: "5286", confirmPin: "5286" }), "CURRENT_PIN_WRONG", "no current PIN");
    eq(await attempts(), 0, "format mistakes did not count");
    // a wrong current PIN counts
    eq(await issue({ currentPin: "0000", newPin: "5286", confirmPin: "5286" }), "CURRENT_PIN_WRONG", "wrong current");
    eq(await attempts(), 1, "one wrong attempt counted");
    for (let i = 0; i < 3; i += 1) await issue({ currentPin: "0000", newPin: "5286", confirmPin: "5286" });
    eq(await issue({ currentPin: "0000", newPin: "5286", confirmPin: "5286" }), "ACCOUNT_LOCKED", "the 5th wrong PIN locks the account");
    eq(await issue({ currentPin: STAFF_PIN, newPin: "5286", confirmPin: "5286" }), "ACCOUNT_LOCKED", "even the right PIN is refused while locked");
    assert((await db.user.findUniqueOrThrow({ where: { id: mine.id } })).pinLockedUntil !== null, "locked in the database");
    assert(await verifyPinHash(STAFF_PIN, (await db.user.findUniqueOrThrow({ where: { id: mine.id } })).pinHash), "PIN unchanged by refused attempts");
    // unlock, then the real change
    await usersLib.unlockUserRecord(ctxOf(actorMgr), { userId: mine.id });
    const r = await usersLib.changeMyPinRecord(ctx, { currentPin: STAFF_PIN, newPin: "5286", confirmPin: "5286" });
    eq(r.sessionsRevoked, 1, "the other phone's session ended");
    const row = await db.user.findUniqueOrThrow({ where: { id: mine.id } });
    assert(await verifyPinHash("5286", row.pinHash), "new PIN works");
    assert(!(await verifyPinHash(STAFF_PIN, row.pinHash)), "old PIN no longer works");
    eq(row.pinAttempts, 0, "counters reset");
    assert((await db.session.findUniqueOrThrow({ where: { id: here.sessionId } })).revokedAt === null, "this session stays");
    assert((await db.session.findUniqueOrThrow({ where: { id: other.sessionId } })).revokedAt !== null, "the other session is out");
    const dump = JSON.stringify(await userAudit(mine.id));
    assert(!dump.includes("5286") && !dump.includes(STAFF_PIN) && !dump.includes("$2"), "no PIN or hash in the audit log");
    eq((await userAudit(mine.id)).at(-1)?.action, "user.pin.change", "audit action");
    // a manager needs 6 digits for the same function
    const mgrCtx = ctxOf({ id: actorSelfMgr.id, role: "MANAGER" }, "s-x");
    const e = await expectCode(usersLib.changeMyPinRecord(mgrCtx, { currentPin: MGR_PIN, newPin: "5286", confirmPin: "5286" }), "INVALID", "4 digits for a manager");
    eq(((e as ActionError).issues ?? [])[0]?.code, "PIN_WRONG_LENGTH", "6 digits for managers");
    // reset the persistent test account for the next run
    await db.user.update({ where: { id: mine.id }, data: { pinHash: staffHash, pinAttempts: 0, pinLockedUntil: null, pinLastFailedAt: null, active: false } });
  });

  check("db: the people list shows locks, phones and last sign-in, and STAFF are refused by every users action", async () => {
    const staff = await mkTarget("STAFF", { pinLockedUntil: new Date(Date.now() + 5 * 60_000) });
    await addSession(staff.id, "STAFF");
    const list = await usersLib.loadUserList(db, store.id);
    const me = list.find((u) => u.id === staff.id);
    assert(!!me && me.locked && me.lockedMinutes >= 1 && me.lockedMinutes <= 5, "locked with minutes left");
    eq(me?.phones, 1, "one phone");
    assert(me?.lastSignIn !== null, "last sign-in");
    const first = list.find((u) => u.active);
    eq(first?.role, "OWNER", "active owners are listed first");
    const as = (fn: (ctx: AdminContext) => Promise<unknown>) => runAdmin({ ...user("STAFF"), id: owner.id, storeId: store.id }, "MANAGER", (ctx) => fn(ctx), undefined, db);
    for (const [label, fn] of [
      ["create", (c: AdminContext) => usersLib.createUserRecord(c, { form: userForm({ name: "zz-adm-hack", pin: STAFF_PIN }) })],
      ["setPin", (c: AdminContext) => usersLib.setUserPinRecord(c, { userId: staff.id, pin: "5286" })],
      ["unlock", (c: AdminContext) => usersLib.unlockUserRecord(c, { userId: staff.id })],
      ["reset", (c: AdminContext) => usersLib.resetPhonesRecord(c, { userId: staff.id })],
    ] as const) {
      const out = await as(fn);
      assert(!out.ok && out.code === "FORBIDDEN", `${label} refused for STAFF`);
    }
    eq(await db.user.count({ where: { name: "zz-adm-hack" } }), 0, "nothing written");
  });

  // ---------- store settings (Owner only) ----------
  const settingsLib = await import("../src/lib/admin/settings");
  const storeBackup = await db.store.findUniqueOrThrow({ where: { id: store.id } });
  const reportsBackup = await db.reportSettings.findUnique({ where: { storeId: store.id } });
  const geoForm = (over: Record<string, unknown> = {}) => ({ lat: "31.7619", lng: "-106.485", radius: "150", source: "typed", accuracy: "", readingAt: "", ...over });
  const device = (accuracy: number, ageMs = 0) => geoForm({ source: "device", accuracy: String(accuracy), readingAt: String(Date.now() - ageMs) });
  const reportForm = (over: Record<string, unknown> = {}) => ({ active: false, sendDay: "0", sendHour: "20", sendMinute: "0", recipients: "", ...over });
  const asOwner = <T>(fn: (ctx: AdminContext, a: { version: unknown; form: unknown }) => Promise<T>, args: { version: unknown; form: unknown }, role: "OWNER" | "MANAGER" | "STAFF" = "OWNER") =>
    runAdmin({ ...user(role), id: owner.id, storeId: store.id }, "OWNER", (ctx, a: { version: unknown; form: unknown }) => fn(ctx, a), args, db);
  const storeVersion = async () => (await db.store.findUniqueOrThrow({ where: { id: store.id } })).updatedAt.toISOString();

  check("settings: coordinates accept dots and commas, trim, and refuse nonsense", () => {
    eq(parseCoordinate(" 31.7619 ", 90), 31.7619, "plain");
    eq(parseCoordinate("31,7619", 90), 31.7619, "comma decimal");
    eq(parseCoordinate("-106.4850", 180), -106.485, "negative");
    eq(parseCoordinate("91", 90), null, "latitude over 90");
    eq(parseCoordinate("-180.5", 180), null, "longitude under -180");
    eq(parseCoordinate("31.7.6", 90), null, "two dots");
    eq(parseCoordinate("", 90), null, "empty");
    eq(parseCoordinate("1e2", 90), null, "exponent");
    eq(parseCoordinate(31.7, 90), null, "not a string");
  });
  check("settings: the radius must be a whole number from 25 to 1000", () => {
    for (const [radius, okay] of [["25", true], ["1000", true], ["150", true], ["24", false], ["1001", false], ["150.5", false], ["", false], ["-5", false], ["abc", false]] as const) {
      const r = parseGeoForm(geoForm({ radius }));
      eq(r.ok, okay, `radius "${radius}"`);
      if (!r.ok) assert(r.issues.some((i) => i.field === "radius" && i.code === "RADIUS_INVALID"), "radius issue");
    }
    const bad = parseGeoForm(geoForm({ lat: "99", lng: "x" }));
    assert(!bad.ok && bad.issues.some((i) => i.code === "LAT_INVALID") && bad.issues.some((i) => i.code === "LNG_INVALID"), "lat and lng both flagged");
  });
  check("settings: a device reading must be accurate (100 m or better) and fresh; a typed one has no accuracy to check", () => {
    const typed = parseGeoForm(geoForm());
    assert(typed.ok && typed.value.accuracyMeters === undefined, "typed values carry no accuracy");
    const at100 = parseGeoForm(device(100));
    assert(at100.ok && at100.value.accuracyMeters === 100, "exactly 100 m is accepted");
    for (const [label, form] of [["100.5 m", device(100.5)], ["500 m", device(500)], ["no accuracy", geoForm({ source: "device", accuracy: "", readingAt: String(Date.now()) })], ["negative", device(-1)]] as const) {
      const r = parseGeoForm(form);
      assert(!r.ok && r.issues.some((i) => i.field === "accuracy" && i.code === "ACCURACY_TOO_POOR"), `${label} refused as too poor`);
    }
    const old = parseGeoForm(device(20, 11 * 60_000));
    assert(!old.ok && old.issues.some((i) => i.code === "READING_STALE"), "an 11 minute old reading is stale");
    assert(parseGeoForm(device(20, 9 * 60_000)).ok, "a 9 minute old reading is still fine");
    const future = parseGeoForm(device(20, -5 * 60_000));
    assert(!future.ok && future.issues.some((i) => i.code === "READING_STALE"), "a reading from the future is refused");
  });
  check("settings: report schedule and recipients", () => {
    const ok = parseReportForm(reportForm({ active: true, recipients: "Gabe@Example.com, gabe@example.com\nOwner@example.com;  " }));
    assert(ok.ok && ok.value.recipients.join() === "gabe@example.com,owner@example.com", "lower-cased and de-duplicated");
    assert(parseReportForm(reportForm()).ok, "off with nobody listed is fine");
    const none = parseReportForm(reportForm({ active: true }));
    assert(!none.ok && none.issues[0].code === "RECIPIENTS_REQUIRED", "cannot switch on with nobody to send to");
    const typo = parseReportForm(reportForm({ recipients: "gabe@example" }));
    assert(!typo.ok && typo.issues[0].code === "EMAIL_INVALID", "an address without a dot is refused");
    const many = parseReportForm(reportForm({ recipients: Array.from({ length: MAX_RECIPIENTS + 1 }, (_, i) => `p${i}@example.com`).join("\n") }));
    assert(!many.ok && many.issues[0].code === "TOO_MANY_RECIPIENTS", "more than the limit");
    for (const [field, v] of [["sendDay", "7"], ["sendHour", "24"], ["sendMinute", "60"], ["sendHour", "x"], ["sendDay", "-1"]] as const) {
      const r = parseReportForm(reportForm({ [field]: v }));
      assert(!r.ok && r.issues.some((i) => i.field === field && i.code === "SCHEDULE_INVALID"), `${field}=${v}`);
    }
    eq(parseRecipients("a@b.co a@b.co").list.length, 1, "duplicates collapse");
    assert(parseStoreOptions({ showParToStaff: true }).ok && !parseStoreOptions({ showParToStaff: "true" }).ok && !parseStoreOptions(null).ok, "the switch must be a real boolean");
  });
  check("settings: the staff QR points at /install, and only a web address is accepted", () => {
    eq(installUrl("https://yummy.example.com"), "https://yummy.example.com/install", "https");
    eq(installUrl("https://yummy.example.com/some/path?x=1"), "https://yummy.example.com/install", "path and query dropped");
    eq(installUrl("http://localhost:3000"), "http://localhost:3000/install", "local");
    eq(installUrl("javascript:alert(1)"), null, "not a web address");
    eq(installUrl("not a url"), null, "garbage");
    const h = (m: Record<string, string>) => (n: string) => m[n] ?? null;
    eq(originFromHeaders(h({ host: "x.vercel.app", "x-forwarded-proto": "https" })), "https://x.vercel.app", "from host");
    eq(originFromHeaders(h({ host: "internal", "x-forwarded-host": "real.example.com", "x-forwarded-proto": "https" })), "https://real.example.com", "forwarded host wins");
    eq(originFromHeaders(h({ host: "localhost:3000" })), "http://localhost:3000", "local is http");
    eq(originFromHeaders(h({ host: "evil.com/x@y" })), null, "slashes and @ refused");
    eq(originFromHeaders(h({})), null, "no host");
    const svg = qrSvg("https://yummy.example.com/install");
    assert(svg.startsWith("<svg") && svg.includes("</svg>") && !svg.includes("<script"), "an SVG and nothing else");
    eq(svg, qrSvg("https://yummy.example.com/install"), "the same address always gives the same code");
    assert(svg !== qrSvg("https://yummy.example.com/other"), "a different address gives a different code");
    assert(QR_SHEET_TEXT.en.title === "Yummy Inventory — staff setup", "English heading");
    assert(QR_SHEET_TEXT.es.title.startsWith("Yummy Inventory — ") && QR_SHEET_TEXT.es.title !== QR_SHEET_TEXT.en.title, "Spanish heading is really Spanish");
    assert(QR_SHEET_TEXT.es.scan !== QR_SHEET_TEXT.en.scan && QR_SHEET_TEXT.es.step3 !== QR_SHEET_TEXT.en.step3, "every sheet line differs between languages");
    eq(isProductionDeploy({ VERCEL_ENV: "production" }), true, "production");
    eq(isProductionDeploy({ VERCEL_ENV: "preview" }), false, "preview");
    eq(isProductionDeploy({}), false, "local");
  });

  check("db: store options - the owner saves, stale and no-op saves, managers and staff are refused, audited", async () => {
    const v0 = await storeVersion();
    const on = !storeBackup.showParToStaff;
    const r = await asOwner(settingsLib.updateStoreOptionsRecord, { version: v0, form: { showParToStaff: on } });
    assert(r.ok && r.data.changed && r.data.version !== v0, "saved with a new version");
    eq((await db.store.findUniqueOrThrow({ where: { id: store.id } })).showParToStaff, on, "stored");
    const same = await asOwner(settingsLib.updateStoreOptionsRecord, { version: r.ok ? r.data.version : "", form: { showParToStaff: on } });
    assert(same.ok && !same.data.changed, "saving the same value changes nothing");
    const stale = await asOwner(settingsLib.updateStoreOptionsRecord, { version: v0, form: { showParToStaff: !on } });
    assert(!stale.ok && stale.code === "CONFLICT", "a stale version is a conflict");
    const bad = await asOwner(settingsLib.updateStoreOptionsRecord, { version: await storeVersion(), form: { showParToStaff: "yes" } });
    assert(!bad.ok && bad.code === "INVALID", "not a boolean");
    for (const role of ["MANAGER", "STAFF"] as const) {
      const out = await asOwner(settingsLib.updateStoreOptionsRecord, { version: await storeVersion(), form: { showParToStaff: !on } }, role);
      assert(!out.ok && out.code === "FORBIDDEN", `${role} refused`);
    }
    eq((await db.store.findUniqueOrThrow({ where: { id: store.id } })).showParToStaff, on, "refused saves wrote nothing");
    const log = await db.auditLog.findFirst({ where: { entityType: "Store", entityId: store.id, action: "store.options.update" }, orderBy: { createdAt: "desc" } });
    assert(!!log && JSON.stringify(log.after) === JSON.stringify({ showParToStaff: on }) && JSON.stringify(log.before) === JSON.stringify({ showParToStaff: !on }), "before and after in the audit row");
  });

  check("db: store location - a poor reading is refused on the server, a good one is saved with its accuracy, stale and parallel saves conflict", async () => {
    const before = await db.store.findUniqueOrThrow({ where: { id: store.id } });
    const poor = await asOwner(settingsLib.updateGeoRecord, { version: await storeVersion(), form: device(150) });
    assert(!poor.ok && poor.code === "INVALID" && (poor.issues ?? []).some((i) => i.code === "ACCURACY_TOO_POOR"), "150 m refused");
    const unchanged = await db.store.findUniqueOrThrow({ where: { id: store.id } });
    assert(unchanged.geoLat === before.geoLat && unchanged.geoLng === before.geoLng && unchanged.geoRadiusMeters === before.geoRadiusMeters, "nothing written");
    const badRadius = await asOwner(settingsLib.updateGeoRecord, { version: await storeVersion(), form: geoForm({ radius: "10" }) });
    assert(!badRadius.ok && badRadius.code === "INVALID", "radius 10 refused");

    const v1 = await storeVersion();
    const good = await asOwner(settingsLib.updateGeoRecord, { version: v1, form: { ...device(42), lat: "31.7619", lng: "-106.485", radius: "120" } });
    assert(good.ok && good.data.version !== v1, "saved");
    const row = await db.store.findUniqueOrThrow({ where: { id: store.id } });
    assert(row.geoLat === 31.7619 && row.geoLng === -106.485 && row.geoRadiusMeters === 120, "stored");
    const log = await db.auditLog.findFirst({ where: { entityType: "Store", entityId: store.id, action: "store.geo.update" }, orderBy: { createdAt: "desc" } });
    const after = log?.after as Record<string, number> | null;
    assert(after?.accuracyMeters === 42 && after?.radiusMeters === 120 && after?.lat === 31.7619, "the audit row keeps the accuracy");

    const stale = await asOwner(settingsLib.updateGeoRecord, { version: v1, form: geoForm() });
    assert(!stale.ok && stale.code === "CONFLICT", "stale version");
    const typed = await asOwner(settingsLib.updateGeoRecord, { version: good.ok ? good.data.version : "", form: geoForm({ lat: "31,77", lng: "-106,5", radius: "200" }) });
    assert(typed.ok, "typed coordinates are saved (no accuracy to check)");
    eq((await db.store.findUniqueOrThrow({ where: { id: store.id } })).geoLat, 31.77, "comma decimal stored as a number");

    const base = await storeVersion();
    const race = await Promise.all([1, 2].map((n) => asOwner(settingsLib.updateGeoRecord, { version: base, form: geoForm({ radius: String(100 + n) }) })));
    eq(race.filter((r) => r.ok).length, 1, "exactly one of two parallel saves wins");
    assert(race.some((r) => !r.ok && r.code === "CONFLICT"), "the other is a conflict");

    for (const role of ["MANAGER", "STAFF"] as const) {
      const out = await asOwner(settingsLib.updateGeoRecord, { version: await storeVersion(), form: geoForm() }, role);
      assert(!out.ok && out.code === "FORBIDDEN", `${role} refused`);
    }
  });

  check("db: weekly report settings - first save creates, parallel first saves conflict, updates need the current version, audited", async () => {
    await db.reportSettings.deleteMany({ where: { storeId: store.id } });
    const empty = await settingsLib.loadReportSettings(db, store.id);
    eq(empty.version, "", "no row yet");
    eq(empty.form.sendHour, "20", "defaults shown");

    const race = await Promise.all([1, 2].map((n) => asOwner(settingsLib.updateReportSettingsRecord, { version: "", form: reportForm({ sendHour: String(n) }) })));
    eq(race.filter((r) => r.ok).length, 1, "exactly one first save wins");
    assert(race.some((r) => !r.ok && r.code === "CONFLICT"), "the other is a conflict, not an error");
    eq(await db.reportSettings.count({ where: { storeId: store.id } }), 1, "one row");

    const cur = await settingsLib.loadReportSettings(db, store.id);
    const up = await asOwner(settingsLib.updateReportSettingsRecord, { version: cur.version, form: reportForm({ active: true, sendDay: "1", sendHour: "8", sendMinute: "30", recipients: "Gabe@Example.com\nowner@example.com" }) });
    assert(up.ok && up.data.changed, "updated");
    const row = await db.reportSettings.findUniqueOrThrow({ where: { storeId: store.id } });
    assert(row.active && row.sendDay === 1 && row.sendHour === 8 && row.sendMinute === 30 && row.recipients.join() === "gabe@example.com,owner@example.com", "stored cleaned");
    const noop = await asOwner(settingsLib.updateReportSettingsRecord, { version: up.ok ? up.data.version : "", form: reportForm({ active: true, sendDay: "1", sendHour: "8", sendMinute: "30", recipients: "gabe@example.com owner@example.com" }) });
    assert(noop.ok && !noop.data.changed, "same values, nothing changes");
    const stale = await asOwner(settingsLib.updateReportSettingsRecord, { version: cur.version, form: reportForm() });
    assert(!stale.ok && stale.code === "CONFLICT", "stale version");
    const invalid = await asOwner(settingsLib.updateReportSettingsRecord, { version: up.ok ? up.data.version : "", form: reportForm({ active: true, recipients: "" }) });
    assert(!invalid.ok && invalid.code === "INVALID", "cannot be on with nobody to send to");
    for (const role of ["MANAGER", "STAFF"] as const) {
      const out = await asOwner(settingsLib.updateReportSettingsRecord, { version: up.ok ? up.data.version : "", form: reportForm() }, role);
      assert(!out.ok && out.code === "FORBIDDEN", `${role} refused`);
    }
    const logs = await db.auditLog.findMany({ where: { entityType: "ReportSettings", entityId: row.id }, orderBy: { createdAt: "asc" } });
    assert(logs.length >= 2 && logs.every((l) => l.action === "reports.settings.update"), "audit rows for the create and the update");
  });


  // ---------- the prod seed guard (Sprint 4 task 7) ----------
  // The seed connects ONLY through DIRECT_URL, and the guard judges that same URL.
  const PROD_EP = "ep-prod-111111";
  const DEV_EP = "ep-dev-222222";
  const url = (ep: string, pooled = false) => `postgresql://u:p@${ep}${pooled ? "-pooler" : ""}.us-east-2.aws.neon.tech/neondb?sslmode=require`;
  const guard = (over: { direct?: string; database?: string; argv?: string[]; endpoint?: string }) =>
    decideSeedGuard({ directUrl: over.direct, databaseUrl: over.database, prodEndpoint: over.endpoint ?? PROD_EP, argv: over.argv ?? [] });
  const guardRefuses = (over: Parameters<typeof guard>[0], contains: string, label: string) => {
    try {
      guard(over);
    } catch (e) {
      if (e instanceof SeedGuardError && e.message.includes(contains)) return;
      throw new Error(`${label}: expected a refusal containing "${contains}", got ${String(e)}`);
    }
    throw new Error(`${label}: expected a refusal, but it was allowed`);
  };

  check("seed guard: a dev DIRECT_URL is a dev run; a prod DIRECT_URL needs --prod-confirm", () => {
    const dev = guard({ direct: url(DEV_EP), database: url(DEV_EP, true) });
    assert(dev.mode === "dev" && dev.target === DEV_EP, "dev/dev is a dev run");
    guardRefuses({ direct: url(PROD_EP), database: url(DEV_EP, true) }, "--prod-confirm", "prod DIRECT_URL without the flag");
    guardRefuses({ direct: url(PROD_EP, true), database: url(PROD_EP, true) }, "--prod-confirm", "prod everywhere without the flag");
  });
  check("seed guard: a dev DATABASE_URL with a prod DIRECT_URL is the real prod-seed setup, and only DIRECT_URL decides the target", () => {
    const d = guard({ direct: url(PROD_EP), database: url(DEV_EP, true), argv: ["--prod-confirm"] });
    assert(d.mode === "prod" && d.target === PROD_EP, "prod run, targeting the DIRECT_URL endpoint");
    const pooled = guard({ direct: url(PROD_EP, true), database: url(PROD_EP, true), argv: ["--prod-confirm"] });
    assert(pooled.mode === "prod" && pooled.target === PROD_EP, "a pooled host still resolves to the endpoint ID");
  });
  check("seed guard: it cannot claim prod while writing dev, or the reverse", () => {
    guardRefuses({ direct: url(DEV_EP), database: url(DEV_EP, true), argv: ["--prod-confirm"] }, "not the prod endpoint", "flag with a dev DIRECT_URL");
    guardRefuses({ direct: url(DEV_EP), database: url(PROD_EP, true) }, "DATABASE_URL points at the PROD endpoint", "prod DATABASE_URL with a dev DIRECT_URL");
    guardRefuses({ direct: url(DEV_EP), database: url(PROD_EP, true), argv: ["--prod-confirm"] }, "DATABASE_URL points at the PROD endpoint", "the same, with the flag");
    guardRefuses({ direct: url(DEV_EP), database: url(PROD_EP, true), argv: ["--force"] }, "DATABASE_URL points at the PROD endpoint", "the same, with --force");
  });
  check("seed guard: --force is impossible against prod, with or without --prod-confirm", () => {
    guardRefuses({ direct: url(PROD_EP), database: url(DEV_EP, true), argv: ["--force", "--prod-confirm"] }, "--force is never allowed against prod", "both flags");
    guardRefuses({ direct: url(PROD_EP), database: url(DEV_EP, true), argv: ["--prod-confirm", "--force"] }, "--force is never allowed against prod", "both flags, other order");
    guardRefuses({ direct: url(PROD_EP), argv: ["--force"] }, "--force is never allowed against prod", "force alone");
    const devForce = guard({ direct: url(DEV_EP), database: url(DEV_EP, true), argv: ["--force"] });
    assert(devForce.mode === "dev", "--force on dev is still fine");
  });
  check("seed guard: missing or bad DIRECT_URL, and an unarmed guard", () => {
    guardRefuses({ database: url(DEV_EP, true) }, "DIRECT_URL is not set", "no DIRECT_URL");
    guardRefuses({ direct: "not a url" }, "not a valid connection string", "garbage DIRECT_URL");
    const unarmed = guard({ direct: url(DEV_EP), endpoint: "REPLACE_WITH_PROD_ENDPOINT_ID" });
    assert(unarmed.mode === "dev" && !unarmed.armed, "placeholder: dev run, flagged unarmed");
    guardRefuses({ direct: url(DEV_EP), endpoint: "REPLACE_WITH_PROD_ENDPOINT_ID", argv: ["--prod-confirm"] }, "placeholder", "no prod seed without an armed guard");
  });
  check("seed guard: a prod run needs an EMPTY catalog, and the prod owner PIN may not come from a file", () => {
    eq(prodCatalogBlockers({ products: 0, locations: 0, suppliers: 0 }), null, "empty is fine");
    for (const counts of [{ products: 1, locations: 0, suppliers: 0 }, { products: 0, locations: 1, suppliers: 0 }, { products: 0, locations: 0, suppliers: 2 }]) {
      assert(prodCatalogBlockers(counts) !== null, `blocked: ${JSON.stringify(counts)}`);
    }
    assert(pinCameFromFile("483920", ["A=1\nSEED_OWNER_PIN=483920\n"]), "same value in .env");
    assert(pinCameFromFile("483920", ['SEED_OWNER_PIN="483920"']), "quoted value in .env.local");
    assert(!pinCameFromFile("483920", ["SEED_OWNER_PIN=517364"]), "a different value typed for this run");
    assert(!pinCameFromFile("483920", ["# SEED_OWNER_PIN=483920"]), "a comment is not a value");
    assert(!pinCameFromFile("483920", []), "no files");
  });

  check("db: the seed refuses a prod run into a non-empty catalog and refuses --force with isProd, writing nothing", async () => {
    const parsed = parseSeedCsv(readFileSync("data/seed/inventory.csv", "utf8"), "data/seed/inventory.csv");
    const counts = async () => JSON.stringify([await db.product.count(), await db.location.count(), await db.supplier.count(), await db.user.count(), await db.auditLog.count()]);
    const before = await counts();
    const products = await db.product.count();
    assert(products > 0, "dev has a seeded catalog for this proof");
    const refuse = async (opts: Parameters<typeof importIntoDatabase>[2], contains: string, label: string) => {
      try {
        await importIntoDatabase(db, parsed, opts);
      } catch (e) {
        if (e instanceof SeedError && e.message.includes(contains)) return;
        throw new Error(`${label}: expected "${contains}", got ${String(e)}`);
      }
      throw new Error(`${label}: it ran`);
    };
    await refuse({ force: false, ownerPin: null, isProd: true }, "already has", "prod, no force, products exist");
    await refuse({ force: true, ownerPin: null, isProd: true }, "--force is never allowed against prod", "prod + force");
    await refuse({ force: false, ownerPin: null }, "already exist", "dev without --force");
    eq(await counts(), before, "nothing was written by any refused run");
  });

  check("seed CLI (spawned, no terminal): every unsafe combination exits non-zero before touching any database", async () => {
    const prodEp = readEndpoint();
    assert(prodEp !== "" && prodEp !== "REPLACE_WITH_PROD_ENDPOINT_ID", "the real prod endpoint is armed");
    // .invalid never resolves, so even a guard failure could not reach a database. Fake credentials.
    const fakeProd = `postgresql://x:y@${prodEp}.invalid/neondb`;
    const realDev = process.env.DIRECT_URL as string;
    const counts = async () => JSON.stringify([await db.product.count(), await db.location.count(), await db.supplier.count(), await db.user.count()]);
    const before = await counts();
    const run = (args: string[], env: Record<string, string>) =>
      spawnSync("npx", ["tsx", "scripts/seed.ts", ...args], { env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
    const mustFail = (label: string, r: ReturnType<typeof run>, contains: string) => {
      const out = `${r.stdout}\n${r.stderr}`;
      assert(r.status !== 0, `${label}: exited ${r.status}, expected non-zero`);
      assert(!r.error, `${label}: could not run (${String(r.error)})`);
      assert(out.includes(contains), `${label}: expected "${contains}" in the output, got: ${out.slice(0, 300)}`);
      assert(!out.includes("Imported:"), `${label}: it imported`);
    };
    mustFail("--force + --prod-confirm", run(["--force", "--prod-confirm"], { DIRECT_URL: fakeProd }), "--force is never allowed against prod");
    mustFail("--force alone against a prod DIRECT_URL", run(["--force"], { DIRECT_URL: fakeProd }), "--force is never allowed against prod");
    mustFail("prod DIRECT_URL without the flag", run([], { DIRECT_URL: fakeProd }), "--prod-confirm");
    // A throwaway test value (this run is refused before any database); it must differ from the PIN in .env.
    const typedPin = process.env.SEED_OWNER_PIN === "590417" ? "590418" : "590417";
    mustFail("--prod-confirm with a typed PIN but no terminal to type the endpoint into", run(["--prod-confirm"], { DIRECT_URL: fakeProd, SEED_OWNER_PIN: typedPin }), "interactive terminal");
    if (process.env.SEED_OWNER_PIN) {
      mustFail("the prod owner PIN read from .env (the dev PIN)", run(["--prod-confirm"], { DIRECT_URL: fakeProd }), "same value as the one in your .env");
    }
    mustFail("--prod-confirm with a DEV DIRECT_URL", run(["--prod-confirm"], { DIRECT_URL: realDev }), "not the prod endpoint");
    mustFail("prod DATABASE_URL with a dev DIRECT_URL", run([], { DATABASE_URL: fakeProd, DIRECT_URL: realDev }), "DATABASE_URL points at the PROD endpoint");
    eq(await counts(), before, "dev is untouched");
  });

  // ---------- smoke:prod's checks (Sprint 4 task 8) ----------
  check("smoke: /status is read from its data attributes, not from words", () => {
    const page = (env: string, db: string) => `<html><body><main class="x_main" data-env="${env}" data-db="${db}"><h1>Yummy</h1><dd>${env}</dd></main></body></html>`;
    const a = parseStatusPage(page("production", "ok"));
    assert(a.env === "production" && a.db === "ok", "production, ok");
    const b = parseStatusPage(page("preview", "error"));
    assert(b.env === "preview" && b.db === "error", "preview, error");
    const none = parseStatusPage("<main>production ok</main>");
    assert(none.env === null && none.db === null, "words alone do not count");
  });
  check("db: smoke's catalog checks pass on a freshly seeded database and fail when a count is off", async () => {
    // Other checks in this run have throwaway "zz-adm-" rows in the catalog right now; count them in.
    const csv = expectedFromCsv();
    const expected = {
      products: csv.products + (await db.product.count({ where: { location: { name: { startsWith: "zz-adm-" } } } })),
      locations: csv.locations + (await db.location.count({ where: { name: { startsWith: "zz-adm-" } } })),
      suppliers: csv.suppliers + (await db.supplier.count({ where: { name: { startsWith: "zz-adm-" } } })),
    };
    const good = await databaseChecks(db, expected);
    const mustPass = ["products", "locations", "suppliers", "owner account", "one store"];
    for (const name of mustPass) assert(good.find((r) => r.name === name)?.ok === true, `${name} passes: ${JSON.stringify(good.find((r) => r.name === name))}`);
    const bad = await databaseChecks(db, { ...expected, products: expected.products + 1 });
    assert(bad.find((r) => r.name === "products")?.ok === false, "one product too many expected is a failure");
    assert(bad.some((r) => !r.ok), "the run reports a failure");
  });

  check("smoke CLI (spawned): refuses a dev DIRECT_URL, a missing or non-https site address, and never writes", async () => {
    const run = (args: string[], env: Record<string, string>) =>
      spawnSync("npx", ["tsx", "scripts/smoke-prod.ts", ...args], { env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
    const realDev = process.env.DIRECT_URL as string;
    const mustFail = (label: string, r: ReturnType<typeof run>, contains: string) => {
      const out = `${r.stdout}\n${r.stderr}`;
      assert(!r.error, `${label}: could not run (${String(r.error)})`);
      assert(r.status !== 0 && out.includes(contains), `${label}: expected non-zero and "${contains}", got ${r.status}: ${out.slice(0, 300)}`);
      assert(!out.includes("Smoke check passed"), `${label}: it passed`);
    };
    mustFail("no site address", run([], { DIRECT_URL: realDev }), "Give the live site address");
    mustFail("http, not https", run(["--url", "http://example.invalid"], { DIRECT_URL: realDev }), "https only");
    mustFail("dev DIRECT_URL", run(["--url", "https://example.invalid"], { DIRECT_URL: realDev }), "not the prod endpoint");
    mustFail("no DIRECT_URL", run(["--url", "https://example.invalid"], { DIRECT_URL: "" }), "DIRECT_URL is not set");
  });

  // ---------- run ----------
  let failed = 0;
  try {
    for (const c of checks) {
      const started = Date.now();
      try {
        await c.fn();
        console.log(`PASS  ${c.name} (${Date.now() - started} ms)`);
      } catch (err) {
        failed += 1;
        console.log(`FAIL  ${c.name}\n      ${(err as Error).message}`);
      }
    }
  } finally {
    // Remove everything the run created (audit rows stay: append-only).
    await db.product.deleteMany({ where: { location: { name: { startsWith: "zz-adm-" } } } }); // product suppliers cascade
    await db.location.deleteMany({ where: { name: { startsWith: "zz-adm-" } } });
    await db.supplier.deleteMany({ where: { name: { startsWith: "zz-adm-" } } });
    // Throwaway people (never an actor, so nothing in the audit log points at them). The persistent inactive
    // "zz-adm-actor-*" accounts stay: audit rows reference them.
    const gone = await db.user.findMany({ where: { storeId: store.id, name: { startsWith: "zz-adm-t-" } }, select: { id: true } });
    const goneIds = gone.map((u) => u.id);
    await db.session.deleteMany({ where: { userId: { in: goneIds } } });
    await db.device.deleteMany({ where: { userId: { in: goneIds } } });
    await db.authAttempt.deleteMany({ where: { userId: { in: goneIds } } });
    await db.user.deleteMany({ where: { id: { in: goneIds } } });
    await db.user.update({ where: { id: owner.id }, data: { active: true } }); // belt and braces: the real owner is never left parked
    await db.user.updateMany({ where: { storeId: store.id, name: { startsWith: "zz-adm-actor-" } }, data: { active: false } }); // never on the sign-in screen
    // Put the dev store's settings back exactly as they were.
    await db.store.update({
      where: { id: store.id },
      data: { geoLat: storeBackup.geoLat, geoLng: storeBackup.geoLng, geoRadiusMeters: storeBackup.geoRadiusMeters, showParToStaff: storeBackup.showParToStaff },
    });
    await db.reportSettings.deleteMany({ where: { storeId: store.id } });
    if (reportsBackup) {
      const { id, storeId, sendDay, sendHour, sendMinute, recipients, active } = reportsBackup;
      await db.reportSettings.create({ data: { id, storeId, sendDay, sendHour, sendMinute, recipients, active } });
    }
    await db.$disconnect();
  }
  console.log(failed === 0 ? `\ncheck:admin passed (${checks.length} checks).` : `\ncheck:admin FAILED (${failed} of ${checks.length}).`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
