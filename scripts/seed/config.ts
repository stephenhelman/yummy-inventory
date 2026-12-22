// Seed constants. Stephen edits these (supplier names, kinds, headers); see docs/SPRINT_PLAN.md section 6.

/** Default CSV, relative to the project root. Override with --file. */
export const DEFAULT_SEED_FILE = "data/seed/inventory.csv";

/** Where the review report is written (gitignored, overwritten each run). */
export const REVIEW_REPORT_FILE = "data/seed/review-report.md";

export const STORE_NAME = "La Michoacana Yummy";
export const OWNER_NAME = "Gabe";

export type SupplierKindName = "IN_STORE" | "ONLINE" | "DELIVERY";

/** Normalized source token (see normKey) -> canonical supplier name. A trailing "*" is stripped first. */
export const SUPPLIER_ALIASES: Record<string, string> = {
  sams: "Sam's Club",
  walmart: "Walmart",
  wal: "Walmart",
  "rest dep": "Restaurant Depot",
  rd: "Restaurant Depot",
  economy: "Economy",
  segovia: "Segovia",
  "el loco": "El Loco",
  elosan: "Elosan",
  juarez: "Juarez",
  goloso: "Goloso",
  cortez: "Cortez",
  farmers: "Farmers",
  "ramirez farm": "Ramirez Farm",
  "el super": "El Super",
  online: "Online",
  "online-web": "Online",
};

/** Canonical supplier name -> kind. A guess for Stephen to edit. */
export const SUPPLIER_KINDS: Record<string, SupplierKindName> = {
  Online: "ONLINE",
  "Sam's Club": "IN_STORE",
  Walmart: "IN_STORE",
  "Restaurant Depot": "IN_STORE",
  "El Super": "IN_STORE",
  Economy: "IN_STORE",
  Cortez: "IN_STORE",
  Farmers: "IN_STORE",
  Segovia: "DELIVERY",
  "El Loco": "DELIVERY",
  Elosan: "DELIVERY",
  Juarez: "DELIVERY",
  Goloso: "DELIVERY",
  "Ramirez Farm": "DELIVERY",
};

/** Kind for a supplier token that is not in the alias table (also flagged UNKNOWN_SUPPLIER). */
export const UNKNOWN_SUPPLIER_KIND: SupplierKindName = "IN_STORE";

/**
 * Name-only rows that are location headers. A name ending in ":" is always a header.
 * Every other name-only row is a product (listed in the report). Compared with normKey.
 */
export const HEADER_NAMES = [
  "Kitchen Fridges",
  "Kitchen Area",
  "Back Hall Racks",
  "Front",
  "Raspa Flavors",
  "Employee Restroom",
  "Maintenance Room",
];

/** Products before the first header go here. */
export const DEFAULT_LOCATION_NAME = "Freezer";

/** Normalized header text -> location name. Same name means same location (rows are merged). */
export const LOCATION_ALIASES: Record<string, string> = {
  "freezer wic": "Freezer",
};

/** Product names containing any of these are suggested AS_NEEDED. */
export const AS_NEEDED_PATTERNS: RegExp[] = [/only for production/i, /only when needed/i];

/** Cadence suffix words after a "/" in the quantity text. */
export const CADENCE_WORDS: Record<string, "MONTHLY" | "BIWEEKLY"> = {
  mth: "MONTHLY",
  month: "MONTHLY",
  monthly: "MONTHLY",
  biweekly: "BIWEEKLY",
  "bi-weekly": "BIWEEKLY",
};

/** Fractions with numerator 1 only ("1/2 case"). Anything like "2/4 production" stays unparsed. */
export const FRACTION_DENOMINATORS = [2, 3, 4];

/** Review reason codes stored in Product.reviewReasons. */
export const REASONS = {
  UNITS_UNCONFIRMED: "countUnit and packSize are never guessed; confirm units with Gabe",
  NO_PAR: "no quantity in the source",
  PAR_UNPARSED: "quantity text could not be read; original kept in notes",
  PAR_FRACTION: "fractional quantity (for example 1/2 case)",
  NO_SUPPLIER: "no supplier in the source",
  UNKNOWN_SUPPLIER: "supplier name not in the alias table; created as-is",
  SUPPLIER_ASTERISK: "supplier had a trailing * in the source",
  TAB_IN_PLACE: "place column contained a tab; split into supplier and quantity",
  SUGGEST_AS_NEEDED: "name says only for production / only when needed",
} as const;
export type ReasonCode = keyof typeof REASONS;

/** Extra questions for Gabe, matched on product name. */
export const LOCATION_QUESTIONS: { match: RegExp; question: string }[] = [
  {
    match: /^water jug employee$/i,
    question:
      "It sits under the Raspa Flavors list in the spreadsheet. Where does it really live (which shelf or room)?",
  },
];
