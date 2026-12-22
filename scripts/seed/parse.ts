// Pure CSV parser for the seed. No database, no network. See docs/SPRINT_PLAN.md section 6.
import { parse } from "csv-parse/sync";
import {
  AS_NEEDED_PATTERNS,
  CADENCE_WORDS,
  DEFAULT_LOCATION_NAME,
  FRACTION_DENOMINATORS,
  HEADER_NAMES,
  LOCATION_ALIASES,
  SUPPLIER_ALIASES,
  SUPPLIER_KINDS,
  UNKNOWN_SUPPLIER_KIND,
  type ReasonCode,
  type SupplierKindName,
} from "./config";

export type SeedCadence = "WEEKLY" | "BIWEEKLY" | "MONTHLY";
export type SuggestedOrderType = "AUTO" | "AS_NEEDED" | "TRACK_ONLY";

export interface SeedLocation {
  name: string;
  slug: string;
  sortOrder: number; // 1-based, in order of first appearance
}

export interface SeedSupplier {
  name: string;
  kind: SupplierKindName;
  primaryCount: number;
  alternateCount: number;
}

export interface SeedProduct {
  row: number; // 1-based line number in the CSV
  locationSlug: string;
  name: string;
  sortOrder: number; // 1-based within its location
  suppliers: string[]; // canonical names; first is primary
  par: string | null; // decimal string, e.g. "0.5"
  orderUnit: string | null;
  cadence: SeedCadence;
  /** Stored orderType is always TRACK_ONLY at import; this is what review should consider. */
  suggestedOrderType: SuggestedOrderType;
  notes: string | null;
  reasons: ReasonCode[];
  rawPlace: string;
  rawPar: string;
  nameOnly: boolean; // row had no place and no quantity
}

export interface SeedHeaderRow {
  row: number;
  raw: string;
  location: string;
}

export interface SeedParseResult {
  sourceFile: string;
  title: string;
  totalRows: number;
  locations: SeedLocation[];
  suppliers: SeedSupplier[];
  products: SeedProduct[];
  headers: SeedHeaderRow[];
  blankRows: number[];
  warnings: string[];
}

export class SeedParseError extends Error {}

/** Lowercase, drop quotes and colons, collapse whitespace. Used for alias and header lookups. */
export function normKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/["'“”‘’:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function slugify(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function titleCase(text: string): string {
  return text.toLowerCase().replace(/(^|\s)(\S)/g, (_, space: string, ch: string) => space + ch.toUpperCase());
}

/** Clean a header into a location name: drop the colon, merge aliases, title-case ALL CAPS. */
export function cleanLocationName(raw: string): string {
  const alias = LOCATION_ALIASES[normKey(raw)];
  if (alias) return alias;
  const cleaned = raw.replace(/\s*:\s*$/, "").replace(/\s+/g, " ").trim();
  const isAllCaps = cleaned === cleaned.toUpperCase() && /[A-Z]/.test(cleaned);
  return isAllCaps ? titleCase(cleaned) : cleaned;
}

interface ParsedQuantity {
  par: string | null;
  orderUnit: string | null;
  cadence: SeedCadence;
  reasons: ReasonCode[];
  note: string | null;
}

function formatDecimal(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

/** "<number> <unit>" with an optional "/month", "/mth" or "/biweekly" suffix, plus the agreed leniencies. */
export function parseQuantity(text: string): ParsedQuantity {
  const result: ParsedQuantity = { par: null, orderUnit: null, cadence: "WEEKLY", reasons: [], note: null };
  let rest = text.trim();
  if (!rest) {
    result.reasons.push("NO_PAR");
    return result;
  }

  const cadenceMatch = rest.match(/\s*\/\s*([A-Za-z-]+)\s*$/);
  if (cadenceMatch && CADENCE_WORDS[cadenceMatch[1].toLowerCase()]) {
    result.cadence = CADENCE_WORDS[cadenceMatch[1].toLowerCase()];
    rest = rest.slice(0, cadenceMatch.index).trim();
  }

  const unparsed = () => {
    result.reasons.push("PAR_UNPARSED");
    result.note = `Quantity from source (not parsed): "${text.trim()}"`;
    return result;
  };

  if (!rest) return unparsed();

  const fraction = rest.match(/^1\s*\/\s*(\d+)\s*([A-Za-z][A-Za-z .-]*)$/);
  if (fraction && FRACTION_DENOMINATORS.includes(Number(fraction[1]))) {
    result.par = formatDecimal(1 / Number(fraction[1]));
    result.orderUnit = fraction[2].trim().toLowerCase();
    result.reasons.push("PAR_FRACTION");
    return result;
  }

  const plain = rest.match(/^(\d+(?:\.\d+)?)\s*([A-Za-z][A-Za-z .-]*)?$/);
  if (plain) {
    result.par = formatDecimal(Number(plain[1]));
    result.orderUnit = plain[2] ? plain[2].trim().toLowerCase() : null;
    return result;
  }

  return unparsed();
}

interface ParsedPlace {
  suppliers: string[];
  unknown: string[];
  asteriskTokens: string[];
  reasons: ReasonCode[];
}

function parsePlace(place: string): ParsedPlace {
  const out: ParsedPlace = { suppliers: [], unknown: [], asteriskTokens: [], reasons: [] };
  const tokens = place.split("/").map((t) => t.trim()).filter(Boolean);
  for (const token of tokens) {
    const starred = /\*+\s*$/.test(token);
    const bare = token.replace(/\*+\s*$/, "").trim();
    if (starred) out.asteriskTokens.push(token);
    const known = SUPPLIER_ALIASES[normKey(bare)];
    const name = known ?? bare;
    if (!known) out.unknown.push(bare);
    if (!out.suppliers.includes(name)) out.suppliers.push(name);
  }
  if (out.suppliers.length === 0) out.reasons.push("NO_SUPPLIER");
  if (out.unknown.length > 0) out.reasons.push("UNKNOWN_SUPPLIER");
  if (out.asteriskTokens.length > 0) out.reasons.push("SUPPLIER_ASTERISK");
  return out;
}

export function parseSeedCsv(csvText: string, sourceFile: string): SeedParseResult {
  let records: { row: string[]; line: number }[];
  try {
    records = (
      parse(csvText, {
        bom: true,
        relax_column_count: false,
        skip_empty_lines: false,
        info: true,
      }) as unknown as { record: string[]; info: { lines: number } }[]
    ).map((r) => ({ row: r.record, line: r.info.lines }));
  } catch (err) {
    throw new SeedParseError(`CSV could not be read: ${(err as Error).message}`);
  }

  if (records.length < 3) throw new SeedParseError("CSV has no data rows (expected a title row, a header row, then data).");
  const [titleRec, headerRec, ...dataRecs] = records;
  const headerCells = headerRec.row.map((c) => c.trim().toLowerCase());
  if (headerCells[0] !== "name of product" || headerCells[1] !== "place") {
    throw new SeedParseError(
      `Row ${headerRec.line}: expected header "NAME OF PRODUCT,PLACE,..." but found "${headerRec.row.join(",")}".`,
    );
  }

  const locations: SeedLocation[] = [];
  const locationBySlug = new Map<string, SeedLocation>();
  const countsInLocation = new Map<string, number>();
  const products: SeedProduct[] = [];
  const headers: SeedHeaderRow[] = [];
  const blankRows: number[] = [];
  const warnings: string[] = [];
  const headerKeys = new Set(HEADER_NAMES.map(normKey));
  let currentSlug: string | null = null;

  const useLocation = (name: string): SeedLocation => {
    let slug = slugify(name);
    let loc = locationBySlug.get(slug);
    if (!loc) {
      loc = { name, slug, sortOrder: locations.length + 1 };
      locations.push(loc);
      locationBySlug.set(slug, loc);
    }
    return loc;
  };

  for (const { row, line } of dataRecs) {
    const [rawName, rawPlace, rawPar, rawHas] = row;
    const name = rawName.trim();
    let place = rawPlace.trim();
    let par = rawPar.trim();
    const has = rawHas.trim();

    if (!name && !place && !par && !has) {
      blankRows.push(line);
      continue;
    }
    if (!name) throw new SeedParseError(`Row ${line}: has data but no product name.`);

    const nameOnly = !place && !par && !has;
    const endsWithColon = /:\s*$/.test(name);
    if (endsWithColon && !nameOnly) {
      throw new SeedParseError(`Row ${line}: "${name}" ends with ":" but has other columns filled in.`);
    }
    if (nameOnly && (endsWithColon || headerKeys.has(normKey(name)))) {
      const loc = useLocation(cleanLocationName(name));
      currentSlug = loc.slug;
      headers.push({ row: line, raw: name, location: loc.name });
      continue;
    }

    if (!currentSlug) currentSlug = useLocation(DEFAULT_LOCATION_NAME).slug;

    const reasons: ReasonCode[] = ["UNITS_UNCONFIRMED"];
    const notes: string[] = [];

    // A tab inside the place column: "Sams<TAB>2 Boxes" is supplier plus quantity.
    if (place.includes("\t")) {
      const [left, ...restParts] = place.split("\t");
      const extra = restParts.join(" ").trim();
      notes.push(`Place column had a tab: "${place.replace(/\t/g, "\\t")}"`);
      place = left.trim();
      if (extra && !par) par = extra;
      else if (extra) notes.push(`Extra text after the tab was not used: "${extra}"`);
      reasons.push("TAB_IN_PLACE");
    }

    const placeInfo = parsePlace(place);
    reasons.push(...placeInfo.reasons);
    if (placeInfo.asteriskTokens.length > 0) {
      notes.push(`Source marked the supplier with *: ${placeInfo.asteriskTokens.join(", ")}`);
    }
    if (placeInfo.unknown.length > 0) {
      warnings.push(`Row ${line}: unknown supplier "${placeInfo.unknown.join('", "')}" (created as-is).`);
    }

    const quantity = parseQuantity(par);
    reasons.push(...quantity.reasons);
    if (quantity.note) notes.push(quantity.note);

    const asNeeded = AS_NEEDED_PATTERNS.some((p) => p.test(name));
    if (asNeeded) reasons.push("SUGGEST_AS_NEEDED");
    const suggestedOrderType: SuggestedOrderType = asNeeded ? "AS_NEEDED" : quantity.par !== null ? "AUTO" : "TRACK_ONLY";

    const sortOrder = (countsInLocation.get(currentSlug) ?? 0) + 1;
    countsInLocation.set(currentSlug, sortOrder);

    products.push({
      row: line,
      locationSlug: currentSlug,
      name,
      sortOrder,
      suppliers: placeInfo.suppliers,
      par: quantity.par,
      orderUnit: quantity.orderUnit,
      cadence: quantity.cadence,
      suggestedOrderType,
      notes: notes.length ? notes.join("; ") : null,
      reasons,
      rawPlace: rawPlace.trim(),
      rawPar: rawPar.trim(),
      nameOnly,
    });
  }

  const dupes = new Map<string, number>();
  for (const p of products) {
    const key = `${p.locationSlug}|${p.name.toLowerCase()}`;
    if (dupes.has(key)) warnings.push(`Row ${p.row}: "${p.name}" repeats row ${dupes.get(key)} in the same location.`);
    else dupes.set(key, p.row);
  }

  const supplierMap = new Map<string, SeedSupplier>();
  for (const p of products) {
    p.suppliers.forEach((name, i) => {
      let s = supplierMap.get(name);
      if (!s) {
        s = { name, kind: SUPPLIER_KINDS[name] ?? UNKNOWN_SUPPLIER_KIND, primaryCount: 0, alternateCount: 0 };
        supplierMap.set(name, s);
      }
      if (i === 0) s.primaryCount += 1;
      else s.alternateCount += 1;
    });
  }

  return {
    sourceFile,
    title: titleRec.row[0].trim(),
    totalRows: records.length,
    locations,
    suppliers: [...supplierMap.values()].sort((a, b) => b.primaryCount + b.alternateCount - (a.primaryCount + a.alternateCount) || a.name.localeCompare(b.name)),
    products,
    headers,
    blankRows,
    warnings,
  };
}
