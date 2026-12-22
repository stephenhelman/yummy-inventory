// Review report for the seed: printed to the console and written to data/seed/review-report.md.
// Markdown is used for both, since it also reads fine in a terminal.
import { LOCATION_QUESTIONS, REASONS, type ReasonCode } from "./config";
import type { SeedParseResult, SeedProduct } from "./parse";

export interface ReportMeta {
  mode: string; // "dry run", "import", "import --force"
  target: string; // endpoint ID or "no database (dry run)"
  generatedAt: Date;
}

const cell = (text: string) => text.replace(/\|/g, "\\|");

function productLine(p: SeedProduct, locationName: string, detail?: string): string {
  return `- row ${p.row} · ${locationName} · ${p.name}${detail ? ` — ${detail}` : ""}`;
}

export function buildReport(result: SeedParseResult, meta: ReportMeta): string {
  const locName = new Map(result.locations.map((l) => [l.slug, l.name]));
  const loc = (p: SeedProduct) => locName.get(p.locationSlug) ?? p.locationSlug;
  const withReason = (code: ReasonCode) => result.products.filter((p) => p.reasons.includes(code));
  const lines: string[] = [];
  const add = (...l: string[]) => lines.push(...l);

  add(
    `# Seed review report`,
    ``,
    `- Mode: ${meta.mode}`,
    `- Target: ${meta.target}`,
    `- File: ${result.sourceFile} ("${result.title}", ${result.totalRows} rows)`,
    `- Generated: ${meta.generatedAt.toISOString()}`,
    ``,
    `## Totals`,
    ``,
    `- Products: ${result.products.length}`,
    `- Locations: ${result.locations.length}`,
    `- Suppliers: ${result.suppliers.length}`,
    `- All ${result.products.length} products are flagged \`UNITS_UNCONFIRMED\` and imported as TRACK_ONLY until reviewed with Gabe.`,
    `- Suggested once units are confirmed: ${result.products.filter((p) => p.suggestedOrderType === "AUTO").length} AUTO, ${result.products.filter((p) => p.suggestedOrderType === "AS_NEEDED").length} AS_NEEDED, ${result.products.filter((p) => p.suggestedOrderType === "TRACK_ONLY").length} TRACK_ONLY`,
    `- Cadence: ${result.products.filter((p) => p.cadence === "BIWEEKLY").length} BIWEEKLY, ${result.products.filter((p) => p.cadence === "MONTHLY").length} MONTHLY, the rest WEEKLY`,
    `- Products with more than one supplier: ${result.products.filter((p) => p.suppliers.length > 1).length}`,
    ``,
    `## Products per location`,
    ``,
    `| # | Location | Products |`,
    `| --- | --- | --- |`,
  );
  for (const l of result.locations) {
    add(`| ${l.sortOrder} | ${cell(l.name)} | ${result.products.filter((p) => p.locationSlug === l.slug).length} |`);
  }

  add(``, `## Suppliers`, ``, `| Supplier | Kind | Primary for | Alternate for |`, `| --- | --- | --- | --- |`);
  for (const s of result.suppliers) add(`| ${cell(s.name)} | ${s.kind} | ${s.primaryCount} | ${s.alternateCount} |`);

  add(``, `## Rows read as location headers`, ``);
  for (const h of result.headers) add(`- row ${h.row}: "${h.raw}" → ${h.location}`);

  const nameOnly = result.products.filter((p) => p.nameOnly);
  add(``, `## Name-only rows treated as products (${nameOnly.length})`, ``);
  add(`These have no supplier and no quantity but are not in HEADER_NAMES and do not end in ":". If any is really a header, add it to HEADER_NAMES in scripts/seed/config.ts.`, ``);
  for (const p of nameOnly) add(productLine(p, loc(p)));

  add(``, `## Flagged products`, ``, `\`UNITS_UNCONFIRMED\` is on every product and is not repeated below.`);
  const detailed: ReasonCode[] = ["PAR_UNPARSED", "PAR_FRACTION", "NO_SUPPLIER", "UNKNOWN_SUPPLIER", "SUPPLIER_ASTERISK", "TAB_IN_PLACE", "SUGGEST_AS_NEEDED", "NO_PAR"];
  for (const code of detailed) {
    const list = withReason(code);
    add(``, `### ${code} (${list.length}) — ${REASONS[code]}`, ``);
    if (list.length === 0) add(`None.`);
    if (code === "NO_SUPPLIER" || code === "NO_PAR") {
      // Long lists: compact, one line each.
      for (const p of list) add(productLine(p, loc(p)));
    } else {
      for (const p of list) {
        const detail =
          code === "PAR_UNPARSED" ? `original: "${p.rawPar}"`
          : code === "PAR_FRACTION" ? `"${p.rawPar}" → ${p.par} ${p.orderUnit ?? ""}`.trim()
          : code === "SUPPLIER_ASTERISK" ? `place: "${p.rawPlace}"`
          : code === "TAB_IN_PLACE" ? `place: "${p.rawPlace.replace(/\t/g, "\\t")}" → ${p.suppliers.join("/")}, ${p.par} ${p.orderUnit ?? ""}`.trim()
          : code === "UNKNOWN_SUPPLIER" ? `place: "${p.rawPlace}"`
          : undefined;
        add(productLine(p, loc(p), detail));
      }
    }
  }

  add(``, `## Warnings`, ``);
  if (result.warnings.length === 0) add(`None.`);
  for (const w of result.warnings) add(`- ${w}`);
  add(``, `Blank rows skipped: ${result.blankRows.length} (rows ${result.blankRows.join(", ") || "none"}).`);

  add(``, `## Questions for Gabe`, ``);
  const star = withReason("SUPPLIER_ASTERISK");
  add(`1. What does a "*" after a supplier mean? Rows ${star.map((p) => p.row).join(", ") || "none"}: ${star.map((p) => `${p.name} ("${p.rawPlace}")`).join("; ") || "-"}.`);
  let n = 2;
  for (const q of LOCATION_QUESTIONS) {
    for (const p of result.products.filter((x) => q.match.test(x.name))) {
      add(`${n++}. ${p.name} (row ${p.row}, listed under ${loc(p)}): ${q.question}`);
    }
  }
  const noSup = withReason("NO_SUPPLIER");
  add(`${n++}. Who supplies these ${noSup.length} products? (no supplier in the spreadsheet)`);
  for (const p of noSup) add(`   - ${p.name} (row ${p.row}, ${loc(p)})`);
  const unp = withReason("PAR_UNPARSED");
  add(`${n++}. What target quantity do you want for these ${unp.length} products? (the spreadsheet text could not be read)`);
  for (const p of unp) add(`   - ${p.name} (row ${p.row}): "${p.rawPar}"`);
  const frac = withReason("PAR_FRACTION");
  add(`${n++}. Please confirm these ${frac.length} fractional quantities:`);
  for (const p of frac) add(`   - ${p.name} (row ${p.row}): "${p.rawPar}" read as ${p.par} ${p.orderUnit ?? ""}`.trimEnd());
  add(``);

  return lines.join("\n");
}
