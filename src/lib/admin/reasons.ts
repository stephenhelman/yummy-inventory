// Plain-language review reasons. The database stores reason CODES (Product.reviewReasons); the words live
// in messages/en.json and es.json under admin.reason.*. A few sentences quote text the seed kept in
// Product.notes (the original spreadsheet text), so they are built here from code + notes + current fields.

export interface ReasonSentence {
  /** Key under the `admin.reason` namespace. */
  key: string;
  params: Record<string, string>;
}

/** Shown after the specific ones: it is on every imported product. */
const LAST = "UNITS_UNCONFIRMED";

const NOTE_PATTERNS = {
  PAR_UNPARSED: /Quantity from source \(not parsed\): "([^"]*)"/,
  TAB_IN_PLACE: /Place column had a tab: "([^"]*)"/,
  SUPPLIER_ASTERISK: /Source marked the supplier with \*: ([^;]*)/,
} as const;

function fromNotes(code: keyof typeof NOTE_PATTERNS, notes: string | null): string | null {
  if (!notes) return null;
  const m = notes.match(NOTE_PATTERNS[code]);
  return m ? m[1].trim() : null;
}

export function reasonSentences(args: {
  reasons: readonly string[];
  notes: string | null;
  /** Current par and order unit as stored (for the fraction sentence), already formatted. */
  par?: string | null;
  orderUnit?: string | null;
}): ReasonSentence[] {
  const unique = [...new Set(args.reasons)];
  unique.sort((a, b) => Number(a === LAST) - Number(b === LAST));
  return unique.map((code): ReasonSentence => {
    switch (code) {
      case "PAR_UNPARSED":
      case "TAB_IN_PLACE":
      case "SUPPLIER_ASTERISK": {
        const text = fromNotes(code, args.notes);
        return text ? { key: code, params: { text } } : { key: `${code}_NOTEXT`, params: {} };
      }
      case "PAR_FRACTION":
        return { key: code, params: { par: args.par ?? "?", unit: args.orderUnit ?? "" } };
      case "UNITS_UNCONFIRMED":
      case "NO_PAR":
      case "NO_SUPPLIER":
      case "UNKNOWN_SUPPLIER":
      case "SUGGEST_AS_NEEDED":
        return { key: code, params: {} };
      default:
        return { key: "UNKNOWN", params: { code } };
    }
  });
}
