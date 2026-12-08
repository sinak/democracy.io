// One-time import of the legacy site's sent-message records (Supabase Postgres,
// public.message_submissions) into D1, so legislator and topic pages have history from day one.
//
// By default only non-personal fields are kept: office, topic, policy area, date, state,
// district, county, campaign and delivery status. The subject, message text and delivery
// error text are left out (pass --with-text to keep them).
//
// Usage, from apps/web:
//   1. Export (needs psql and the legacy DATABASE_URL; never commit the CSV):
//        psql "$DATABASE_URL" -c "\copy (SELECT * FROM public.message_submissions ORDER BY submitted_at) TO 'legacy.csv' CSV HEADER"
//   2. Try it on staging first, then production:
//        CLOUDFLARE_ENV=staging npx tsx scripts/import-legacy.ts legacy.csv
//        npx tsx scripts/import-legacy.ts legacy.csv            # production (CLOUDFLARE_ENV unset)
//   Add --dry-run to only write the SQL file and print counts.
//
// Safe to run again: rows are inserted with INSERT OR IGNORE on the legacy id.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { insertStatements, parseCsv, policyAreaFor } from "./legacy-import-lib";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const withText = args.includes("--with-text");
const dryRun = args.includes("--dry-run");
if (!file) {
  console.error("Usage: npx tsx scripts/import-legacy.ts <legacy.csv> [--dry-run] [--with-text]");
  process.exit(1);
}

const target = process.env.CLOUDFLARE_ENV ? `${process.env.CLOUDFLARE_ENV} (CLOUDFLARE_ENV)` : "PRODUCTION";
const rows = parseCsv(readFileSync(file, "utf8"));
const { statements, skipped } = insertStatements(rows, { withText });
const mapped = rows.filter((r) => policyAreaFor(r.topic, r.subject)).length;
const batches = new Set(rows.map((r) => r.batch_id)).size;

console.log(`Rows read: ${rows.length} (${batches} senders). Skipped as incomplete: ${skipped}.`);
console.log(`Given a policy area: ${mapped} (${rows.length ? Math.round((100 * mapped) / rows.length) : 0}%).`);
console.log(`Message text ${withText ? "INCLUDED" : "left out"}. Target database: ${target}.`);

const sqlFile = join(tmpdir(), `dio-legacy-import-${Date.now()}.sql`);
writeFileSync(sqlFile, statements.join("\n") + "\n", { mode: 0o600 });
if (dryRun) {
  console.log(`Dry run: SQL written to ${sqlFile} (${statements.length} statements). Nothing imported.`);
  process.exit(0);
}

try {
  execFileSync("npx", ["wrangler", "d1", "execute", "DB", "--remote", "--yes", "--file", sqlFile], { stdio: "inherit" });
  const out = execFileSync("npx", ["wrangler", "d1", "execute", "DB", "--remote", "--json", "--command", "SELECT count(*) AS n FROM message_submissions"], {
    encoding: "utf8",
  });
  const n = JSON.parse(out)[0]?.results?.[0]?.n;
  console.log(`Done. message_submissions now holds ${n} rows.`);
} finally {
  rmSync(sqlFile, { force: true });
}
