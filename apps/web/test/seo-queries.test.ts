import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activeCampaignsInState, MIN_TOPIC_COUNT, topTopicsFor } from "../app/lib/seo-queries.server";
import { freshDb, insertSubmission } from "./helpers/d1";

let db: D1Database;
let dispose: () => Promise<void>;
const NOW = new Date("2026-12-08T12:00:00Z");
const recent = "2026-12-01T00:00:00.000Z";
const old = "2026-10-01T00:00:00.000Z";

beforeAll(async () => {
  ({ db, dispose } = await freshDb());
});
afterAll(() => dispose());

async function many(count: number, fields: Record<string, string | null>) {
  for (let i = 0; i < count; i++) await insertSubmission(db, fields);
}

describe("topTopicsFor", () => {
  it("shows our own topic names with enough recent messages, most-written first", async () => {
    await db
      .prepare("INSERT INTO issues (id, slug, name, kind, policy_area_id, status) VALUES ('i-rare', 'rare-topic', 'Rare topic', 'issue', 'pa-health', 'active'), ('i-sugg', 'suggested-one', 'Suggested one', 'issue', 'pa-immigration', 'suggested')")
      .run();
    await many(MIN_TOPIC_COUNT + 2, { bioguide_id: "A1", issue_id: "pa-health", submitted_at: recent });
    await many(MIN_TOPIC_COUNT, { bioguide_id: "A1", issue_id: "pa-immigration", submitted_at: recent });
    // A suggested issue counts toward its policy area until it is approved.
    await many(1, { bioguide_id: "A1", issue_id: "i-sugg", submitted_at: recent });
    // Below the threshold: could identify a single sender, so hidden.
    await many(MIN_TOPIC_COUNT - 1, { bioguide_id: "A1", issue_id: "i-rare", submitted_at: recent });
    // Too old, other legislator, failed deliveries: all excluded.
    await many(MIN_TOPIC_COUNT, { bioguide_id: "A1", issue_id: "pa-energy", submitted_at: old });
    await many(MIN_TOPIC_COUNT, { bioguide_id: "B2", issue_id: "pa-energy", submitted_at: recent });
    await many(MIN_TOPIC_COUNT, { bioguide_id: "A1", issue_id: "pa-taxation", submitted_at: recent, delivery_status: "error" });

    const topics = await topTopicsFor(db, "A1", { now: NOW });
    expect(topics.map((t) => [t.slug, t.count])).toEqual([
      ["health", MIN_TOPIC_COUNT + 2],
      ["immigration", MIN_TOPIC_COUNT + 1],
    ]);
  });
});

describe("activeCampaignsInState", () => {
  it("ranks approved, published campaigns by recent successful sends from the state", async () => {
    const insert = (id: string, slug: string, status: string, moderation = "approved") =>
      db
        .prepare(
          `INSERT INTO campaigns (id, organizer_user_id, organizer_email, title, slug, status, moderation_status, published_at, first_published_at)
           VALUES (?, 'u', 'o@example.com', ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, `Title ${slug}`, slug, status, moderation, status === "published" ? recent : null, status === "draft" ? null : recent)
        .run();
    await insert("c1", "one", "published");
    await insert("c2", "two", "published");
    await insert("c3", "three", "archived");
    await insert("c4", "four", "published", "pending");
    await many(2, { campaign_id: "c1", state_abbreviation: "CA", submitted_at: recent });
    await many(3, { campaign_id: "c2", state_abbreviation: "CA", submitted_at: recent });
    await many(9, { campaign_id: "c2", state_abbreviation: "CA", submitted_at: recent, delivery_status: "error" });
    await many(9, { campaign_id: "c3", state_abbreviation: "CA", submitted_at: recent });
    await many(9, { campaign_id: "c4", state_abbreviation: "CA", submitted_at: recent });
    await many(9, { campaign_id: "c1", state_abbreviation: "TX", submitted_at: recent });

    const list = await activeCampaignsInState(db, "ca", { now: NOW });
    expect(list.map((c) => [c.slug, c.count])).toEqual([
      ["two", 3],
      ["one", 2],
    ]);
  });
});
