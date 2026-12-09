// Applies every migration in apps/web/migrations to a real local D1 database
// (Wrangler's local runtime uses the same SQLite engine as Cloudflare D1) and
// checks the constraints that protect data integrity.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const MIGRATIONS_DIR = join(import.meta.dirname, "..", "migrations");

function statements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

let dispose: () => Promise<void>;
let db: D1Database;

beforeAll(async () => {
  // persist: false gives each run a fresh, empty database.
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath: join(import.meta.dirname, "..", "wrangler.jsonc"),
    persist: false,
    // The AI binding (voice notes) is remote-only; tests never call it.
    remoteBindings: false,
  });
  db = proxy.env.DB;
  dispose = proxy.dispose;
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    await db.batch(statements(sql).map((s) => db.prepare(s)));
  }
});

afterAll(async () => {
  await dispose();
});

let n = 0;
async function insertCampaign(fields: Record<string, string | null> = {}) {
  const row = {
    id: crypto.randomUUID(),
    organizer_user_id: "user-1",
    organizer_email: "organizer@example.com",
    title: "Fund school counselors",
    slug: `campaign-${++n}`,
    ...fields,
  };
  const cols = Object.keys(row);
  await db
    .prepare(`INSERT INTO campaigns (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
    .bind(...Object.values(row))
    .run();
  return row.id;
}

describe("baseline migration", () => {
  it("fills in default timestamps and status", async () => {
    const id = await insertCampaign();
    const row = await db.prepare("SELECT status, created_at FROM campaigns WHERE id = ?").bind(id).first<{ status: string; created_at: string }>();
    expect(row?.status).toBe("draft");
    expect(row?.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it("accepts slugs production accepts", async () => {
    for (const slug of ["ABCDE", "fund-school-counselors", "a1-b2-c3"]) {
      await expect(insertCampaign({ slug })).resolves.toBeTruthy();
    }
  });

  it("rejects slugs production's regex rejects", async () => {
    for (const slug of ["", "-lead", "trail-", "double--dash", "has space", "slash/path", "émoji"]) {
      await expect(insertCampaign({ slug }), slug).rejects.toThrow(/CHECK constraint failed/);
    }
  });

  it("treats slugs as unique regardless of letter case", async () => {
    await insertCampaign({ slug: "Unique-Case" });
    await expect(insertCampaign({ slug: "unique-case" })).rejects.toThrow(/UNIQUE constraint failed/);
  });

  it("rejects unknown statuses and a published campaign without a first-publish time", async () => {
    await expect(insertCampaign({ status: "deleted" })).rejects.toThrow(/CHECK constraint failed/);
    await expect(insertCampaign({ status: "published", published_at: "2026-12-04T00:00:00.000Z" })).rejects.toThrow(
      /CHECK constraint failed/,
    );
  });

  it("deletes a campaign's events with the campaign", async () => {
    const id = await insertCampaign();
    await db
      .prepare("INSERT INTO campaign_events (id, campaign_id, event_type, metadata) VALUES (?, ?, 'page_view', ?)")
      .bind(crypto.randomUUID(), id, JSON.stringify({ ref: "share" }))
      .run();
    await db.prepare("DELETE FROM campaigns WHERE id = ?").bind(id).run();
    const left = await db.prepare("SELECT count(*) AS c FROM campaign_events WHERE campaign_id = ?").bind(id).first<{ c: number }>();
    expect(left?.c).toBe(0);
  });

  it("rejects events for campaigns that don't exist and metadata that isn't JSON", async () => {
    const insertEvent = (campaignId: string, metadata: string) =>
      db
        .prepare("INSERT INTO campaign_events (id, campaign_id, event_type, metadata) VALUES (?, ?, 'flow_start', ?)")
        .bind(crypto.randomUUID(), campaignId, metadata)
        .run();
    await expect(insertEvent(crypto.randomUUID(), "{}")).rejects.toThrow(/FOREIGN KEY constraint failed/);
    const id = await insertCampaign();
    await expect(insertEvent(id, "not json")).rejects.toThrow(/CHECK constraint failed/);
  });
});
