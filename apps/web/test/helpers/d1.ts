// A fresh local D1 database (the same SQLite engine Cloudflare runs) with every
// migration applied. Use one per test file.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";

const MIGRATIONS_DIR = join(import.meta.dirname, "..", "..", "migrations");

export function statements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function freshDb(): Promise<{ db: D1Database; dispose: () => Promise<void> }> {
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath: join(import.meta.dirname, "..", "..", "wrangler.jsonc"),
    persist: false,
    // The AI binding (voice notes) is remote-only; tests never call it.
    remoteBindings: false,
  });
  const db = proxy.env.DB;
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    // Triggers contain inner semicolons; keep BEGIN…END blocks whole.
    await db.batch(splitKeepingTriggers(sql).map((s) => db.prepare(s)));
  }
  return { db, dispose: proxy.dispose };
}

function splitKeepingTriggers(sql: string): string[] {
  const out: string[] = [];
  let buf: string[] = [];
  let inTrigger = false;
  for (const raw of sql.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("--")) continue;
    if (/^CREATE\s+TRIGGER/i.test(line)) inTrigger = true;
    buf.push(raw);
    if (inTrigger ? /^END;$/i.test(line) : line.endsWith(";")) {
      out.push(buf.join("\n").replace(/;\s*$/, ""));
      buf = [];
      inTrigger = false;
    }
  }
  if (buf.length) out.push(buf.join("\n"));
  return out;
}

let n = 0;
export async function insertSubmission(db: D1Database, fields: Record<string, string | number | null> = {}) {
  const row = {
    id: crypto.randomUUID(),
    batch_id: crypto.randomUUID(),
    endpoint: "test",
    bioguide_id: "S001150",
    subject: `Subject ${++n}`,
    message_body: "Body",
    subject_length: 9,
    message_length: 4,
    delivery_status: "success",
    ...fields,
  };
  const cols = Object.keys(row);
  await db
    .prepare(`INSERT INTO message_submissions (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
    .bind(...Object.values(row))
    .run();
  return row.id;
}
