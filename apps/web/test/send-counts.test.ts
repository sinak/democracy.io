import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  activeTopicDays,
  legislatorDays,
  rebuildAllCounts,
  refreshRecentCounts,
  topicDays,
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
  await db.batch([db.prepare("DELETE FROM message_submissions"), db.prepare("DELETE FROM send_counts"), db.prepare("DELETE FROM send_counts_meta")]);
});

async function send(n: number, fields: Record<string, string | null>) {
  for (let i = 0; i < n; i++) await insertSubmission(db, fields);
}

describe("send_counts rollup", () => {
  it("counts distinct sends per UTC day, by stored topic and by legislator, leaving out failed and unsent ones", async () => {
    // One person writing to three offices in one batch counts once per topic, once per office.
    for (const bioguide of ["A1", "B2", "C3"]) await insertSubmission(db, { batch_id: "batch-1", bioguide_id: bioguide, issue_id: "i-water", submitted_at: "2026-12-07T10:00:00.000Z" });
    await send(2, { bioguide_id: "A1", issue_id: "i-water", submitted_at: "2026-12-06T23:30:00.000Z" });
    await send(3, { bioguide_id: "A1", issue_id: "i-dupe", submitted_at: "2026-12-01T00:00:00.000Z" });
    await send(4, { bioguide_id: "A1", issue_id: "i-sugg", submitted_at: "2026-12-01T12:00:00.000Z" });
    await send(5, { bioguide_id: "A1", issue_id: "pa-health", submitted_at: "2026-12-01T00:00:00.000Z" });
    await send(6, { bioguide_id: "A1", issue_id: "i-water", submitted_at: "2026-12-01T00:00:00.000Z", delivery_status: "Error" });
    await send(2, { bioguide_id: "A1", issue_id: "i-water", submitted_at: "2026-12-01T00:00:00.000Z", delivery_status: "captcha_needed" });
    await send(1, { bioguide_id: "A1", issue_id: "i-water", submitted_at: "2026-12-01T00:00:00.000Z", delivery_status: "queued" });
    await send(1, { bioguide_id: "A1", issue_id: null, submitted_at: "2026-12-01T00:00:00.000Z" });

    await rebuildAllCounts(db, NOW);

    // The merged issue counts for the one it merged into; the suggested one only for its area.
    expect(await topicDays(db, { id: "i-water", kind: "issue" })).toEqual([
      { day: "2026-12-01", people: 3 + 1 },
      { day: "2026-12-06", people: 2 },
      { day: "2026-12-07", people: 1 },
    ]);
    expect(await topicDays(db, { id: "pa-environmental-protection", kind: "policy_area" })).toEqual([
      { day: "2026-12-01", people: 3 + 1 + 4 },
      { day: "2026-12-06", people: 2 },
      { day: "2026-12-07", people: 1 },
    ]);
    expect(await topicDays(db, { id: "pa-health", kind: "policy_area" })).toEqual([{ day: "2026-12-01", people: 5 }]);
    // Untagged messages still count for the legislator.
    expect(await legislatorDays(db, "A1")).toEqual([
      { day: "2026-12-01", people: 3 + 4 + 5 + 1 + 1 },
      { day: "2026-12-06", people: 2 },
      { day: "2026-12-07", people: 1 },
    ]);
    expect(await legislatorDays(db, "B2")).toEqual([{ day: "2026-12-07", people: 1 }]);

    // Rising topics see active topics only, by the same rule.
    const active = await activeTopicDays(db, "2026-12-01");
    expect(active.map((r) => [r.slug, r.day, r.people]).sort()).toEqual(
      [
        ["clean-water", "2026-12-01", 4],
        ["clean-water", "2026-12-06", 2],
        ["clean-water", "2026-12-07", 1],
        ["environmental-protection", "2026-12-01", 4],
        ["health", "2026-12-01", 5],
      ].sort(),
    );
  });

  it("refreshes only recent days hourly, and rebuilds everything when empty, once a day, or after a rebuild that didn't finish", async () => {
    await send(5, { bioguide_id: "A1", submitted_at: "2025-06-03T00:00:00.000Z" });
    await updateSendCounts(db, NOW); // empty table: full rebuild
    expect(await legislatorDays(db, "A1")).toEqual([{ day: "2025-06-03", people: 5 }]);

    // History imported later, and a new message this week.
    await send(7, { bioguide_id: "A1", submitted_at: "2024-01-10T00:00:00.000Z" });
    await send(2, { bioguide_id: "A1", submitted_at: "2026-12-08T00:00:00.000Z" });
    await updateSendCounts(db, NOW); // an ordinary hour: recent days only
    expect(await legislatorDays(db, "A1")).toEqual([
      { day: "2025-06-03", people: 5 },
      { day: "2026-12-08", people: 2 },
    ]);

    await updateSendCounts(db, new Date("2026-12-10T03:17:00Z")); // the daily rebuild
    expect((await legislatorDays(db, "A1")).map((r) => r.day)).toEqual(["2024-01-10", "2025-06-03", "2026-12-08"]);

    // A rebuild that stopped part way is finished on the next hourly run.
    await send(3, { bioguide_id: "A1", submitted_at: "2023-05-02T00:00:00.000Z" });
    await db.prepare("UPDATE send_counts_meta SET value = 'pending' WHERE key = 'full_rebuild'").run();
    await updateSendCounts(db, new Date("2026-12-10T15:17:00Z"));
    expect((await legislatorDays(db, "A1")).map((r) => r.day)).toEqual(["2023-05-02", "2024-01-10", "2025-06-03", "2026-12-08"]);
    expect(await db.prepare("SELECT value FROM send_counts_meta WHERE key = 'full_rebuild'").first("value")).toMatch(/^done /);

    // Rows that disappear are uncounted on the next rebuild.
    await db.prepare("DELETE FROM message_submissions WHERE submitted_at < '2025-01-01'").run();
    await rebuildAllCounts(db, NOW);
    expect((await legislatorDays(db, "A1")).map((r) => r.day)).toEqual(["2025-06-03", "2026-12-08"]);

    // And a quiet hour doesn't touch older days.
    await refreshRecentCounts(db, NOW);
    expect((await legislatorDays(db, "A1")).map((r) => r.day)).toEqual(["2025-06-03", "2026-12-08"]);
  });
});
