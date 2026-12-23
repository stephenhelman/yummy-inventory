// Store settings rules (Sprint 4 task 6). Pure: no database, no browser, so the screens, the server and the
// checks all use the same parsing.
import { MAX_ACCURACY_METERS, MAX_RADIUS_METERS, MIN_RADIUS_METERS } from "@/lib/geo/fence";
import type { Issue } from "./product-rules";

export { MAX_ACCURACY_METERS, MAX_RADIUS_METERS, MIN_RADIUS_METERS };

/** A "Use my current location" reading may be a few minutes old by the time the Owner taps Save; older than this is retaken. */
export const GEO_SAVE_MAX_READING_AGE_MS = 10 * 60_000;
export const MAX_RECIPIENTS = 10;
export const DEFAULT_RADIUS_METERS = 150;
export const REPORT_MINUTES = [0, 15, 30, 45] as const;

export type Parsed<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

// ---------- geofence ----------

/** Everything is a string: what an <input> holds, so it can cross the browser/server boundary. */
export interface GeoFormState {
  lat: string;
  lng: string;
  radius: string;
  /** "device" = the numbers came from "Use my current location"; "typed" = the Owner typed or edited them. */
  source: "device" | "typed";
  /** The reading's accuracy in meters and when it was taken (ms since 1970). Only used when source is "device". */
  accuracy: string;
  readingAt: string;
}

export interface GeoInputValue {
  lat: number;
  lng: number;
  radiusMeters: number;
  /** Present only for a device reading. */
  accuracyMeters?: number;
}

/** "31.7619", "31,7619" and " -106.485 " are all fine; anything else is not a coordinate. */
export function parseCoordinate(raw: unknown, max: number): number | null {
  if (typeof raw !== "string") return null;
  let v = raw.trim();
  if (!v.includes(".")) v = v.replace(",", ".");
  if (!/^-?\d{1,3}(\.\d{1,12})?$/.test(v)) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > max) return null;
  return Math.round(n * 1e6) / 1e6; // about 0.1 m
}

export function parseGeoForm(raw: unknown, now: Date = new Date()): Parsed<GeoInputValue> {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  const lat = parseCoordinate(r.lat, 90);
  const lng = parseCoordinate(r.lng, 180);
  if (lat === null) issues.push({ field: "lat", code: "LAT_INVALID" });
  if (lng === null) issues.push({ field: "lng", code: "LNG_INVALID" });

  const radiusText = typeof r.radius === "string" ? r.radius.trim() : "";
  const radius = /^\d{1,5}$/.test(radiusText) ? Number(radiusText) : NaN;
  if (!Number.isInteger(radius) || radius < MIN_RADIUS_METERS || radius > MAX_RADIUS_METERS) {
    issues.push({ field: "radius", code: "RADIUS_INVALID" });
  }

  let accuracyMeters: number | undefined;
  if (r.source === "device") {
    // An unknown accuracy is treated like a poor one: we only trust a reading we can measure.
    const accuracy = typeof r.accuracy === "string" && r.accuracy.trim() !== "" ? Number(r.accuracy) : NaN;
    if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > MAX_ACCURACY_METERS) {
      issues.push({ field: "accuracy", code: "ACCURACY_TOO_POOR" });
    } else {
      accuracyMeters = accuracy;
    }
    const at = typeof r.readingAt === "string" ? Number(r.readingAt) : NaN;
    const age = now.getTime() - at;
    if (!Number.isFinite(at) || age > GEO_SAVE_MAX_READING_AGE_MS || age < -60_000) {
      issues.push({ field: "accuracy", code: "READING_STALE" });
    }
  }

  if (issues.length > 0 || lat === null || lng === null) return { ok: false, issues };
  return { ok: true, value: { lat, lng, radiusMeters: radius, ...(accuracyMeters !== undefined ? { accuracyMeters } : {}) } };
}

// ---------- weekly report schedule ----------

export interface ReportFormState {
  active: boolean;
  sendDay: string; // 0 = Sunday
  sendHour: string; // 0-23
  sendMinute: string; // 0-59 (the screen offers 00, 15, 30, 45)
  /** One address per line, or separated by commas or spaces. */
  recipients: string;
}

export interface ReportValue {
  active: boolean;
  sendDay: number;
  sendHour: number;
  sendMinute: number;
  recipients: string[];
}

const EMAIL = /^[^\s@,;<>()"]+@[^\s@,;<>()"]+\.[^\s@,;<>()"]+$/;

/** Split, trim, lower-case and de-duplicate. Returns the cleaned list and whether every item looked like an address. */
export function parseRecipients(raw: unknown): { list: string[]; allValid: boolean } {
  const text = typeof raw === "string" ? raw : "";
  const seen = new Set<string>();
  const list: string[] = [];
  let allValid = true;
  for (const piece of text.split(/[\s,;]+/)) {
    const email = piece.trim().toLowerCase();
    if (!email) continue;
    if (email.length > 254 || !EMAIL.test(email)) allValid = false;
    if (seen.has(email)) continue;
    seen.add(email);
    list.push(email);
  }
  return { list, allValid };
}

const intIn = (raw: unknown, min: number, max: number): number | null => {
  if (typeof raw !== "string" || !/^\d{1,2}$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= min && n <= max ? n : null;
};

export function parseReportForm(raw: unknown): Parsed<ReportValue> {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  const sendDay = intIn(r.sendDay, 0, 6);
  const sendHour = intIn(r.sendHour, 0, 23);
  const sendMinute = intIn(r.sendMinute, 0, 59);
  if (sendDay === null) issues.push({ field: "sendDay", code: "SCHEDULE_INVALID" });
  if (sendHour === null) issues.push({ field: "sendHour", code: "SCHEDULE_INVALID" });
  if (sendMinute === null) issues.push({ field: "sendMinute", code: "SCHEDULE_INVALID" });

  const { list, allValid } = parseRecipients(r.recipients);
  if (!allValid) issues.push({ field: "recipients", code: "EMAIL_INVALID" });
  else if (list.length > MAX_RECIPIENTS) issues.push({ field: "recipients", code: "TOO_MANY_RECIPIENTS" });
  const active = r.active === true;
  // A report with nobody to send it to cannot be switched on.
  if (active && list.length === 0 && allValid) issues.push({ field: "recipients", code: "RECIPIENTS_REQUIRED" });

  if (issues.length > 0 || sendDay === null || sendHour === null || sendMinute === null) return { ok: false, issues };
  return { ok: true, value: { active, sendDay, sendHour, sendMinute, recipients: list } };
}

export function reportToForm(row: { active: boolean; sendDay: number; sendHour: number; sendMinute: number; recipients: string[] } | null): ReportFormState {
  if (!row) return { active: false, sendDay: "0", sendHour: "20", sendMinute: "0", recipients: "" };
  return {
    active: row.active,
    sendDay: String(row.sendDay),
    sendHour: String(row.sendHour),
    sendMinute: String(row.sendMinute),
    recipients: row.recipients.join("\n"),
  };
}

// ---------- store options ----------

/** The one switch on the main settings screen. Strict: anything but a real boolean is refused. */
export function parseStoreOptions(raw: unknown): Parsed<{ showParToStaff: boolean }> {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (typeof r.showParToStaff !== "boolean") return { ok: false, issues: [{ field: "showParToStaff", code: "SETTING_INVALID" }] };
  return { ok: true, value: { showParToStaff: r.showParToStaff } };
}
