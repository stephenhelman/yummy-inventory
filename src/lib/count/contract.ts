// The wire format of POST /api/counts/start and /api/counts/sync. Types only: shared by the screen, the
// server and scripts/check-count.ts. Sprint 6 queues entries in front of /sync without changing this.

export interface StartRequest {
  /** Only checked against the session (a phone holding another person's drafts). Never trusted. */
  userId: string;
  /** What the browser reported: see GeoInput in src/lib/geo/fence.ts. */
  geo: unknown;
}

export interface StartResponse {
  allowed: boolean;
  reason: "OK" | "OUTSIDE" | "DENIED" | "UNAVAILABLE" | "EXEMPT";
  detail: string | null;
  /** Null when not allowed. */
  geoCheckId: string | null;
  serverTime: string;
}

export interface SyncEntry {
  /** UUID made on the phone. A new one for every change to a value. */
  clientId: string;
  productId: string;
  geoCheckId: string;
  /** Count units, as a plain string. Null when notCounted. */
  quantity: string | null;
  notCounted: boolean;
  /** The count unit the person saw. */
  countUnit: string;
  /** ISO time, by the phone. */
  countedAt: string;
  supersedesId: string | null;
}

export interface SyncRequest {
  userId: string;
  entries: SyncEntry[];
}

export type RejectCode =
  | "INVALID"
  | "QUANTITY_INVALID"
  | "PRODUCT_NOT_COUNTABLE"
  | "UNIT_CHANGED"
  | "GEO_CHECK_INVALID"
  | "GEO_CHECK_EXPIRED"
  | "COUNTED_AT_FUTURE"
  | "SUPERSEDE_NOT_FOUND"
  | "ALREADY_CORRECTED"
  | "CORRECTION_WINDOW_CLOSED"
  | "CLIENT_ID_CONFLICT";

export type SyncResult =
  /** `duplicate` means it was already saved: treat it as success. */
  | { clientId: string; status: "accepted" | "duplicate"; id: string }
  | { clientId: string; status: "rejected"; code: RejectCode; latestId?: string };

export interface SyncResponse {
  results: SyncResult[];
  serverTime: string;
}

/** Whole-request failures, with their HTTP status. */
export type RequestError = "BAD_REQUEST" | "UNAUTHORIZED" | "FORBIDDEN" | "WRONG_USER" | "TOO_MANY";
