import { readFileSync } from "node:fs";
import path from "node:path";

type Json = { [key: string]: Json | string };

function flatten(obj: Json, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const full = prefix ? `${prefix}.${key}` : key;
    return typeof value === "object" && value !== null ? flatten(value, full) : [full];
  });
}

function load(locale: string): Set<string> {
  const file = path.join(process.cwd(), "messages", `${locale}.json`);
  return new Set(flatten(JSON.parse(readFileSync(file, "utf8")) as Json));
}

const en = load("en");
const es = load("es");
const missingInEs = [...en].filter((k) => !es.has(k)).sort();
const missingInEn = [...es].filter((k) => !en.has(k)).sort();

if (missingInEs.length || missingInEn.length) {
  console.error("i18n check failed: en.json and es.json keys differ.");
  for (const k of missingInEs) console.error(`  missing in es.json: ${k}`);
  for (const k of missingInEn) console.error(`  missing in en.json: ${k}`);
  process.exit(1);
}

console.log(`i18n check passed: ${en.size} keys in both en.json and es.json.`);
