// Turning drafts into sync entries and applying the answers (docs/SPRINT_PLAN.md section 4). Pure: the
// network is passed in. An entry leaves the phone's draft only when the server says accepted or duplicate.
import { Prisma } from "@/generated/prisma/browser";
import type { RejectCode, SyncEntry, SyncResult } from "./contract";
import type { Draft, DraftEntry, DraftValues } from "./draft";
import { MAX_BATCH, combineQuantity, splitQuantity } from "./rules";

export interface SubmitProduct {
  id: string;
  countUnit: string;
  packSize: string | null;
}

/** Why a typed entry cannot be sent as it stands. */
export type Unsendable = "invalid" | "unit";

export function toSyncEntry(product: SubmitProduct, entry: DraftEntry): SyncEntry | Unsendable {
  if (entry.countUnit !== product.countUnit) return "unit";
  let quantity: string | null = null;
  if (!entry.cantCount) {
    const combined = combineQuantity(entry, product.packSize === null ? null : new Prisma.Decimal(product.packSize));
    if (combined.kind !== "ok") return "invalid";
    quantity = combined.quantity.toFixed();
  }
  return {
    clientId: entry.clientId,
    productId: entry.productId,
    geoCheckId: entry.geoCheckId,
    quantity,
    notCounted: entry.cantCount,
    countUnit: entry.countUnit,
    countedAt: entry.countedAt,
    supersedesId: null,
  };
}

/** What would be sent for these products, in their order. Untouched products send nothing. */
export function buildSubmission(products: SubmitProduct[], draft: Draft) {
  const send: SyncEntry[] = [];
  const broken: { productId: string; why: Unsendable }[] = [];
  for (const product of products) {
    const entry = draft.entries[product.id];
    if (!entry) continue;
    const result = toSyncEntry(product, entry);
    if (typeof result === "string") broken.push({ productId: product.id, why: result });
    else send.push(result);
  }
  return { send, broken };
}

// ---------- corrections ----------

type SavedValue = { quantity: string | null; countUnit: string };

/** The editor's starting text. A number saved in another unit is not carried over: it has to be typed again. */
export function correctionValues(product: { countUnit: string; packSize: string | null }, saved: SavedValue): DraftValues {
  if (saved.quantity === null) return { full: "", loose: "", cantCount: true };
  if (saved.countUnit !== product.countUnit) return { full: "", loose: "", cantCount: false };
  const q = new Prisma.Decimal(saved.quantity);
  // Today's pack size, so the two boxes add up to the same total.
  const split = splitQuantity(q, product.packSize === null ? null : new Prisma.Decimal(product.packSize));
  return split
    ? { full: split.full.toFixed(), loose: split.loose.toFixed(), cantCount: false }
    : { full: "", loose: q.toFixed(), cantCount: false };
}

/** Does the editor hold something different from what is saved, and sendable? */
export function isCorrection(product: SubmitProduct, entry: DraftEntry, saved: SavedValue): boolean {
  const next = toSyncEntry(product, entry);
  if (typeof next === "string") return false;
  if (next.quantity === null || saved.quantity === null) return next.quantity !== saved.quantity;
  // The same number in another unit is a different count.
  return saved.countUnit !== product.countUnit || !new Prisma.Decimal(next.quantity).eq(saved.quantity);
}

export interface Rejection {
  /** The rejected value. A later edit has another clientId, which retires the message. */
  clientId: string;
  code: RejectCode;
}

/** Apply one batch of answers. Returns the new draft, the products saved and the ones refused. */
export function applyResults(draft: Draft, sent: SyncEntry[], results: SyncResult[]) {
  const byId = new Map(sent.map((e) => [e.clientId, e]));
  const entries = { ...draft.entries };
  const saved: string[] = [];
  const rejected: Record<string, Rejection> = {};
  let check = draft.check;
  for (const result of results) {
    const entry = byId.get(result.clientId);
    if (!entry) continue;
    if (result.status === "rejected") {
      rejected[entry.productId] = { clientId: entry.clientId, code: result.code };
      // The server will not take this check: forget it, so the next input asks for a new one.
      const badCheck = result.code === "GEO_CHECK_INVALID" || result.code === "GEO_CHECK_EXPIRED";
      if (badCheck && check?.geoCheckId === entry.geoCheckId) check = null;
      continue;
    }
    saved.push(entry.productId);
    // Edited while the request was on its way: that newer value is still unsent.
    if (entries[entry.productId]?.clientId === entry.clientId) delete entries[entry.productId];
  }
  return { draft: { ...draft, check, entries }, saved, rejected };
}

/** Give an entry a new clientId, keeping everything else. */
export function renameEntry(draft: Draft, from: string, to: string): Draft {
  const entry = Object.values(draft.entries).find((e) => e.clientId === from);
  if (!entry) return draft;
  return { ...draft, entries: { ...draft.entries, [entry.productId]: { ...entry, clientId: to } } };
}

export type PostOutcome =
  | { kind: "ok"; results: SyncResult[] }
  | { kind: "signedOut" }
  | { kind: "wrongUser" }
  | { kind: "network" };

/**
 * Send in batches of MAX_BATCH, reporting each as it is answered, so a failure part way keeps the rest.
 * A CLIENT_ID_CONFLICT is retried once under a new id. Returns why it stopped, or null when all were answered.
 */
export async function sendAll(
  entries: SyncEntry[],
  io: {
    post: (batch: SyncEntry[]) => Promise<PostOutcome>;
    newId: () => string;
    renamed: (from: string, to: string) => void;
    answered: (batch: SyncEntry[], results: SyncResult[]) => void;
  },
): Promise<Exclude<PostOutcome, { kind: "ok" }> | null> {
  for (let at = 0; at < entries.length; at += MAX_BATCH) {
    const batch = entries.slice(at, at + MAX_BATCH);
    const first = await io.post(batch);
    if (first.kind !== "ok") return first;

    const conflicts = new Set(
      first.results.filter((r) => r.status === "rejected" && r.code === "CLIENT_ID_CONFLICT").map((r) => r.clientId),
    );
    io.answered(batch, first.results.filter((r) => !conflicts.has(r.clientId)));
    if (conflicts.size === 0) continue;

    const again = batch
      .filter((e) => conflicts.has(e.clientId))
      .map((e) => {
        const clientId = io.newId();
        io.renamed(e.clientId, clientId);
        return { ...e, clientId };
      });
    const second = await io.post(again);
    if (second.kind !== "ok") return second;
    io.answered(again, second.results);
  }
  return null;
}
