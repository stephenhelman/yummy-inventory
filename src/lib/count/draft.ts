// Unsent input (docs/SPRINT_PLAN.md section 4, "Count sessions"). Pure: the rules for what is kept on the
// phone. draft-storage.ts puts it in localStorage; Sprint 6 swaps that for IndexedDB and keeps this shape.

export const DRAFT_VERSION = 1;
export const draftKey = (userId: string) => `count-drafts:v${DRAFT_VERSION}:${userId}`;

export interface DraftCheck {
  locationId: string;
  geoCheckId: string;
  /** Phone time (ms) when the check passed. */
  checkedAt: number;
}

export interface DraftValues {
  /** The text as typed. */
  full: string;
  loose: string;
  cantCount: boolean;
}

export interface DraftEntry extends DraftValues {
  productId: string;
  clientId: string;
  countedAt: string;
  /** The check that was valid when this was typed. */
  geoCheckId: string;
  /** The unit the person saw. */
  countUnit: string;
}

export interface Draft {
  version: typeof DRAFT_VERSION;
  check: DraftCheck | null;
  /** By product id. A product with nothing typed has no entry, and submits nothing. */
  entries: Record<string, DraftEntry>;
}

export const EMPTY_VALUES: DraftValues = { full: "", loose: "", cantCount: false };
export const emptyDraft = (): Draft => ({ version: DRAFT_VERSION, check: null, entries: {} });

/**
 * Apply a change to one product. Every change to a value gets a new clientId and time, and is stamped with
 * the current check. Clearing everything removes the entry.
 */
export function applyEdit(
  draft: Draft,
  product: { id: string; countUnit: string },
  patch: Partial<DraftValues>,
  stamp: { geoCheckId: string; now: Date; newId: () => string },
): Draft {
  const before = draft.entries[product.id];
  const values: DraftValues = {
    full: before?.full ?? "",
    loose: before?.loose ?? "",
    cantCount: before?.cantCount ?? false,
    ...patch,
  };
  const unchanged =
    before &&
    before.full === values.full &&
    before.loose === values.loose &&
    before.cantCount === values.cantCount &&
    before.countUnit === product.countUnit;
  if (unchanged) return draft;

  const entries = { ...draft.entries };
  if (values.full === "" && values.loose === "" && !values.cantCount) {
    delete entries[product.id];
  } else {
    entries[product.id] = {
      ...values,
      productId: product.id,
      clientId: stamp.newId(),
      countedAt: stamp.now.toISOString(),
      geoCheckId: stamp.geoCheckId,
      countUnit: product.countUnit,
    };
  }
  return { ...draft, entries };
}

/** "Still correct": the same value, confirmed again now, under the current check. */
export function restamp(draft: Draft, productId: string, stamp: { geoCheckId: string; now: Date; newId: () => string }): Draft {
  const entry = draft.entries[productId];
  if (!entry) return draft;
  const next = { ...entry, clientId: stamp.newId(), countedAt: stamp.now.toISOString(), geoCheckId: stamp.geoCheckId };
  return { ...draft, entries: { ...draft.entries, [productId]: next } };
}

const isText = (v: unknown): v is string => typeof v === "string";

/** Read what was stored. Anything unreadable or from another version is dropped, entry by entry. */
export function parseDraft(text: string | null): Draft {
  if (!text) return emptyDraft();
  try {
    const raw = JSON.parse(text) as Partial<Draft>;
    if (raw?.version !== DRAFT_VERSION) return emptyDraft();
    const draft = emptyDraft();
    const c = raw.check;
    if (c && isText(c.locationId) && isText(c.geoCheckId) && typeof c.checkedAt === "number") draft.check = c;
    for (const [id, e] of Object.entries(raw.entries ?? {})) {
      const strings = [e?.productId, e?.clientId, e?.countedAt, e?.geoCheckId, e?.countUnit, e?.full, e?.loose];
      if (strings.every(isText) && typeof e.cantCount === "boolean" && e.productId === id) draft.entries[id] = e;
    }
    return draft;
  } catch {
    return emptyDraft();
  }
}
