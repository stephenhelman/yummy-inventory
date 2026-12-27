// Count checks (docs/SPRINT_PLAN.md Sprint 5).
//   npm run check:count
// Pure rules (no database), then the start and sync cases against DEV. CountEntry rows can never be deleted,
// so every database case runs inside a transaction that is rolled back: nothing is left on dev.
import { Prisma } from "../src/generated/prisma/client";
import { assertNotProd } from "./check-env";
import { databaseChecks } from "./check-count-db";
import { applyEdit, draftKey, emptyDraft, parseDraft, restamp, type Draft } from "../src/lib/count/draft";
import { applyResults, buildSubmission, correctionValues, isCorrection, renameEntry, sendAll, type PostOutcome } from "../src/lib/count/submit";
import type { SyncEntry, SyncResult } from "../src/lib/count/contract";
import { discardPending, getPendingCount } from "../src/lib/offline/pending";
import {
  COUNT_TIMING,
  MAX_BATCH,
  acceptsCheckReason,
  canStillCorrect,
  checkBelongsTo,
  combineQuantity,
  hasFullUnits,
  isCountable,
  isInFuture,
  needsRecheck,
  parseQuantityString,
  recentCutoff,
  splitQuantity,
  stepValue,
  withinCheckWindow,
} from "../src/lib/count/rules";

type Check = { name: string; fn: () => void | Promise<void> };
const checks: Check[] = [];
const check = (name: string, fn: Check["fn"]) => checks.push({ name, fn });
function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
function eq<T>(actual: T, expected: T, label: string) {
  if (actual !== expected) throw new Error(`${label}: expected ${String(expected)}, got ${String(actual)}`);
}

// The same class the screen and the server use in rules.ts.
const d = (v: string | number) => new Prisma.Decimal(v) as never;
const MIN = 60_000;

/** "53", "empty" or "invalid:loose", so a case reads as one line. */
function combined(full: string, loose: string, packSize: string | null): string {
  const r = combineQuantity({ full, loose }, packSize === null ? null : d(packSize));
  if (r.kind === "ok") return r.quantity.toString();
  return r.kind === "empty" ? "empty" : `invalid:${r.field}`;
}

async function main() {
  check("countable: active, location active and a count unit (review state and order type do not matter)", () => {
    const p = (over: object) => ({ active: true, countUnit: "bags" as string | null, location: { active: true }, ...over });
    eq(isCountable(p({})), true, "complete");
    eq(isCountable(p({ needsReview: true, orderType: "TRACK_ONLY" })), true, "needsReview + TRACK_ONLY");
    eq(isCountable(p({ countUnit: null })), false, "no count unit");
    eq(isCountable(p({ active: false })), false, "inactive product");
    eq(isCountable(p({ location: { active: false } })), false, "inactive location");
  });

  check("quantity: full + loose becomes one total in count units", () => {
    eq(combined("2", "5", "24"), "53", "2 cases + 5");
    eq(combined("2", "", "24"), "48", "loose empty counts as 0");
    eq(combined("", "5", "24"), "5", "full empty counts as 0");
    eq(combined("1", "30", "24"), "54", "loose above one case is allowed");
    eq(combined("3", "0.5", "2.5"), "8", "decimals stay exact");
    eq(combined("3", "0.1", "1.1"), "3.4", "no float error (3 x 1.1 + 0.1)");
  });
  check("quantity: untouched is empty, an explicit 0 is a count", () => {
    eq(combined("", "", "24"), "empty", "both empty");
    eq(combined("  ", " ", null), "empty", "spaces");
    eq(combined("", "0", null), "0", "zero");
    eq(combined("0", "", "24"), "0", "zero cases");
  });
  check("quantity: without full units only the loose field is used", () => {
    eq(hasFullUnits(null), false, "no pack size");
    eq(hasFullUnits(d(1)), false, "pack of 1");
    eq(hasFullUnits(d("0.5")), false, "pack under 1");
    eq(hasFullUnits(d("1.5")), true, "pack of 1.5");
    eq(combined("9", "4", null), "4", "full ignored");
    eq(combined("9", "", "1"), "empty", "full ignored, nothing else");
  });
  check("quantity: phone keypad forms, and bad input", () => {
    eq(combined("", "2,5", null), "2.5", "comma");
    eq(combined("", ".5", null), "0.5", "leading point");
    eq(combined("", "2.", null), "2", "trailing point while typing");
    for (const bad of ["-1", "1e3", "abc", "1.2345", "1,2,3", "."]) eq(combined("", bad, null), "invalid:loose", bad);
    eq(combined("1.5", "", "24"), "invalid:full", "full takes whole numbers");
    eq(combined("", "99999", null), "99999", "maximum");
    eq(combined("", "99999.001", null), "invalid:total", "over the maximum");
    eq(combined("10000", "", "24"), "invalid:total", "over the maximum through full units");
  });
  check("quantity: the server accepts only a plain string from 0 to 99999 with 3 decimals", () => {
    for (const good of ["0", "53", "2.5", "0.125", "99999"]) eq(parseQuantityString(good)?.toString(), good, good);
    for (const bad of ["-1", "2,5", "1e3", " 2", "2.", ".5", "1.2345", "100000", "NaN", "Infinity", ""]) {
      eq(parseQuantityString(bad), null, `"${bad}"`);
    }
    eq(parseQuantityString(5), null, "a number, not a string");
    eq(parseQuantityString(null), null, "null");
  });
  check("quantity: a total splits back into full and loose", () => {
    const s = splitQuantity(d(53), d(24));
    eq(s?.full.toString(), "2", "full");
    eq(s?.loose.toString(), "5", "loose");
    const f = splitQuantity(d("8"), d("2.5"));
    eq(`${f?.full}+${f?.loose}`, "3+0.5", "decimal pack");
    eq(splitQuantity(d(5), null), null, "no full units");
  });
  check("stepper: from empty + gives 1 and - does nothing; never below 0", () => {
    eq(stepValue("", 1), "1", "+ from empty");
    eq(stepValue("", -1), "", "- from empty");
    eq(stepValue("1", -1), "0", "1 - 1");
    eq(stepValue("0", -1), "0", "floor");
    eq(stepValue("2,5", 1), "3.5", "decimal");
    eq(stepValue("99999", 1), "99999", "ceiling");
    eq(stepValue("abc", 1), "abc", "unreadable text left alone");
  });

  check("location check: STAFF need OK, MANAGER and OWNER need EXEMPT", () => {
    eq(acceptsCheckReason("OK", "STAFF"), true, "staff ok");
    for (const r of ["OUTSIDE", "DENIED", "UNAVAILABLE", "EXEMPT"]) eq(acceptsCheckReason(r, "STAFF"), false, `staff ${r}`);
    eq(acceptsCheckReason("EXEMPT", "MANAGER"), true, "manager");
    eq(acceptsCheckReason("EXEMPT", "OWNER"), true, "owner");
    eq(acceptsCheckReason("OUTSIDE", "MANAGER"), false, "a blocked check from before a promotion");
  });
  check("location check: same user and same device, current or earlier session", () => {
    const current = { userId: "u1", deviceId: "phone1" };
    const made = (userId: string, deviceId: string) => ({ userId, session: { userId, deviceId } });
    eq(checkBelongsTo(made("u1", "phone1"), current), true, "same user, same device");
    eq(checkBelongsTo(made("u1", "phone2"), current), false, "same user, other device");
    eq(checkBelongsTo(made("u2", "phone1"), current), false, "other user");
    eq(checkBelongsTo({ userId: "u1", session: { userId: "u2", deviceId: "phone1" } }, current), false, "mismatched row");
  });
  check("location check: accepted from 5 minutes before to 2 hours after", () => {
    const at = new Date("2026-06-07T18:00:00Z");
    const plus = (ms: number) => new Date(at.getTime() + ms);
    eq(COUNT_TIMING.acceptBeforeCheckMs, 5 * MIN, "before");
    eq(COUNT_TIMING.acceptAfterCheckMs, 120 * MIN, "after");
    eq(withinCheckWindow(plus(-5 * MIN), at), true, "-5 min");
    eq(withinCheckWindow(plus(-5 * MIN - 1), at), false, "earlier");
    eq(withinCheckWindow(plus(120 * MIN), at), true, "+2 h");
    eq(withinCheckWindow(plus(120 * MIN + 1), at), false, "later");
    eq(isInFuture(plus(5 * MIN), at), false, "5 min ahead is allowed");
    eq(isInFuture(plus(5 * MIN + 1), at), true, "further ahead is not");
  });
  check("location check: the screen re-asks after 30 minutes only when online, and on a new location", () => {
    const made = { locationId: "a", checkedAt: 0 };
    const ask = (over: Partial<{ locationId: string; now: number; online: boolean }>) =>
      needsRecheck(made, { locationId: "a", now: 0, online: true, ...over });
    eq(needsRecheck(null, { locationId: "a", now: 0, online: true }), true, "no check");
    eq(ask({ now: 30 * MIN - 1 }), false, "fresh");
    eq(ask({ now: 30 * MIN }), true, "30 minutes");
    eq(ask({ now: 90 * MIN, online: false }), false, "offline: keep it");
    eq(ask({ locationId: "b" }), true, "other location");
  });

  check("recent: today and the two store days before", () => {
    // Sunday 2026-06-07 09:00 in El Paso (UTC-6).
    const now = new Date("2026-06-07T15:00:00Z");
    eq(recentCutoff(now).toISOString(), "2026-06-05T06:00:00.000Z", "Friday 00:00");
    eq(canStillCorrect(new Date("2026-06-05T06:00:00Z"), now), true, "first minute of Friday");
    eq(canStillCorrect(new Date("2026-06-05T05:59:59Z"), now), false, "Thursday night");
  });
  check("recent: the cutoff is store midnight across a clock change and a month boundary", () => {
    // 2026-03-08 is the spring change: the 7th is UTC-7, the 9th is UTC-6.
    eq(recentCutoff(new Date("2026-03-09T18:00:00Z")).toISOString(), "2026-03-07T07:00:00.000Z", "spring");
    // 2026-11-01 is the autumn change: the 31st is UTC-6.
    eq(recentCutoff(new Date("2026-11-02T18:00:00Z")).toISOString(), "2026-10-31T06:00:00.000Z", "autumn");
    eq(recentCutoff(new Date("2027-01-01T18:00:00Z")).toISOString(), "2026-12-30T07:00:00.000Z", "new year");
  });
  check("drafts: each change gets a new clientId and the current check; clearing removes the entry", () => {
    let n = 0;
    const tubs = { id: "p1", countUnit: "tubs" };
    const edit = (draft: Draft, patch: object, check = "g1") =>
      applyEdit(draft, tubs, patch, { geoCheckId: check, now: new Date("2026-06-07T18:00:00Z"), newId: () => `id${++n}` });
    const one = edit(emptyDraft(), { loose: "5" });
    eq(one.entries.p1.clientId, "id1", "first id");
    eq(one.entries.p1.countUnit, "tubs", "unit seen");
    eq(edit(one, { loose: "5" }), one, "no change, same draft");
    const two = edit(one, { full: "2" }, "g2");
    eq(two.entries.p1.clientId, "id2", "new id");
    eq(two.entries.p1.geoCheckId, "g2", "current check");
    eq(two.entries.p1.loose, "5", "other field kept");
    eq(Object.keys(edit(two, { full: "", loose: "" }).entries).length, 0, "cleared");
    const cant = edit(emptyDraft(), { cantCount: true });
    eq(cant.entries.p1.cantCount, true, "can't count alone is an entry");
    eq(Object.keys(edit(cant, { cantCount: false }).entries).length, 0, "undone");
  });
  check("drafts: what is stored reads back; rubbish and other versions are dropped", () => {
    const draft = applyEdit(emptyDraft(), { id: "p1", countUnit: "bags" }, { loose: "3" }, { geoCheckId: "g", now: new Date(), newId: () => "x" });
    draft.check = { locationId: "l", geoCheckId: "g", checkedAt: 1 };
    eq(JSON.stringify(parseDraft(JSON.stringify(draft))), JSON.stringify(draft), "round trip");
    for (const bad of [null, "", "{", "[]", "null", JSON.stringify({ ...draft, version: 0 })]) {
      eq(Object.keys(parseDraft(bad).entries).length, 0, String(bad));
    }
    const broken = { ...draft, entries: { ...draft.entries, p2: { productId: "p2" } } };
    eq(Object.keys(parseDraft(JSON.stringify(broken)).entries).join(), "p1", "only the broken entry is dropped");
  });
  const typedDraft = (rows: Record<string, { full?: string; loose?: string; cantCount?: boolean }>, unit = "bags") => {
    let draft: Draft = emptyDraft();
    for (const [id, patch] of Object.entries(rows)) {
      draft = applyEdit(draft, { id, countUnit: unit }, patch, { geoCheckId: "g1", now: new Date(), newId: () => `c-${id}` });
    }
    return draft;
  };
  const product = (id: string, packSize: string | null = null, countUnit = "bags") => ({ id, countUnit, packSize });

  check("submit: typed entries become sync entries; untouched and unreadable ones are not sent", () => {
    const draft = typedDraft({ a: { full: "2", loose: "5" }, b: { cantCount: true }, c: { loose: "0" }, d: { loose: "abc" }, f: { loose: "1" } });
    const products = [product("a", "24"), product("b"), product("c"), product("d"), product("e"), product("f", null, "lbs")];
    const { send, broken } = buildSubmission(products, draft);
    eq(send.map((e) => `${e.productId}:${e.quantity}:${e.notCounted}`).join(), "a:53:false,b:null:true,c:0:false", "sent");
    eq(broken.map((b) => `${b.productId}:${b.why}`).join(), "d:invalid,f:unit", "held back");
    eq(send[0].supersedesId, null, "not a correction");
  });
  check("submit: only accepted and duplicate leave the draft; a newer edit and a rejection stay", () => {
    const draft = typedDraft({ a: { loose: "1" }, b: { loose: "2" }, c: { loose: "3" }, d: { loose: "4" } });
    draft.check = { locationId: "l", geoCheckId: "g1", checkedAt: 0 };
    const sent = buildSubmission(["a", "b", "c", "d"].map((i) => product(i)), draft).send;
    const edited = applyEdit(draft, { id: "c", countUnit: "bags" }, { loose: "9" }, { geoCheckId: "g1", now: new Date(), newId: () => "newer" });
    const out = applyResults(edited, sent, [
      { clientId: "c-a", status: "accepted", id: "1" },
      { clientId: "c-b", status: "duplicate", id: "2" },
      { clientId: "c-c", status: "accepted", id: "3" },
      { clientId: "c-d", status: "rejected", code: "QUANTITY_INVALID" },
    ]);
    eq(Object.keys(out.draft.entries).sort().join(), "c,d", "left");
    eq(out.draft.entries.c.loose, "9", "newer value kept");
    eq(out.saved.join(), "a,b,c", "saved");
    eq(out.rejected.d.code, "QUANTITY_INVALID", "rejected");
    eq(out.draft.check?.geoCheckId, "g1", "check kept");
    const expired = applyResults(draft, sent, [{ clientId: "c-a", status: "rejected", code: "GEO_CHECK_EXPIRED" }]);
    eq(expired.draft.check, null, "a refused check is forgotten");
    const again = restamp(expired.draft, "a", { geoCheckId: "g2", now: new Date(), newId: () => "again" });
    eq(`${again.entries.a.loose} ${again.entries.a.geoCheckId} ${again.entries.a.clientId}`, "1 g2 again", "still correct");
    eq(renameEntry(draft, "c-a", "z").entries.a.clientId, "z", "rename");
  });
  check("submit: batches of 100, a failure part way stops, a conflict is retried once under a new id", async () => {
    const entries = Array.from({ length: 205 }, (_, i) => ({ clientId: `c${i}`, productId: `p${i}` }) as SyncEntry);
    const ok = (batch: SyncEntry[]): PostOutcome => ({ kind: "ok", results: batch.map((e) => ({ clientId: e.clientId, status: "accepted", id: e.clientId })) });
    const run = async (post: (batch: SyncEntry[], call: number) => PostOutcome) => {
      const sizes: number[] = [];
      const answers: SyncResult[] = [];
      const renames: string[] = [];
      const stopped = await sendAll(entries, {
        post: async (batch) => post(batch, sizes.push(batch.length)),
        newId: () => "fresh",
        renamed: (from, to) => renames.push(`${from}>${to}`),
        answered: (_b, r) => answers.push(...r),
      });
      return { sizes: sizes.join(), answers, renames: renames.join(), stopped: stopped?.kind ?? null };
    };
    const all = await run(ok);
    eq(all.sizes, "100,100,5", "sizes");
    eq(all.answers.length, 205, "all answered");
    const half = await run((batch, call) => (call === 2 ? { kind: "network" } : ok(batch)));
    eq(`${half.stopped} ${half.answers.length} ${half.sizes}`, "network 100 100,100", "stopped after the first batch");
    const clash = await run((batch, call) =>
      call === 1
        ? { kind: "ok", results: batch.map((e, i) => (i === 0 ? { clientId: e.clientId, status: "rejected", code: "CLIENT_ID_CONFLICT" } : { clientId: e.clientId, status: "accepted", id: "x" })) }
        : ok(batch),
    );
    eq(clash.sizes, "100,1,100,5", "one retry");
    eq(clash.renames, "c0>fresh", "new id");
    eq(clash.answers.length, 205, "answered once each");
    eq(clash.answers.some((r) => r.status === "rejected"), false, "conflict resolved");
  });
  check("sign out: counts the user's unsent entries, and discard removes only theirs", async () => {
    const stored = new Map<string, string>();
    const fake = { getItem: (k: string) => stored.get(k) ?? null, removeItem: (k: string) => void stored.delete(k) };
    Object.assign(globalThis, { window: { localStorage: fake } });
    try {
      stored.set(draftKey("u1"), JSON.stringify(typedDraft({ a: { loose: "1" }, b: { cantCount: true } })));
      stored.set(draftKey("u2"), JSON.stringify(typedDraft({ c: { loose: "1" } })));
      eq(await getPendingCount("u1"), 2, "u1");
      eq(await getPendingCount("nobody"), 0, "none");
      await discardPending("u1");
      eq(await getPendingCount("u1"), 0, "discarded");
      eq(await getPendingCount("u2"), 1, "the other person's stays");
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });
  check("corrections: the editor starts from the saved value, and only a real change can be saved", () => {
    const was = (quantity: string | null, countUnit = "bags") => ({ quantity, countUnit });
    const pack = (packSize: string | null) => ({ countUnit: "bags", packSize });
    eq(JSON.stringify(correctionValues(pack("24"), was("53"))), JSON.stringify({ full: "2", loose: "5", cantCount: false }), "split");
    eq(JSON.stringify(correctionValues(pack(null), was("2.5"))), JSON.stringify({ full: "", loose: "2.5", cantCount: false }), "plain");
    eq(JSON.stringify(correctionValues(pack("24"), was(null))), JSON.stringify({ full: "", loose: "", cantCount: true }), "can't count");
    const p = product("a", "24");
    const entry = (full: string, loose: string, cantCount = false) =>
      ({ full, loose, cantCount, productId: "a", clientId: "c", countedAt: new Date().toISOString(), geoCheckId: "g", countUnit: "bags" });
    eq(isCorrection(p, entry("2", "5"), was("53")), false, "unchanged");
    eq(isCorrection(p, entry("", "53"), was("53.000")), false, "same total typed differently");
    eq(isCorrection(p, entry("2", "6"), was("53")), true, "changed");
    eq(isCorrection(p, entry("", "", true), was("53")), true, "to can't count");
    eq(isCorrection(p, entry("", "", true), was(null)), false, "still can't count");
    eq(isCorrection(p, entry("", "0"), was(null)), true, "can't count to 0");
    eq(isCorrection(p, entry("", ""), was("53")), false, "emptied");
    eq(isCorrection(p, entry("", "x"), was("53")), false, "unreadable");
    // Saved in another unit: the old number is not offered, and typing it again is a real change.
    eq(JSON.stringify(correctionValues(pack("24"), was("53", "pcs"))), JSON.stringify({ full: "", loose: "", cantCount: false }), "other unit");
    eq(isCorrection(p, entry("", "53"), was("53", "pcs")), true, "same number, new unit");
    eq(isCorrection(p, entry("", "", true), was(null, "pcs")), false, "can't count has no unit");
  });
  check("batch size is 100", () => {
    assert(MAX_BATCH === 100, "MAX_BATCH");
  });

  await assertNotProd(process.argv);
  const { db } = await import("../src/lib/db");
  await databaseChecks(db, check);

  let failed = 0;
  for (const c of checks) {
    try {
      await c.fn();
      console.log(`ok   ${c.name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL ${c.name}\n     ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`\n${checks.length - failed}/${checks.length} passed`);
  await db.$disconnect();
  if (failed > 0) process.exit(1);
}

void main();
