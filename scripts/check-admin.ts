// Admin checks (docs/SPRINT_PLAN.md Sprint 4).
//   npm run check:admin
// Pure rules (no database): par conversion, product rules, reason sentences, the action wrapper.
// Database cases (DEV only): saving products, review, conflicts, moves. They create throwaway "zz-adm-*"
// rows and remove them. AuditLog rows are append-only, so each run leaves a few "product.*" rows on dev until
// the next `npm run db:reset:dev`.
import { Prisma } from "../src/generated/prisma/client";
import { assertNotProd } from "./check-env";
import { describeTarget, effectivePackSize, parFromTarget, resolvePar, targetFromPar } from "../src/lib/admin/par";
import { parseProductInput, reviewIssues, suggestOrderType, type ProductInput } from "../src/lib/admin/product-rules";
import { reasonSentences } from "../src/lib/admin/reasons";
import { ActionError, ConflictError, assertUpdated, parseVersion, runAdmin } from "../src/lib/admin/core";
import { ForbiddenError } from "../src/lib/auth/roles";
import type { AuthUser } from "../src/lib/auth/guard";
import type { AdminContext } from "../src/lib/admin/core";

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
    const locationIds = [locA.id, locB.id, locOff.id];
    await db.product.deleteMany({ where: { locationId: { in: locationIds } } }); // product suppliers cascade
    await db.location.deleteMany({ where: { id: { in: locationIds } } });
    await db.supplier.deleteMany({ where: { name: { startsWith: "zz-adm-" } } });
    await db.$disconnect();
  }
  console.log(failed === 0 ? `\ncheck:admin passed (${checks.length} checks).` : `\ncheck:admin FAILED (${failed} of ${checks.length}).`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
