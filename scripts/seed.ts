// Seed CLI. Task 3 of Sprint 1 implements the pure parse + report (--dry-run).
// The database write, --force and --prod-confirm arrive in task 4.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_SEED_FILE, REVIEW_REPORT_FILE } from "./seed/config";
import { SeedParseError, parseSeedCsv } from "./seed/parse";
import { buildReport } from "./seed/report";

const PROJECT_ROOT = path.resolve(__dirname, "..");

function flagValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(argv: string[]) {
  const dryRun = argv.includes("--dry-run");
  if (!dryRun) {
    console.error("Database import is not built yet (Sprint 1, task 4). Use --dry-run.");
    process.exit(2);
  }

  const file = path.resolve(PROJECT_ROOT, flagValue(argv, "--file") ?? DEFAULT_SEED_FILE);
  const result = parseSeedCsv(readFileSync(file, "utf8"), path.relative(PROJECT_ROOT, file));
  const report = buildReport(result, {
    mode: "dry run",
    target: "no database (dry run)",
    generatedAt: new Date(),
  });

  const reportPath = path.join(PROJECT_ROOT, REVIEW_REPORT_FILE);
  mkdirSync(path.dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, report);

  console.log(report);
  console.log(`Report written to ${REVIEW_REPORT_FILE}`);
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(err instanceof SeedParseError ? `Seed parse error: ${err.message}` : err);
  process.exit(1);
});
