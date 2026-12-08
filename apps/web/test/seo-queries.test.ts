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
  it("shows only topics with enough recent messages, most-written first, merging case", async () => {
    await many(MIN_TOPIC_COUNT + 2, { bioguide_id: "A1", topic: "Health care", submitted_at: recent });
    await many(MIN_TOPIC_COUNT, { bioguide_id: "A1", topic: "immigration", submitted_at: recent });
    await many(1, { bioguide_id: "A1", topic: "Immigration ", submitted_at: recent });
    // Below the threshold: could identify a single sender, so hidden.
    await many(MIN_TOPIC_COUNT - 1, { bioguide_id: "A1", topic: "Rare topic", submitted_at: recent });
    // Too old, other legislator, failed deliveries: all excluded.
    await many(MIN_TOPIC_COUNT, { bioguide_id: "A1", topic: "Old news", submitted_at: old });
    await many(MIN_TOPIC_COUNT, { bioguide_id: "B2", topic: "Elsewhere", submitted_at: recent });
    await many(MIN_TOPIC_COUNT, { bioguide_id: "A1", topic: "Failed", submitted_at: recent, delivery_status: "error" });

    const topics = await topTopicsFor(db, "A1", { now: NOW });
    expect(topics.map((t) => [t.topic.trim().toLowerCase(), t.count])).toEqual([
      ["health care", MIN_TOPIC_COUNT + 2],
      ["immigration", MIN_TOPIC_COUNT + 1],
    ]);
  });
});

describe("activeCampaignsInState", () => {
  it("ranks published campaigns by recent sends from the state, matching by id or tag", async () => {
    const insert = (id: string, slug: string, status: string) =>
      db
        .prepare(
          `INSERT INTO campaigns (id, organizer_user_id, organizer_email, title, slug, status, published_at, first_published_at)
           VALUES (?, 'u', 'o@example.com', ?, ?, ?, ?, ?)`,
        )
        .bind(id, `Title ${slug}`, slug, status, status === "published" ? recent : null, status === "draft" ? null : recent)
        .run();
    await insert("c1", "one", "published");
    await insert("c2", "two", "published");
    await insert("c3", "three", "archived");
    await many(2, { campaign_uuid: "c1", state_abbreviation: "CA", submitted_at: recent });
    await many(3, { campaign_tag: "two", state_abbreviation: "CA", submitted_at: recent });
    await many(9, { campaign_uuid: "c3", state_abbreviation: "CA", submitted_at: recent });
    await many(9, { campaign_uuid: "c1", state_abbreviation: "TX", submitted_at: recent });

    const list = await activeCampaignsInState(db, "ca", { now: NOW });
    expect(list.map((c) => [c.slug, c.count])).toEqual([
      ["two", 3],
      ["one", 2],
    ]);
  });
});
