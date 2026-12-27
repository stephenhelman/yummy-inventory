// Server side of counting (docs/SPRINT_PLAN.md section 4, "Count sessions"). Takes the database client and
// the signed-in user, so scripts can run it inside a transaction. Nothing from the browser decides who the
// person is, what their role is or where they are.
import { Prisma } from "@/generated/prisma/client";
import type { Role } from "@/generated/prisma/client";
import type { DbClient } from "@/lib/auth/audit";
import { recordCountStartCheck } from "@/lib/auth/geo";
import type { RejectCode, RequestError, StartResponse, SyncResponse, SyncResult } from "./contract";
import {
  COUNTABLE_WHERE,
  MAX_BATCH,
  acceptsCheckReason,
  canStillCorrect,
  checkBelongsTo,
  isInFuture,
  parseQuantityString,
  withinCheckWindow,
} from "./rules";

export interface CountUser {
  id: string;
  storeId: string;
  role: Role;
  sessionId: string;
  deviceId: string;
}

export type CountOutcome<T> = { ok: true; data: T } | { ok: false; error: RequestError };

const asObject = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** The fence check at "Start counting". Writes one GeoCheck, allowed or not. */
export async function startCount(
  client: DbClient,
  user: CountUser,
  body: unknown,
  now: Date = new Date(),
): Promise<CountOutcome<StartResponse>> {
  const request = asObject(body);
  if (!request || !isId(request.userId)) return { ok: false, error: "BAD_REQUEST" };
  if (request.userId !== user.id) return { ok: false, error: "WRONG_USER" };

  const check = await recordCountStartCheck(client, user, user.sessionId, request.geo, now);
  return {
    ok: true,
    data: {
      allowed: check.allowed,
      reason: check.reason,
      detail: check.detail,
      geoCheckId: check.allowed ? check.geoCheckId : null,
      serverTime: now.toISOString(),
    },
  };
}

interface ParsedEntry {
  clientId: string;
  productId: string;
  geoCheckId: string;
  quantity: Prisma.Decimal | null;
  notCounted: boolean;
  countUnit: string;
  countedAt: Date;
  supersedesId: string | null;
}

function parseEntry(raw: Record<string, unknown>): ParsedEntry | RejectCode {
  const { clientId, productId, geoCheckId, quantity, notCounted, countUnit, countedAt, supersedesId } = raw;
  if (typeof clientId !== "string" || !UUID.test(clientId)) return "INVALID";
  if (!isId(productId) || !isId(geoCheckId) || typeof notCounted !== "boolean") return "INVALID";
  if (typeof countUnit !== "string" || countUnit === "") return "INVALID";
  if (supersedesId !== null && !isId(supersedesId)) return "INVALID";
  const at = typeof countedAt === "string" && ISO.test(countedAt) ? new Date(countedAt) : null;
  if (!at || Number.isNaN(at.getTime())) return "INVALID";

  let value: Prisma.Decimal | null = null;
  if (notCounted) {
    if (quantity !== null) return "QUANTITY_INVALID";
  } else {
    const q = parseQuantityString(quantity);
    if (q === null) return "QUANTITY_INVALID";
    value = new Prisma.Decimal(q.toString());
  }
  return { clientId, productId, geoCheckId, quantity: value, notCounted, countUnit, countedAt: at, supersedesId };
}

interface StoredContent {
  userId: string;
  productId: string;
  quantity: { toString(): string } | null;
  notCounted: boolean;
  supersedesId: string | null;
}

/**
 * Is this request the same count that is already stored? The check and the time are left out on purpose:
 * a retry after a new location check is still the same count, and a correction is stored with the
 * original's countedAt.
 */
function sameContent(stored: StoredContent, userId: string, raw: Record<string, unknown>): boolean {
  if (stored.userId !== userId || stored.productId !== raw.productId) return false;
  if (stored.notCounted !== raw.notCounted || stored.supersedesId !== (raw.supersedesId ?? null)) return false;
  if (stored.quantity === null) return raw.quantity === null;
  const sent = parseQuantityString(raw.quantity);
  return sent !== null && sent.eq(stored.quantity.toString());
}

const CONTENT = { id: true, clientId: true, userId: true, productId: true, quantity: true, notCounted: true, supersedesId: true } as const;

/** The newest entry of the chain that starts at `id`. */
async function latestInChain(client: DbClient, id: string): Promise<string> {
  let latest = id;
  for (;;) {
    const next = await client.countEntry.findUnique({ where: { supersedesId: latest }, select: { id: true } });
    if (!next) return latest;
    latest = next.id;
  }
}

/**
 * Save a batch of counts. Each entry is accepted, reported as a duplicate or rejected on its own; a bad one
 * never blocks the others. A clientId already stored is answered BEFORE any validation, so a retry after a
 * lost response succeeds even if the location check has since lapsed.
 */
export async function syncCounts(
  client: DbClient,
  user: CountUser,
  body: unknown,
  now: Date = new Date(),
): Promise<CountOutcome<SyncResponse>> {
  const request = asObject(body);
  if (!request || !isId(request.userId) || !Array.isArray(request.entries) || request.entries.length === 0) {
    return { ok: false, error: "BAD_REQUEST" };
  }
  if (request.userId !== user.id) return { ok: false, error: "WRONG_USER" };
  if (request.entries.length > MAX_BATCH) return { ok: false, error: "TOO_MANY" };

  // Without a clientId the phone cannot match a result to an entry, so that is a broken request.
  const raws: Record<string, unknown>[] = [];
  for (const item of request.entries) {
    const raw = asObject(item);
    if (!raw || !isId(raw.clientId)) return { ok: false, error: "BAD_REQUEST" };
    raws.push(raw);
  }
  const clientIds = raws.map((r) => r.clientId as string);

  const results: (SyncResult | null)[] = raws.map(() => null);
  const reject = (i: number, code: RejectCode, latestId?: string) => {
    results[i] = { clientId: clientIds[i], status: "rejected", code, ...(latestId ? { latestId } : {}) };
  };
  const answerStored = (i: number, stored: StoredContent & { id: string }, status: "accepted" | "duplicate") => {
    if (!sameContent(stored, user.id, raws[i])) return reject(i, "CLIENT_ID_CONFLICT");
    results[i] = { clientId: clientIds[i], status, id: stored.id };
  };

  // 1. Already stored.
  const stored = new Map(
    (await client.countEntry.findMany({ where: { clientId: { in: clientIds } }, select: CONTENT })).map((e) => [e.clientId, e]),
  );

  // 2. Shape. A clientId repeated inside one batch is judged against the first use of it, after saving.
  const firstUse = new Map<string, number>();
  const repeats: number[] = [];
  const fresh: { i: number; entry: ParsedEntry }[] = [];
  raws.forEach((raw, i) => {
    const existing = stored.get(clientIds[i]);
    if (existing) return answerStored(i, existing, "duplicate");
    if (firstUse.has(clientIds[i])) return repeats.push(i);
    firstUse.set(clientIds[i], i);
    const entry = parseEntry(raw);
    if (typeof entry === "string") return reject(i, entry);
    fresh.push({ i, entry });
  });

  // 3. Everything the rules need, in three queries.
  const [products, checks, targets] = await Promise.all([
    client.product.findMany({
      where: { ...COUNTABLE_WHERE, storeId: user.storeId, id: { in: fresh.map((f) => f.entry.productId) } },
      select: { id: true, countUnit: true, packSize: true },
    }),
    client.geoCheck.findMany({
      where: { id: { in: fresh.map((f) => f.entry.geoCheckId) } },
      select: {
        id: true,
        userId: true,
        sessionId: true,
        reason: true,
        createdAt: true,
        session: { select: { userId: true, deviceId: true } },
      },
    }),
    client.countEntry.findMany({
      where: { storeId: user.storeId, id: { in: fresh.flatMap((f) => f.entry.supersedesId ?? []) } },
      select: { id: true, userId: true, productId: true, countedAt: true, supersededBy: { select: { id: true } } },
    }),
  ]);
  const productById = new Map(products.map((p) => [p.id, p]));
  const checkById = new Map(checks.map((c) => [c.id, c]));
  const targetById = new Map(targets.map((t) => [t.id, t]));

  // 4. Rules.
  const rows: Prisma.CountEntryCreateManyInput[] = [];
  const pending: number[] = []; // request index of each row
  const corrected = new Set<string>();
  const secondCorrections: { i: number; target: string }[] = [];

  for (const { i, entry } of fresh) {
    const product = productById.get(entry.productId);
    if (!product) {
      reject(i, "PRODUCT_NOT_COUNTABLE");
      continue;
    }
    if (product.countUnit !== entry.countUnit) {
      reject(i, "UNIT_CHANGED");
      continue;
    }
    const check = checkById.get(entry.geoCheckId);
    if (!check || !checkBelongsTo(check, { userId: user.id, deviceId: user.deviceId }) || !acceptsCheckReason(check.reason, user.role)) {
      reject(i, "GEO_CHECK_INVALID");
      continue;
    }
    if (isInFuture(entry.countedAt, now)) {
      reject(i, "COUNTED_AT_FUTURE");
      continue;
    }
    if (!withinCheckWindow(entry.countedAt, check.createdAt)) {
      reject(i, "GEO_CHECK_EXPIRED");
      continue;
    }

    let countedAt = entry.countedAt;
    if (entry.supersedesId) {
      const target = targetById.get(entry.supersedesId);
      if (!target || target.userId !== user.id || target.productId !== entry.productId) {
        reject(i, "SUPERSEDE_NOT_FOUND");
        continue;
      }
      if (target.supersededBy) {
        reject(i, "ALREADY_CORRECTED", await latestInChain(client, target.id));
        continue;
      }
      if (!canStillCorrect(target.countedAt, now)) {
        reject(i, "CORRECTION_WINDOW_CLOSED");
        continue;
      }
      if (corrected.has(target.id)) {
        secondCorrections.push({ i, target: target.id });
        continue;
      }
      corrected.add(target.id);
      // A correction fixes what was observed then; receivedAt records when it was made.
      countedAt = target.countedAt;
    }

    rows.push({
      clientId: entry.clientId,
      storeId: user.storeId,
      productId: entry.productId,
      userId: user.id,
      sessionId: check.sessionId,
      geoCheckId: check.id,
      quantity: entry.quantity,
      notCounted: entry.notCounted,
      // Snapshot from the product row, never from the phone. A correction takes today's.
      countUnit: product.countUnit,
      packSize: product.packSize,
      supersedesId: entry.supersedesId,
      countedAt,
      receivedAt: now,
    });
    pending.push(i);
  }

  // 5. One insert. A row another request saved in the meantime is skipped, then read back to say why.
  if (rows.length > 0) {
    const inserted = new Map(
      (await client.countEntry.createManyAndReturn({ data: rows, skipDuplicates: true, select: { id: true, clientId: true } })).map(
        (e) => [e.clientId, e.id],
      ),
    );
    const skipped = pending.filter((i) => !inserted.has(clientIds[i]));
    const raced = new Map(
      skipped.length === 0
        ? []
        : (await client.countEntry.findMany({ where: { clientId: { in: skipped.map((i) => clientIds[i]) } }, select: CONTENT })).map(
            (e) => [e.clientId, e],
          ),
    );
    for (const i of pending) {
      const id = inserted.get(clientIds[i]);
      if (id) {
        results[i] = { clientId: clientIds[i], status: "accepted", id };
        continue;
      }
      const other = raced.get(clientIds[i]);
      if (other) answerStored(i, other, "duplicate");
      // Not our clientId, so the skip was the one-correction-per-entry constraint.
      else reject(i, "ALREADY_CORRECTED", await latestInChain(client, raws[i].supersedesId as string));
    }
  }

  for (const { i, target } of secondCorrections) reject(i, "ALREADY_CORRECTED", await latestInChain(client, target));

  for (const i of repeats) {
    const first = firstUse.get(clientIds[i]) as number;
    const outcome = results[first] as SyncResult;
    const a = raws[first];
    const b = raws[i];
    const same = ["productId", "quantity", "notCounted", "supersedesId"].every((k) => a[k] === b[k]);
    if (!same) reject(i, "CLIENT_ID_CONFLICT");
    else results[i] = outcome.status === "rejected" ? outcome : { ...outcome, status: "duplicate" };
  }

  return { ok: true, data: { results: results as SyncResult[], serverTime: now.toISOString() } };
}
