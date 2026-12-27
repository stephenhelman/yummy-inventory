// The database half of check:count: startCount, syncCounts and the request checks. Every case builds its own
// people and products inside one transaction and rolls it back.
import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient, Role } from "../src/generated/prisma/client";
import type { SyncEntry, SyncResult } from "../src/lib/count/contract";
import { loadCountCatalog } from "../src/lib/count/catalog";
import { applyEdit, emptyDraft } from "../src/lib/count/draft";
import { buildSubmission } from "../src/lib/count/submit";
import { loadRecentCounts } from "../src/lib/count/recent";
import { MAX_BODY_BYTES, readJsonPost } from "../src/lib/count/http";
import { startCount, syncCounts, type CountUser } from "../src/lib/count/server";

type Tx = Prisma.TransactionClient;
type AddCheck = (name: string, fn: () => Promise<void>) => void;

const MIN = 60_000;
const HOUR = 60 * MIN;
const ago = (ms: number) => new Date(Date.now() - ms);

function eq<T>(actual: T, expected: T, label: string) {
  if (actual !== expected) throw new Error(`${label}: expected ${String(expected)}, got ${String(actual)}`);
}
/** "accepted", "duplicate" or the reject code. */
const said = (r: SyncResult) => (r.status === "rejected" ? r.code : r.status);
const idOf = (r: SyncResult) => {
  if (r.status === "rejected") throw new Error(`expected a saved entry, got ${r.code}`);
  return r.id;
};

const ROLLBACK = new Error("rollback");

export async function databaseChecks(db: PrismaClient, check: AddCheck) {
  const store = await db.store.findFirstOrThrow({ select: { id: true } });
  let seq = 0;

  /** A case with its own data, always rolled back. */
  const dbCheck = (name: string, fn: (w: World) => Promise<void>) =>
    check(`db: ${name}`, async () => {
      try {
        await db.$transaction(
          async (tx) => {
            await fn(await world(tx));
            throw ROLLBACK;
          },
          { timeout: 90_000, maxWait: 15_000 },
        );
      } catch (err) {
        if (err !== ROLLBACK) throw err;
      }
    });

  type World = Awaited<ReturnType<typeof world>>;

  async function world(tx: Tx) {
    const tag = `zz-cnt-${process.pid}-${++seq}`;
    const location = await tx.location.create({ data: { storeId: store.id, name: tag, slug: tag, sortOrder: 9999 } });
    const product = (name: string, over: Partial<Prisma.ProductUncheckedCreateInput> = {}) =>
      tx.product.create({
        data: { storeId: store.id, locationId: location.id, name: `${tag} ${name}`, sortOrder: 1, countUnit: "bags", ...over },
      });

    async function device(userId: string, role: Role) {
      const d = await tx.device.create({ data: { userId, deviceIdHash: randomUUID() } });
      return { id: d.id, role };
    }
    async function session(userId: string, deviceId: string) {
      const s = await tx.session.create({ data: { userId, deviceId, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 12 * HOUR) } });
      return s.id;
    }
    async function person(role: Role): Promise<CountUser> {
      const u = await tx.user.create({ data: { storeId: store.id, name: `${tag} ${role} ${++seq}`, role, pinHash: "not-a-pin" } });
      const d = await device(u.id, role);
      return { id: u.id, storeId: store.id, role, deviceId: d.id, sessionId: await session(u.id, d.id) };
    }
    async function geoCheck(user: CountUser, over: Partial<Prisma.GeoCheckUncheckedCreateInput> = {}) {
      const g = await tx.geoCheck.create({
        data: {
          userId: user.id,
          sessionId: user.sessionId,
          insideFence: true,
          reason: user.role === "STAFF" ? "OK" : "EXEMPT",
          ...over,
        },
      });
      return g.id;
    }

    const tortillas = await product("tortillas");
    const staff = await person("STAFF");
    const staffCheck = await geoCheck(staff);

    const entry = (over: Partial<SyncEntry> = {}): SyncEntry => ({
      clientId: randomUUID(),
      productId: tortillas.id,
      geoCheckId: staffCheck,
      quantity: "5",
      notCounted: false,
      countUnit: "bags",
      countedAt: new Date().toISOString(),
      supersedesId: null,
      ...over,
    });
    const send = async (entries: unknown[], user: CountUser = staff, client: Tx = tx) => {
      const r = await syncCounts(client, user, { userId: user.id, entries });
      if (!r.ok) throw new Error(`request refused: ${r.error}`);
      return r.data.results;
    };
    const one = async (over: Partial<SyncEntry> = {}, user: CountUser = staff) => (await send([entry(over)], user))[0];
    const saved = () => tx.countEntry.count({ where: { product: { locationId: location.id } } });

    return { tx, tag, location, product, person, device, session, geoCheck, tortillas, staff, staffCheck, entry, send, one, saved };
  }

  // ---------- the request ----------
  check("request: JSON content type and a matching Origin are required", async () => {
    const post = (headers: Record<string, string>, body = "{}") =>
      readJsonPost(new Request("http://shop.test/api/counts/sync", { method: "POST", headers: { host: "shop.test", ...headers }, body }));
    const good = { "content-type": "application/json; charset=utf-8", origin: "https://shop.test" };
    const status = async (headers: Record<string, string>, body?: string) => {
      const r = await post(headers, body);
      return r.ok ? 200 : r.response.status;
    };
    eq(await status(good), 200, "good");
    eq(await status({ ...good, "content-type": "text/plain" }), 400, "text/plain (a cross-site form)");
    eq(await status({ "content-type": "application/json" }), 403, "no Origin");
    eq(await status({ ...good, origin: "null" }), 403, "Origin null");
    eq(await status({ ...good, origin: "https://evil.test" }), 403, "other site");
    eq(await status(good, "{"), 400, "not JSON");
    eq(await status(good, JSON.stringify("x".repeat(MAX_BODY_BYTES))), 413, "too large");
  });

  dbCheck("sync: bad envelopes, another person's drafts and oversize batches are refused whole", async (w) => {
    const run = async (body: unknown) => {
      const r = await syncCounts(w.tx, w.staff, body);
      return r.ok ? "ok" : r.error;
    };
    const userId = w.staff.id;
    eq(await run(null), "BAD_REQUEST", "null");
    eq(await run({ userId, entries: [] }), "BAD_REQUEST", "empty");
    eq(await run({ userId, entries: [{ productId: "x" }] }), "BAD_REQUEST", "no clientId");
    eq(await run({ userId: "someone-else", entries: [w.entry()] }), "WRONG_USER", "wrong user");
    eq(await run({ userId, entries: Array.from({ length: 101 }, () => w.entry()) }), "TOO_MANY", "101");
    eq(await w.saved(), 0, "nothing saved");
  });

  // ---------- accepting ----------
  dbCheck("sync: a mixed batch saves the good entries and rejects the bad ones, in request order", async (w) => {
    const eggs = await w.product("eggs", { countUnit: "pcs" });
    const results = await w.send([
      w.entry({ quantity: "0" }),
      w.entry({ quantity: "-1" }),
      w.entry({ productId: eggs.id, countUnit: "pcs", quantity: null, notCounted: true }),
    ]);
    eq(results.map(said).join(), "accepted,QUANTITY_INVALID,accepted", "results");
    const rows = await w.tx.countEntry.findMany({ where: { id: { in: [idOf(results[0]), idOf(results[2])] } } });
    const zero = rows.find((r) => r.productId === w.tortillas.id);
    eq(zero?.quantity?.toString(), "0", "an explicit 0 is stored");
    eq(zero?.userId, w.staff.id, "user from the session");
    eq(zero?.sessionId, w.staff.sessionId, "session of the check");
    eq(zero?.geoCheckId, w.staffCheck, "check");
    const cant = rows.find((r) => r.productId === eggs.id);
    eq(cant?.notCounted, true, "can't count");
    eq(cant?.quantity, null, "no quantity");
  });

  dbCheck("sync: shape and quantity rules", async (w) => {
    const bad = async (over: Record<string, unknown>) => said((await w.send([{ ...w.entry(), ...over }]))[0]);
    eq(await bad({ clientId: "not-a-uuid" }), "INVALID", "clientId");
    eq(await bad({ notCounted: "no" }), "INVALID", "notCounted");
    eq(await bad({ countedAt: "yesterday" }), "INVALID", "countedAt");
    eq(await bad({ countedAt: "2026-06-07" }), "INVALID", "date only");
    eq(await bad({ supersedesId: undefined }), "INVALID", "supersedesId missing");
    eq(await bad({ quantity: 5 }), "QUANTITY_INVALID", "number");
    eq(await bad({ quantity: null }), "QUANTITY_INVALID", "null but counted");
    eq(await bad({ notCounted: true }), "QUANTITY_INVALID", "not counted with a quantity");
    eq(await bad({ quantity: "100000" }), "QUANTITY_INVALID", "too large");
    eq(await bad({ quantity: "1.2345" }), "QUANTITY_INVALID", "4 decimals");
    eq(await bad({ quantity: "99999" }), "accepted", "maximum");
  });

  dbCheck("sync: only countable products, with the unit the person saw", async (w) => {
    const off = await w.product("inactive", { active: false });
    const nounit = await w.product("no unit", { countUnit: null });
    const flagged = await w.product("flagged", { needsReview: true, orderType: "TRACK_ONLY" });
    const closed = await w.tx.location.create({
      data: { storeId: store.id, name: `${w.tag}-closed`, slug: `${w.tag}-closed`, sortOrder: 9998, active: false },
    });
    const hidden = await w.product("in a closed location", { locationId: closed.id });
    const results = await w.send([
      w.entry({ productId: off.id }),
      w.entry({ productId: nounit.id }),
      w.entry({ productId: hidden.id }),
      w.entry({ productId: "nope" }),
      w.entry({ productId: flagged.id }),
      w.entry({ countUnit: "lbs" }),
    ]);
    const no = "PRODUCT_NOT_COUNTABLE";
    eq(results.map(said).join(), [no, no, no, no, "accepted", "UNIT_CHANGED"].join(), "results");
  });

  // ---------- idempotency ----------
  dbCheck("idempotency: a resend is a duplicate, even after the check has lapsed", async (w) => {
    const e = w.entry();
    const first = (await w.send([e]))[0];
    const again = (await w.send([e]))[0];
    eq(said(again), "duplicate", "resend");
    eq(idOf(again), idOf(first), "same row");
    const late = await syncCounts(w.tx, w.staff, { userId: w.staff.id, entries: [e] }, new Date(Date.now() + 30 * 24 * HOUR));
    eq(late.ok && said(late.data.results[0]), "duplicate", "a month later");
    eq(said((await w.send([{ ...e, geoCheckId: "gone", countUnit: "lbs" }]))[0]), "duplicate", "re-stamped with another check");
    eq(said((await w.send([{ ...e, quantity: "5.000" }]))[0]), "duplicate", "same number written differently");
    eq(await w.saved(), 1, "one row");
  });

  dbCheck("idempotency: the same clientId with different content is a conflict", async (w) => {
    const e = w.entry();
    await w.send([e]);
    eq(said((await w.send([{ ...e, quantity: "6" }]))[0]), "CLIENT_ID_CONFLICT", "quantity");
    eq(said((await w.send([{ ...e, quantity: null, notCounted: true }]))[0]), "CLIENT_ID_CONFLICT", "not counted");
    const other = await w.person("STAFF");
    const theirs = { ...e, geoCheckId: await w.geoCheck(other) };
    eq(said((await w.send([theirs], other))[0]), "CLIENT_ID_CONFLICT", "another user");
    eq(await w.saved(), 1, "one row");
  });

  dbCheck("idempotency: one clientId twice in a batch saves once", async (w) => {
    const e = w.entry();
    const same = await w.send([e, e, { ...e, quantity: "9" }]);
    eq(same.map(said).join(), "accepted,duplicate,CLIENT_ID_CONFLICT", "results");
    eq(await w.saved(), 1, "one row");
  });

  dbCheck("idempotency: a retry that races the first request is a duplicate, not a second row", async (w) => {
    const e = w.entry();
    const first = (await w.send([e]))[0];
    const again = (await w.send([e], w.staff, blindOnce(w.tx)))[0];
    eq(said(again), "duplicate", "raced");
    eq(idOf(again), idOf(first), "same row");
    const changed = (await w.send([{ ...e, quantity: "8" }], w.staff, blindOnce(w.tx)))[0];
    eq(said(changed), "CLIENT_ID_CONFLICT", "raced with other content");
    eq(await w.saved(), 1, "one row");
  });

  // ---------- location checks ----------
  dbCheck("check ownership: another user's, a blocked one and an unknown one are refused", async (w) => {
    const other = await w.person("STAFF");
    eq(said(await w.one({ geoCheckId: await w.geoCheck(other) })), "GEO_CHECK_INVALID", "other user");
    eq(said(await w.one({ geoCheckId: "nope" })), "GEO_CHECK_INVALID", "unknown");
    for (const reason of ["OUTSIDE", "DENIED", "UNAVAILABLE", "EXEMPT"] as const) {
      eq(said(await w.one({ geoCheckId: await w.geoCheck(w.staff, { reason, insideFence: false }) })), "GEO_CHECK_INVALID", reason);
    }
    for (const role of ["MANAGER", "OWNER"] as const) {
      const boss = await w.person(role);
      eq(said(await w.one({ geoCheckId: await w.geoCheck(boss) }, boss)), "accepted", `${role} EXEMPT`);
    }
  });

  dbCheck("check ownership: same user + same device + earlier session is accepted, stored under that session", async (w) => {
    await w.tx.session.update({ where: { id: w.staff.sessionId }, data: { revokedAt: new Date() } });
    const now = { ...w.staff, sessionId: await w.session(w.staff.id, w.staff.deviceId) };
    const result = await w.one({}, now);
    eq(said(result), "accepted", "earlier session");
    const row = await w.tx.countEntry.findUniqueOrThrow({ where: { id: idOf(result) } });
    eq(row.sessionId, w.staff.sessionId, "the check's session");
  });

  dbCheck("check ownership: same user + other device is rejected", async (w) => {
    const phone2 = await w.device(w.staff.id, "STAFF");
    const elsewhere = { ...w.staff, deviceId: phone2.id, sessionId: await w.session(w.staff.id, phone2.id) };
    eq(said(await w.one({}, elsewhere)), "GEO_CHECK_INVALID", "other device");
    eq(await w.saved(), 0, "nothing saved");
  });

  dbCheck("window: from 5 minutes before the check to 2 hours after, and not in the future", async (w) => {
    const at = async (checkAgo: number, countedAgo: number) => {
      const geoCheckId = await w.geoCheck(w.staff, { createdAt: ago(checkAgo) });
      return said(await w.one({ geoCheckId, countedAt: ago(countedAgo).toISOString() }));
    };
    eq(await at(HOUR, HOUR + 4 * MIN), "accepted", "4 min before");
    eq(await at(HOUR, HOUR + 6 * MIN), "GEO_CHECK_EXPIRED", "6 min before");
    eq(await at(3 * HOUR, HOUR + MIN), "accepted", "1 h 59 after");
    eq(await at(3 * HOUR, HOUR - MIN), "GEO_CHECK_EXPIRED", "2 h 01 after");
    eq(await at(0, -4 * MIN), "accepted", "phone 4 min fast");
    eq(await at(0, -6 * MIN), "COUNTED_AT_FUTURE", "phone 6 min fast");
  });

  // ---------- corrections ----------
  dbCheck("corrections: append a row that keeps the original countedAt and leaves the original alone", async (w) => {
    const then = ago(HOUR);
    const early = await w.geoCheck(w.staff, { createdAt: then });
    const first = idOf(await w.one({ geoCheckId: early, countedAt: then.toISOString() }));
    const fixEntry = w.entry({ supersedesId: first, quantity: "7" });
    const fixed = idOf((await w.send([fixEntry]))[0]);
    const [before, after] = await Promise.all([first, fixed].map((id) => w.tx.countEntry.findUniqueOrThrow({ where: { id } })));
    eq(before.quantity?.toString(), "5", "original untouched");
    eq(after.quantity?.toString(), "7", "correction");
    eq(after.countedAt.toISOString(), then.toISOString(), "inherited countedAt");
    eq(after.receivedAt.getTime() > before.countedAt.getTime() + 30 * MIN, true, "receivedAt is when it was made");
    eq(after.geoCheckId, w.staffCheck, "the correction's own check");
    eq(said((await w.send([fixEntry]))[0]), "duplicate", "resend");
  });

  dbCheck("corrections: one per entry; a second one is pointed at the latest", async (w) => {
    const first = idOf(await w.one());
    const second = idOf(await w.one({ supersedesId: first, quantity: "6" }));
    const third = idOf(await w.one({ supersedesId: second, quantity: "7" }));
    const late = await w.one({ supersedesId: first, quantity: "8" });
    eq(said(late), "ALREADY_CORRECTED", "already corrected");
    eq(late.status === "rejected" && late.latestId, third, "latest of the chain");
    const raced = await w.send([w.entry({ supersedesId: third, quantity: "1" }), w.entry({ supersedesId: third, quantity: "2" })]);
    eq(raced.map(said).join(), "accepted,ALREADY_CORRECTED", "two in one batch");
    eq(raced[1].status === "rejected" && raced[1].latestId, idOf(raced[0]), "latest");
  });

  dbCheck("corrections: a correction that races another is refused by the unique link", async (w) => {
    const first = idOf(await w.one());
    const winner = idOf(await w.one({ supersedesId: first, quantity: "6" }));
    const hidden = blindTargets(w.tx);
    const loser = (await w.send([w.entry({ supersedesId: first, quantity: "7" })], w.staff, hidden))[0];
    eq(said(loser), "ALREADY_CORRECTED", "raced");
    eq(loser.status === "rejected" && loser.latestId, winner, "latest");
    eq(await w.saved(), 2, "two rows");
  });

  dbCheck("corrections: own entries, same product, within today and the two days before", async (w) => {
    const eggs = await w.product("eggs");
    const first = idOf(await w.one());
    const other = await w.person("STAFF");
    eq(said(await w.one({ supersedesId: first, geoCheckId: await w.geoCheck(other) }, other)), "SUPERSEDE_NOT_FOUND", "not theirs");
    eq(said(await w.one({ supersedesId: first, productId: eggs.id })), "SUPERSEDE_NOT_FOUND", "other product");
    eq(said(await w.one({ supersedesId: "nope" })), "SUPERSEDE_NOT_FOUND", "unknown");
    const old = await w.tx.countEntry.create({
      data: {
        clientId: randomUUID(),
        storeId: store.id,
        productId: w.tortillas.id,
        userId: w.staff.id,
        sessionId: w.staff.sessionId,
        quantity: 1,
        countedAt: ago(4 * 24 * HOUR),
      },
    });
    eq(said(await w.one({ supersedesId: old.id })), "CORRECTION_WINDOW_CLOSED", "4 days old");
  });

  dbCheck("submit: what the screen builds from a draft is what the server accepts and stores", async (w) => {
    const cases = await w.product("cases", { packSize: 24 });
    const cant = await w.product("cant");
    let draft = emptyDraft();
    const type = (id: string, patch: object) =>
      (draft = applyEdit(draft, { id, countUnit: "bags" }, patch, { geoCheckId: w.staffCheck, now: new Date(), newId: randomUUID }));
    type(cases.id, { full: "2", loose: "5" });
    type(w.tortillas.id, { loose: "2,5" });
    type(cant.id, { cantCount: true });
    const { send } = buildSubmission(
      [{ id: cases.id, countUnit: "bags", packSize: "24" }, { id: w.tortillas.id, countUnit: "bags", packSize: null }, { id: cant.id, countUnit: "bags", packSize: null }],
      draft,
    );
    const results = await w.send(send);
    eq(results.map(said).join(), "accepted,accepted,accepted", "accepted");
    const rows = await Promise.all(results.map((r) => w.tx.countEntry.findUniqueOrThrow({ where: { id: idOf(r) } })));
    eq(rows.map((r) => `${r.quantity?.toString() ?? "-"}/${r.notCounted}`).join(), "53/false,2.5/false,-/true", "stored");
  });

  dbCheck("recent: own entries from three days, one item per chain, latest value first", async (w) => {
    const eggs = await w.product("eggs", { sortOrder: 2, par: 6 });
    const first = idOf(await w.one({ quantity: "5" }));
    const second = idOf(await w.one({ supersedesId: first, quantity: "6" }));
    await w.one({ supersedesId: second, quantity: "7" });
    await w.one({ productId: eggs.id, quantity: null, notCounted: true });
    const other = await w.person("STAFF");
    await w.one({ geoCheckId: await w.geoCheck(other) }, other);
    await w.tx.countEntry.create({
      data: { clientId: randomUUID(), storeId: store.id, productId: w.tortillas.id, userId: w.staff.id, sessionId: w.staff.sessionId, quantity: 1, countedAt: ago(4 * 24 * HOUR) },
    });
    await w.tx.store.update({ where: { id: store.id }, data: { showParToStaff: false } });
    const mine = () => loadRecentCounts(w.tx, { id: w.staff.id, storeId: store.id, role: "STAFF" });

    const days = await mine();
    const items = days.flatMap((day) => day.locations.flatMap((l) => l.items));
    eq(items.length, 2, "one item per chain, nobody else's, nothing 4 days old");
    eq(items[0].latest.quantity, "7", "latest");
    eq(items[0].earlier.map((v) => v.quantity).join(), "6,5", "history, newest first");
    eq(items[1].latest.notCounted, true, "can't count");
    eq(items[1].countable, true, "countable");
    eq(JSON.stringify(days).includes('"par"'), false, "no par for STAFF");

    await w.tx.product.update({ where: { id: eggs.id }, data: { active: false } });
    const after = (await mine()).flatMap((day) => day.locations.flatMap((l) => l.items));
    eq(after[1].countable, false, "inactive product is read only");
  });

  // ---------- unit snapshot ----------
  const snapshot = async (w: World, id: string) => {
    const e = await w.tx.countEntry.findUniqueOrThrow({ where: { id }, select: { countUnit: true, packSize: true } });
    return `${e.countUnit} ${e.packSize?.toString() ?? "-"}`;
  };

  dbCheck("snapshot: an accepted entry stores the product's unit and pack size, not anything the phone sends", async (w) => {
    const boxed = await w.product("boxed", { sortOrder: 2, packSize: 24 });
    const sent = { ...w.entry({ productId: boxed.id }), packSize: "99" };
    eq(await snapshot(w, idOf((await w.send([sent]))[0])), "bags 24", "with a pack");
    eq(await snapshot(w, idOf(await w.one())), "bags -", "no pack");
  });

  dbCheck("snapshot: a later change to the product's unit leaves it, and recent counts shows the old unit", async (w) => {
    await w.tx.product.update({ where: { id: w.tortillas.id }, data: { packSize: 12 } });
    const id = idOf(await w.one());
    await w.tx.product.update({ where: { id: w.tortillas.id }, data: { countUnit: "pcs", packSize: null } });
    eq(await snapshot(w, id), "bags 12", "stored");
    const [day] = await loadRecentCounts(w.tx, { id: w.staff.id, storeId: store.id, role: "STAFF" });
    const item = day.locations[0].items[0];
    eq(`${item.latest.countUnit} ${item.latest.packSize}`, "bags 12", "shown");
    eq(item.product.countUnit, "pcs", "the product's unit today");
  });

  dbCheck("snapshot: a correction takes its own, and each value keeps its unit", async (w) => {
    const first = idOf(await w.one());
    await w.tx.product.update({ where: { id: w.tortillas.id }, data: { countUnit: "pcs", packSize: 6 } });
    const fixed = idOf(await w.one({ supersedesId: first, countUnit: "pcs", quantity: "30" }));
    eq(await snapshot(w, first), "bags -", "original");
    eq(await snapshot(w, fixed), "pcs 6", "correction");
    const [day] = await loadRecentCounts(w.tx, { id: w.staff.id, storeId: store.id, role: "STAFF" });
    const item = day.locations[0].items[0];
    eq([item.latest, ...item.earlier].map((v) => `${v.quantity} ${v.countUnit} ${v.packSize ?? "-"}`).join(), "30 pcs 6,5 bags -", "history");
  });

  dbCheck("snapshot: an entry without one is shown with the product's unit and pack size", async (w) => {
    await w.tx.product.update({ where: { id: w.tortillas.id }, data: { packSize: 12 } });
    await w.tx.countEntry.create({
      data: { clientId: randomUUID(), storeId: store.id, productId: w.tortillas.id, userId: w.staff.id, sessionId: w.staff.sessionId, quantity: 5, countedAt: new Date() },
    });
    const [day] = await loadRecentCounts(w.tx, { id: w.staff.id, storeId: store.id, role: "STAFF" });
    const { latest } = day.locations[0].items[0];
    eq(`${latest.countUnit} ${latest.packSize}`, "bags 12", "fallback");
  });

  dbCheck("snapshot: a duplicate resend does not alter it", async (w) => {
    const sent = w.entry();
    const id = idOf((await w.send([sent]))[0]);
    await w.tx.product.update({ where: { id: w.tortillas.id }, data: { countUnit: "pcs", packSize: 6 } });
    eq(said((await w.send([sent]))[0]), "duplicate", "resend");
    eq(await snapshot(w, id), "bags -", "unchanged");
    eq(await w.saved(), 1, "one row");
  });

  // ---------- catalog ----------
  dbCheck("catalog: countable products in shop order; STAFF get no par unless the store shows it", async (w) => {
    await w.product("second", { sortOrder: 2, par: 48, packSize: 24, needsReview: true });
    await w.tx.product.update({ where: { id: w.tortillas.id }, data: { par: 12 } });
    await w.product("no unit", { countUnit: null });
    await w.product("inactive", { active: false });
    const show = (on: boolean) => w.tx.store.update({ where: { id: store.id }, data: { showParToStaff: on } });
    const load = async (role: Role) => {
      const catalog = await loadCountCatalog(w.tx, { storeId: store.id, role });
      return { catalog, mine: catalog.locations.find((l) => l.id === w.location.id)?.products ?? [] };
    };

    await show(false);
    const staff = await load("STAFF");
    eq(staff.mine.map((p) => p.name.split(" ").pop()).join(), "tortillas,second", "countable only, in order");
    eq(staff.mine.some((p) => "par" in p), false, "no par key at all");
    eq(JSON.stringify(staff.catalog).includes('"par"'), false, "nowhere in the payload");
    eq(staff.catalog.uncountable, 0, "STAFF are not told");
    const manager = await load("MANAGER");
    eq(manager.mine.map((p) => p.par).join(), "12,48", "manager sees par");
    eq(manager.mine[1].packSize, "24", "pack size as a string");
    eq(manager.catalog.uncountable >= 1, true, "uncountable counted");

    await show(true);
    eq((await load("STAFF")).mine.map((p) => p.par).join(), "12,48", "setting on");
  });

  // ---------- start ----------
  dbCheck("start: STAFF get a check inside the fence and none outside; leaders always pass", async (w) => {
    await w.tx.store.update({ where: { id: store.id }, data: { geoLat: 31.76, geoLng: -106.49, geoRadiusMeters: 150 } });
    const fix = (lat: number) => ({ kind: "fix", lat, lng: -106.49, accuracy: 10, timestamp: Date.now() });
    const start = async (user: CountUser, lat: number) => {
      const r = await startCount(w.tx, user, { userId: user.id, geo: fix(lat) });
      if (!r.ok) throw new Error(r.error);
      return r.data;
    };
    const inside = await start(w.staff, 31.76);
    eq(inside.allowed, true, "inside");
    eq(said(await w.one({ geoCheckId: inside.geoCheckId as string })), "accepted", "its check is usable");
    const outside = await start(w.staff, 31.9);
    eq(outside.allowed, false, "outside");
    eq(outside.reason, "OUTSIDE", "reason");
    eq(outside.geoCheckId, null, "no id handed out");
    const boss = await w.person("MANAGER");
    const away = await start(boss, 31.9);
    eq(`${away.allowed} ${away.reason}`, "true EXEMPT", "manager anywhere");
    eq(await w.tx.geoCheck.count({ where: { userId: w.staff.id } }), 3, "every start is logged, blocked too");
    const wrong = await startCount(w.tx, w.staff, { userId: boss.id, geo: fix(31.76) });
    eq(!wrong.ok && wrong.error, "WRONG_USER", "wrong user");
  });
}

/** The client with the entries being corrected made to look untouched, as if another correction had not saved yet. */
function blindTargets(tx: Tx): Tx {
  let calls = 0;
  const countEntry = new Proxy(tx.countEntry, {
    get(target, key) {
      if (key !== "findMany") return Reflect.get(target, key);
      return async (args: Prisma.CountEntryFindManyArgs) => {
        const rows = await target.findMany(args);
        // The second findMany is the one that reads the entries being corrected.
        return ++calls === 2 ? rows.map((r) => ({ ...r, supersededBy: null })) : rows;
      };
    },
  });
  return new Proxy(tx, { get: (t, k) => (k === "countEntry" ? countEntry : Reflect.get(t, k)) });
}
/** The client whose first countEntry.findMany answers "nothing", as if the first request had not saved yet. */
function blindOnce(tx: Tx): Tx {
  let calls = 0;
  const countEntry = new Proxy(tx.countEntry, {
    get(target, key) {
      if (key !== "findMany") return Reflect.get(target, key);
      return (args: Prisma.CountEntryFindManyArgs) => (++calls === 1 ? Promise.resolve([]) : target.findMany(args));
    },
  });
  return new Proxy(tx, { get: (t, k) => (k === "countEntry" ? countEntry : Reflect.get(t, k)) });
}
