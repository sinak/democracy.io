import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  activeTopicWeeks,
  legislatorWeeks,
  rebuildAllCounts,
  refreshRecentCounts,
  topicWeeks,
  updateSendCounts,
} from "../app/lib/send-counts.server";
import { freshDb, insertSubmission } from "./helpers/d1";

let db: D1Database;
let dispose: () => Promise<void>;
const NOW = new Date("2026-12-09T12:00:00Z");

beforeAll(async () => {
  ({ db, dispose } = await freshDb());
  await db
    .prepare(
      `INSERT INTO issues (id, slug, name, kind, policy_area_id, status, merged_into) VALUES
       ('i-water', 'clean-water', 'Clean water', 'issue', 'pa-environmental-protection', 'active', NULL),
       ('i-dupe', 'water-quality', 'Water quality', 'issue', 'pa-environmental-protection', 'merged', 'i-water'),
       ('i-sugg', 'new-idea', 'New idea', 'issue', 'pa-environmental-protection', 'suggested', NULL)`,
    )
    .run();
});
afterAll(() => dispose());
beforeEach(async () => {
  await db.prepare("DELETE FROM message_submissions").run();
  await db.prepare("DELETE FROM send_counts").run();
});

async function send(n: number, fields: Record<string, string | null>) {
  for (let i = 0; i < n; i++) await insertSubmission(db, fields);
}

describe("send_counts rollup", () => {
  it("counts distinct senders per week, by stored topic and by legislator, leaving out failed sends", async () => {
    // One person writing to three offices in one batch counts once per topic, once per office.
    for (const bioguide of ["A1", "B2", "C3"]) await insertSubmission(db, { batch_id: "batch-1", bioguide_id: bioguide, issue_id: "i-water", submitted_at: "2026-12-07T10:00:00.000Z" });
    // Sunday night still belongs to the week that started on Monday.
    await send(2, { bioguide_id: "A1", issue_id: "i-water", submitted_at: "2026-12-06T23:30:00.000Z" });
    await send(3, { bioguide_id: "A1", issue_id: "i-dupe", submitted_at: "2026-12-01T00:00:00.000Z" });
    await send(4, { bioguide_id: "A1", issue_id: "i-sugg", submitted_at: "2026-12-02T00:00:00.000Z" });
    await send(5, { bioguide_id: "A1", issue_id: "pa-health", submitted_at: "2026-12-02T00:00:00.000Z" });
    await send(6, { bioguide_id: "A1", issue_id: "i-water", submitted_at: "2026-12-02T00:00:00.000Z", delivery_status: "Error" });
    await send(1, { bioguide_id: "A1", issue_id: null, submitted_at: "2026-12-02T00:00:00.000Z" });

    await rebuildAllCounts(db, NOW);

    // The merged issue counts for the one it merged into; the suggested one only for its area.
    expect(await topicWeeks(db, { id: "i-water", kind: "issue" })).toEqual([
      { week: "2026-11-30", people: 2 + 3 },
      { week: "2026-12-07", people: 1 },
    ]);
    expect(await topicWeeks(db, { id: "pa-environmental-protection", kind: "policy_area" })).toEqual([
      { week: "2026-11-30", people: 2 + 3 + 4 },
      { week: "2026-12-07", people: 1 },
    ]);
    expect(await topicWeeks(db, { id: "pa-health", kind: "policy_area" })).toEqual([{ week: "2026-11-30", people: 5 }]);
    // Untagged messages still count for the legislator.
    expect(await legislatorWeeks(db, "A1")).toEqual([
      { week: "2026-11-30", people: 2 + 3 + 4 + 5 + 1 },
      { week: "2026-12-07", people: 1 },
    ]);
    expect(await legislatorWeeks(db, "B2")).toEqual([{ week: "2026-12-07", people: 1 }]);

    // Rising topics see active topics only, by the same rule.
    const active = await activeTopicWeeks(db, "2026-11-30");
    expect(active.map((r) => [r.slug, r.week, r.people]).sort()).toEqual(
      [
        ["clean-water", "2026-11-30", 5],
        ["clean-water", "2026-12-07", 1],
        ["environmental-protection", "2026-11-30", 4],
        ["health", "2026-11-30", 5],
      ].sort(),
    );
  });

  it("refreshes only recent weeks hourly, and rebuilds everything when the table is empty or once a day", async () => {
    await send(5, { bioguide_id: "A1", submitted_at: "2025-06-03T00:00:00.000Z" });
    await updateSendCounts(db, NOW); // empty table: full rebuild
    expect(await legislatorWeeks(db, "A1")).toEqual([{ week: "2025-06-02", people: 5 }]);

    // History imported later, and a new message this week.
    await send(7, { bioguide_id: "A1", submitted_at: "2024-01-10T00:00:00.000Z" });
    await send(2, { bioguide_id: "A1", submitted_at: "2026-12-08T00:00:00.000Z" });
    await refreshRecentCounts(db, NOW);
    expect(await legislatorWeeks(db, "A1")).toEqual([
      { week: "2025-06-02", people: 5 },
      { week: "2026-12-07", people: 2 },
    ]);

    await updateSendCounts(db, new Date("2026-12-10T03:17:00Z")); // the daily rebuild
    expect(await legislatorWeeks(db, "A1")).toEqual([
      { week: "2024-01-08", people: 7 },
      { week: "2025-06-02", people: 5 },
      { week: "2026-12-07", people: 2 },
    ]);

    // Rows that disappear are uncounted on the next rebuild.
    await db.prepare("DELETE FROM message_submissions WHERE submitted_at < '2025-01-01'").run();
    await rebuildAllCounts(db, NOW);
    expect((await legislatorWeeks(db, "A1")).map((r) => r.week)).toEqual(["2025-06-02", "2026-12-07"]);
  });
});
