// Location and supplier form input. Pure: used by the browser (live hints) and the server (the real check).
import { LIMITS, type Issue } from "./product-rules";

export const SUPPLIER_KINDS = ["IN_STORE", "ONLINE", "DELIVERY"] as const;
export type SupplierKindValue = (typeof SUPPLIER_KINDS)[number];

const str = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" ? null : t;
};

/** "Back Hall Racks" -> "back-hall-racks". Same rule the seed uses for location slugs. */
export function slugify(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The first free slug: "freezer", then "freezer-2", "freezer-3"... */
export function uniqueSlug(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = slugify(name) || "location";
  if (!used.has(base)) return base;
  for (let n = 2; ; n += 1) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

// ---------- locations ----------

export interface LocationFormState {
  name: string;
  nameEs: string;
  active: boolean;
}
export interface LocationInput {
  name: string;
  nameEs: string | null;
  active: boolean;
}

export function parseLocationInput(raw: unknown): { ok: true; value: LocationInput } | { ok: false; issues: Issue[] } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  const name = str(r.name);
  const nameEs = str(r.nameEs);
  if (!name) issues.push({ field: "name", code: "NAME_REQUIRED" });
  else if (name.length > LIMITS.name) issues.push({ field: "name", code: "NAME_TOO_LONG" });
  if (nameEs && nameEs.length > LIMITS.name) issues.push({ field: "nameEs", code: "NAME_TOO_LONG" });
  if (issues.length > 0 || !name) return { ok: false, issues };
  return { ok: true, value: { name, nameEs, active: r.active !== false } };
}

// ---------- suppliers ----------

export interface SupplierFormState {
  name: string;
  kind: string;
  notes: string;
  active: boolean;
}
export interface SupplierInput {
  name: string;
  kind: SupplierKindValue;
  notes: string | null;
  active: boolean;
}

export function parseSupplierInput(raw: unknown): { ok: true; value: SupplierInput } | { ok: false; issues: Issue[] } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  const name = str(r.name);
  const notes = str(r.notes);
  const kind = SUPPLIER_KINDS.find((k) => k === r.kind);
  if (!name) issues.push({ field: "name", code: "NAME_REQUIRED" });
  else if (name.length > LIMITS.name) issues.push({ field: "name", code: "NAME_TOO_LONG" });
  if (!kind) issues.push({ field: "kind", code: "KIND_INVALID" });
  if (notes && notes.length > LIMITS.notes) issues.push({ field: "notes", code: "NOTES_TOO_LONG" });
  if (issues.length > 0 || !name || !kind) return { ok: false, issues };
  return { ok: true, value: { name, kind, notes, active: r.active !== false } };
}
