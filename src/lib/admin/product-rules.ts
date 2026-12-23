// Product form input and rules. Pure: used by the browser (live hints) and the server (the real check).
//
// Two levels:
//   parseProductInput  LENIENT. Types and ranges only. What "Save" (and Back/Next) uses. A product can be
//                      half-done and still saved; it stays in the review queue.
//   reviewIssues       STRICT. What "Looks good" needs, per order type (docs/SPRINT_PLAN.md section 4):
//                        AUTO        countUnit, packSize, target > 0, a primary supplier
//                        AS_NEEDED   countUnit, a primary supplier
//                        TRACK_ONLY  countUnit
import { Prisma } from "@/generated/prisma/browser";
import { PAR_MAX } from "./par";

type D = InstanceType<typeof Prisma.Decimal>;

/** "2", "2.5" or "2,5" -> Decimal; anything else (signs, exponents, fractions, text) -> null. */
export function parseDecimalText(text: string): D | null {
  const cleaned = text.trim().replace(",", ".");
  return /^\d+(\.\d+)?$/.test(cleaned) ? new Prisma.Decimal(cleaned) : null;
}

export const CADENCES = ["WEEKLY", "BIWEEKLY", "MONTHLY"] as const;
export const ORDER_TYPES = ["AUTO", "AS_NEEDED", "TRACK_ONLY"] as const;
export type CadenceValue = (typeof CADENCES)[number];
export type OrderTypeValue = (typeof ORDER_TYPES)[number];

export const LIMITS = { name: 120, unit: 40, notes: 2000, alternates: 10 } as const;

export interface ProductInput {
  name: string;
  nameEs: string | null;
  locationId: string;
  orderUnit: string | null;
  countUnit: string | null;
  packSize: D | null;
  /** Target in BUY units (what the form edits). par is derived from it on save. */
  target: D | null;
  cadence: CadenceValue;
  orderType: OrderTypeValue;
  primarySupplierId: string | null;
  alternateSupplierIds: string[];
  notes: string | null;
  active: boolean;
}

export type IssueCode =
  | "NAME_REQUIRED"
  | "NAME_TOO_LONG"
  | "LOCATION_REQUIRED"
  | "UNIT_TOO_LONG"
  | "PACK_INVALID"
  | "TARGET_INVALID"
  | "PAR_TOO_LARGE"
  | "CADENCE_INVALID"
  | "ORDER_TYPE_INVALID"
  | "SUPPLIER_DUPLICATE"
  | "TOO_MANY_SUPPLIERS"
  | "SUPPLIER_NOT_FOUND"
  | "NOTES_TOO_LONG"
  // strict ("Looks good")
  | "COUNT_UNIT_REQUIRED"
  | "PACK_SIZE_REQUIRED"
  | "TARGET_REQUIRED"
  | "PRIMARY_SUPPLIER_REQUIRED"
  // locations and suppliers (places.ts)
  | "NAME_TAKEN"
  | "KIND_INVALID"
  | "LOCATION_HAS_PRODUCTS"
  | "SUPPLIER_IN_USE"
  // users and PINs (users.ts)
  | "ROLE_INVALID"
  | "LOCALE_INVALID"
  | "ROLE_NOT_ALLOWED"
  | "SELF_PROTECTED"
  | "LAST_OWNER"
  | "ROLE_CHANGE_NEEDS_PIN"
  | "PIN_NOT_DIGITS"
  | "PIN_WRONG_LENGTH"
  | "PIN_ALL_SAME"
  | "PIN_SEQUENCE"
  | "PIN_SAME_AS_OLD"
  | "PIN_MISMATCH"
  | "CURRENT_PIN_WRONG"
  | "ACCOUNT_LOCKED"
  // store settings (settings-rules.ts)
  | "LAT_INVALID"
  | "LNG_INVALID"
  | "RADIUS_INVALID"
  | "ACCURACY_TOO_POOR"
  | "READING_STALE"
  | "SCHEDULE_INVALID"
  | "EMAIL_INVALID"
  | "TOO_MANY_RECIPIENTS"
  | "RECIPIENTS_REQUIRED"
  | "SETTING_INVALID";

export interface Issue {
  field:
    | keyof ProductInput
    | "kind" | "role" | "locale" | "pin" | "currentPin" | "newPin" | "confirmPin"
    | "lat" | "lng" | "radius" | "accuracy" | "sendDay" | "sendHour" | "sendMinute" | "recipients" | "showParToStaff";
  code: IssueCode;
}

const str = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" ? null : t;
};

/** "" and missing -> null; otherwise a non-negative decimal or an error. */
function decimalField(v: unknown): { value: D | null; bad: boolean } {
  if (v === null || v === undefined) return { value: null, bad: false };
  if (typeof v !== "string" && typeof v !== "number") return { value: null, bad: true };
  const text = String(v).trim();
  if (text === "") return { value: null, bad: false };
  const parsed = parseDecimalText(text);
  return parsed ? { value: parsed, bad: false } : { value: null, bad: true };
}

export function parseProductInput(raw: unknown): { ok: true; value: ProductInput } | { ok: false; issues: Issue[] } {
  const issues: Issue[] = [];
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;

  const name = str(r.name);
  if (!name) issues.push({ field: "name", code: "NAME_REQUIRED" });
  else if (name.length > LIMITS.name) issues.push({ field: "name", code: "NAME_TOO_LONG" });

  const nameEs = str(r.nameEs);
  if (nameEs && nameEs.length > LIMITS.name) issues.push({ field: "nameEs", code: "NAME_TOO_LONG" });

  const locationId = str(r.locationId);
  if (!locationId) issues.push({ field: "locationId", code: "LOCATION_REQUIRED" });

  const orderUnit = str(r.orderUnit);
  const countUnit = str(r.countUnit);
  if (orderUnit && orderUnit.length > LIMITS.unit) issues.push({ field: "orderUnit", code: "UNIT_TOO_LONG" });
  if (countUnit && countUnit.length > LIMITS.unit) issues.push({ field: "countUnit", code: "UNIT_TOO_LONG" });

  const pack = decimalField(r.packSize);
  if (pack.bad || (pack.value && pack.value.lte(0))) issues.push({ field: "packSize", code: "PACK_INVALID" });
  else if (pack.value && pack.value.gt(PAR_MAX)) issues.push({ field: "packSize", code: "PAR_TOO_LARGE" });

  const target = decimalField(r.target);
  if (target.bad) issues.push({ field: "target", code: "TARGET_INVALID" });

  const cadence = typeof r.cadence === "string" && (CADENCES as readonly string[]).includes(r.cadence) ? (r.cadence as CadenceValue) : null;
  if (!cadence) issues.push({ field: "cadence", code: "CADENCE_INVALID" });
  const orderType =
    typeof r.orderType === "string" && (ORDER_TYPES as readonly string[]).includes(r.orderType) ? (r.orderType as OrderTypeValue) : null;
  if (!orderType) issues.push({ field: "orderType", code: "ORDER_TYPE_INVALID" });

  const primary = str(r.primarySupplierId);
  const altsRaw = Array.isArray(r.alternateSupplierIds) ? r.alternateSupplierIds : [];
  const alts = altsRaw.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim());
  if (alts.length > LIMITS.alternates) issues.push({ field: "alternateSupplierIds", code: "TOO_MANY_SUPPLIERS" });
  const all = primary ? [primary, ...alts] : alts;
  if (new Set(all).size !== all.length) issues.push({ field: "alternateSupplierIds", code: "SUPPLIER_DUPLICATE" });

  const notes = str(r.notes);
  if (notes && notes.length > LIMITS.notes) issues.push({ field: "notes", code: "NOTES_TOO_LONG" });

  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    value: {
      name: name as string,
      nameEs,
      locationId: locationId as string,
      orderUnit,
      countUnit,
      packSize: pack.value,
      target: target.value,
      cadence: cadence as CadenceValue,
      orderType: orderType as OrderTypeValue,
      primarySupplierId: primary,
      alternateSupplierIds: alts,
      notes,
      active: r.active === false ? false : true,
    },
  };
}

/** What is still missing for "Looks good". Empty list = ready. */
export function reviewIssues(input: ProductInput): Issue[] {
  const issues: Issue[] = [];
  if (!input.countUnit) issues.push({ field: "countUnit", code: "COUNT_UNIT_REQUIRED" });
  if (input.orderType === "AUTO") {
    if (!input.packSize || input.packSize.lte(0)) issues.push({ field: "packSize", code: "PACK_SIZE_REQUIRED" });
    if (!input.target || input.target.lte(0)) issues.push({ field: "target", code: "TARGET_REQUIRED" });
  }
  if ((input.orderType === "AUTO" || input.orderType === "AS_NEEDED") && !input.primarySupplierId) {
    issues.push({ field: "primarySupplierId", code: "PRIMARY_SUPPLIER_REQUIRED" });
  }
  return issues;
}

/** The order type the picker starts on for an unreviewed product (the reviewer can change it). */
export function suggestOrderType(args: { target: D | null; reasons: string[] }): OrderTypeValue {
  if (args.reasons.includes("SUGGEST_AS_NEEDED")) return "AS_NEEDED";
  if (args.target && args.target.gt(0)) return "AUTO";
  return "TRACK_ONLY";
}
