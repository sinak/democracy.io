import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseRange, reasonLabel, sendHealth, sourceLabel } from "../app/lib/send-health.server";
import { bucketHours, deliveredPct } from "../app/lib/send-health";
import { freshDb, insertSubmission } from "./helpers/d1";

let db: D1Database;
let dispose: () => Promise<void>;
const NOW = Date.parse("2026-12-12T06:00:00Z");

beforeAll(async () => {
  ({ db, dispose } = await freshDb());
});
afterAll(() => dispose());
beforeEach(async () => {
  await db.prepare("DELETE FROM message_submissions").run();
});

const FORM_ERR = "An error has occurred while filling out the remote form";

describe("sendHealth", () => {
  it("counts people, sends, office messages and outcomes in the range, leaving out test sends", async () => {
    // One person, one send to three offices: two delivered, Wyden failed.
    for (const [bio, name, status, err] of [
      ["M001111", "Senator Patty Murray", "success", null],
      ["C000127", "Senator Maria Cantwell", "success", null],
      ["W000779", "Senator Ron Wyden", "error", FORM_ERR],
    ] as const) {
      await insertSubmission(db, {
        batch_id: "b1",
        request_ip_hash: "ip1",
        bioguide_id: bio,
        recipient_name: name,
        delivery_status: status,
        delivery_error: err,
        endpoint: "/write",
        submitted_at: "2026-12-12T01:10:00.000Z",
        topic: "Health",
      });
    }
    // Another person, the same office twice, both failed the same way, one from an embed.
    await insertSubmission(db, {
      batch_id: "b2",
      request_ip_hash: "ip2",
      bioguide_id: "W000779",
      recipient_name: "Senator Ron Wyden",
      delivery_status: "error",
      delivery_error: FORM_ERR,
      endpoint: "/embed?c",
      submitted_at: "2026-12-11T20:00:00.000Z",
    });
    await insertSubmission(db, {
      batch_id: "b3",
      request_ip_hash: "ip2",
      bioguide_id: "J000298",
      recipient_name: "Rep. Pramila Jayapal",
      delivery_status: "error",
      delivery_error: "Missing parameters ($TOPIC)",
      endpoint: "/write",
      submitted_at: "2026-12-11T21:00:00.000Z",
    });
    // An office with no contact form, a queued retry that's stuck, a CAPTCHA, a legacy capitalized status.
    await insertSubmission(db, {
      batch_id: "b4",
      request_ip_hash: "ip3",
      bioguide_id: "X000001",
      delivery_status: "error",
      delivery_error: "no_contact_form",
      endpoint: "/write",
      submitted_at: "2026-12-11T22:00:00.000Z",
    });
    await insertSubmission(db, {
      batch_id: "b5",
      request_ip_hash: "ip3",
      delivery_status: "queued",
      endpoint: "/mcp",
      submitted_at: "2026-12-12T05:00:00.000Z",
    });
    await insertSubmission(db, {
      batch_id: "b6",
      request_ip_hash: "ip4",
      delivery_status: "captcha_needed",
      endpoint: "/write",
      submitted_at: "2026-12-12T05:55:00.000Z",
    });
    await insertSubmission(db, {
      batch_id: "b7",
      delivery_status: "Error",
      delivery_error: "error",
      endpoint: "/legacy",
      submitted_at: "2026-12-10T12:00:00.000Z",
    });
    // Left out: a test send, and one older than the range (but inside the previous period).
    await insertSubmission(db, {
      batch_id: "t1",
      request_ip_hash: "ip9",
      subject: "TEST - please ignore",
      delivery_status: "error",
      delivery_error: FORM_ERR,
      submitted_at: "2026-12-12T02:00:00.000Z",
    });
    await insertSubmission(db, { batch_id: "old", request_ip_hash: "ip8", delivery_status: "success", submitted_at: "2026-12-01T12:00:00.000Z" });

    const h = await sendHealth(db, { range: "7d", now: NOW, issues: new Map([["W000779", 41]]) });
    expect(h.totals).toEqual({
      messages: 9,
      sends: 7,
      people: 4,
      noHash: 1,
      delivered: 2,
      failed: 5,
      failedNoForm: 1,
      queued: 1,
      stuck: 1,
      captcha: 1,
    });
    expect(h.previous).toEqual({ delivered: 1, failed: 0 });

    expect(h.offices[0]).toMatchObject({ bioguideId: "W000779", failed: 2, messages: 2, topReason: "Couldn't fill in the office's form", issue: 41 });
    expect(h.offices.map((o) => o.bioguideId)).not.toContain("M001111");

    expect(h.reasons[0]).toMatchObject({
      label: "Couldn't fill in the office's form",
      raw: FORM_ERR,
      count: 2,
      officeCount: 1,
      offices: ["Senator Ron Wyden"],
    });
    expect(h.reasons.map((r) => r.label)).toEqual(
      expect.arrayContaining(["No topic was sent for an office that needs one", "Office has no contact form", "The office's form returned a bare error"]),
    );

    expect(h.recent[0]).toMatchObject({ name: "Senator Ron Wyden", source: "Democracy.io", topic: "Health", others: 2, othersDelivered: 2 });
    expect(h.recent).toHaveLength(5);
    expect(h.recent.every((r) => r.at >= h.since)).toBe(true);

    const sources = Object.fromEntries(h.sources.map((s) => [s.source, s]));
    expect(sources["Democracy.io"]).toMatchObject({ sends: 4, messages: 6, delivered: 2, failed: 3 });
    expect(sources["Embedded forms"]).toMatchObject({ sends: 1, failed: 1 });
    expect(sources["AI assistants"]).toMatchObject({ sends: 1, messages: 1 });
    expect(sources["Old site"]).toMatchObject({ sends: 1, failed: 1 });

    expect(h.hours.find((x) => x.hour === "2026-12-12T01")).toEqual({ hour: "2026-12-12T01", delivered: 2, failed: 1, waiting: 0 });
    expect(h.hours.find((x) => x.hour === "2026-12-12T05")).toEqual({ hour: "2026-12-12T05", delivered: 0, failed: 0, waiting: 2 });

    const withTests = await sendHealth(db, { range: "7d", now: NOW, includeTests: true });
    expect(withTests.totals.messages).toBe(10);

    const day = await sendHealth(db, { range: "24h", now: NOW });
    expect(day.totals.messages).toBe(8);
    expect(day.recent.map((r) => r.source)).not.toContain("Old site");
  });

  it("returns zeros, not nulls, when nothing was sent", async () => {
    const h = await sendHealth(db, { range: "30d", now: NOW });
    expect(h.totals.messages).toBe(0);
    expect(h.totals.delivered).toBe(0);
    expect(h.offices).toEqual([]);
    expect(h.recent).toEqual([]);
    expect(deliveredPct(h.totals)).toBe("–");
  });
});

describe("labels", () => {
  it("names known failure reasons and passes others through", () => {
    expect(reasonLabel("Missing parameters ($TOPIC)")).toBe("No topic was sent for an office that needs one");
    expect(reasonLabel("Missing parameters ($PHONE, $TITLE)")).toBe("Missing fields: PHONE, TITLE");
    expect(reasonLabel("relay returned 502")).toBe("Couldn't reach the sending service");
    expect(reasonLabel(null)).toBe("No reason recorded");
    expect(reasonLabel("Something new")).toBe("Something new");
    expect(sourceLabel("/write?c")).toBe("Democracy.io");
    expect(sourceLabel("unknown")).toBe("Old site");
    expect(parseRange("90d")).toBe("90d");
    expect(parseRange("1y")).toBe("7d");
  });

  it("rounds the delivered share down", () => {
    expect(deliveredPct({ delivered: 999, failed: 1 })).toBe("99%");
    expect(deliveredPct({ delivered: 9, failed: 1 })).toBe("90%");
  });
});

describe("bucketHours", () => {
  const rows = [
    { hour: "2026-12-12T01", delivered: 2, failed: 1, waiting: 0 },
    { hour: "2026-12-12T07", delivered: 1, failed: 0, waiting: 0 },
  ];
  it("makes one bar per hour for a day, with empty bars for quiet hours", () => {
    const b = bucketHours(rows, { range: "24h", since: "2026-12-11T08:30:00.000Z", until: "2026-12-12T08:30:00.000Z", timeZone: "UTC" });
    expect(b).toHaveLength(25);
    expect(b.find((x) => x.key === "2026-12-12T1")).toMatchObject({ delivered: 2, failed: 1, label: "Sat, Dec 12, 1–2 AM" });
    expect(b.reduce((s, x) => s + x.delivered, 0)).toBe(3);
  });

  it("groups by the viewer's local day", () => {
    // 01:00 UTC on Dec 12 is still Dec 11 in Los Angeles.
    const b = bucketHours(rows, { range: "30d", since: "2026-11-12T08:00:00.000Z", until: "2026-12-12T08:00:00.000Z", timeZone: "America/Los_Angeles" });
    expect(b.find((x) => x.key === "2026-12-11")).toMatchObject({ delivered: 3, failed: 1, label: "Fri, Dec 11" });
    expect(b.at(-1)!.key).toBe("2026-12-12");
    expect(new Set(b.map((x) => x.key)).size).toBe(b.length);
  });

  it("labels 4-hour blocks and Monday weeks", () => {
    const four = bucketHours(rows, { range: "7d", since: "2026-12-05T08:00:00.000Z", until: "2026-12-12T08:00:00.000Z", timeZone: "UTC" });
    expect(four.find((x) => x.key === "2026-12-12T0")).toMatchObject({ label: "Sat, Dec 12, 12–4 AM", delivered: 2 });
    expect(four.find((x) => x.key === "2026-12-12T4")).toMatchObject({ label: "Sat, Dec 12, 4–8 AM", delivered: 1 });
    const weeks = bucketHours(rows, { range: "90d", since: "2026-09-13T08:00:00.000Z", until: "2026-12-12T08:00:00.000Z", timeZone: "UTC" });
    expect(weeks.at(-1)).toMatchObject({ key: "2026-12-07", label: "Week of Dec 7", delivered: 3 });
  });

  it("falls back to UTC for an unknown time zone", () => {
    const b = bucketHours(rows, { range: "24h", since: "2026-12-11T08:00:00.000Z", until: "2026-12-12T08:00:00.000Z", timeZone: "Not/AZone" });
    expect(b.length).toBeGreaterThan(20);
  });
});
