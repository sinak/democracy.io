import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseRange, safeDetail, sendHealth, sourceLabel } from "../app/lib/send-health.server";
import { bucketSlots, deliveredPct, verdict } from "../app/lib/send-health";
import { deliveryHealth } from "../app/lib/alerts.server";
import { campaignStats } from "../app/lib/campaign-stats.server";
import { refreshRecentCounts } from "../app/lib/send-counts.server";
import { checkFormHealth, officeDeliveryStats } from "../app/lib/triage.server";
import { freshDb, insertSubmission } from "./helpers/d1";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil() {} }));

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
  it("counts form problems but not sender outages against the office", async () => {
    for (const delivery_error of ["Sender returned 503", "Sender unreachable: TypeError", "Sender is not configured.", "captcha_required", "submitted_unconfirmed", "no_form_definition"]) {
      await insertSubmission(db, { delivery_status: "error", delivery_error, submitted_at: "2026-12-12T04:30:00.000Z" });
    }
    const h = await sendHealth(db, { range: "7d", now: NOW });
    expect(h.totals).toMatchObject({ delivered: 0, queued: 0, failed: 6 });
    expect(h.reasons.find((r) => r.key === "relay")).toMatchObject({ count: 3, examples: expect.arrayContaining(["Status 503", "Unreachable", "Not configured"]) });
    expect(h.reasons.find((r) => r.key === "captcha_required")?.label).toBe("This office's form asks you to prove you're a person, which we can't do for you.");
    expect(h.reasons.find((r) => r.key === "submitted_unconfirmed")?.count).toBe(1);
    const stats = await officeDeliveryStats(db, NOW);
    expect(stats).toMatchObject([{ attempts: 3, failures: 3 }]);
    expect(stats[0].errors?.split(",").sort()).toEqual(["captcha_required", "no_form_definition", "submitted_unconfirmed"]);
  });

  it("separates sender failures and counts only returned lookup errors as relay failures", async () => {
    for (const delivery_error of ["bot_wall", "cwc_refused", "over_limit ($MESSAGE)", "over_limit ($SUBJECT)", "no_form_definition", "Form lookup failed", "Form lookup returned 500"]) {
      await insertSubmission(db, { delivery_status: "error", delivery_error, submitted_at: "2026-12-12T04:30:00.000Z" });
    }
    const { reasons } = await sendHealth(db, { range: "7d", now: NOW });
    expect(reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "bot_wall", label: expect.stringContaining("blocks automated visits"), count: 1 }),
      expect.objectContaining({ key: "cwc_refused", label: expect.stringContaining("Congress's message system"), count: 1 }),
      expect.objectContaining({ key: "over_limit", label: expect.stringContaining("too long"), count: 2 }),
      expect.objectContaining({ key: "no_form_definition", label: expect.stringContaining("no form"), count: 1 }),
      expect.objectContaining({ key: "relay", count: 1 }),
      expect.objectContaining({ key: "other", count: 1 }),
    ]));
  });

  it("flags an office after three unconfirmed submissions", async () => {
    for (let i = 0; i < 3; i++) {
      await insertSubmission(db, {
        bioguide_id: "M001153", delivery_status: "error", delivery_error: "submitted_unconfirmed", submitted_at: "2026-12-12T04:30:00.000Z",
      });
    }
    expect((await checkFormHealth(db, {}, { now: NOW })).flagged).toEqual(["M001153"]);
    expect(await db.prepare("SELECT attempts, failures FROM form_health WHERE bioguide_id = 'M001153'").first()).toEqual({ attempts: 3, failures: 3 });
  });

  it("counts Action Network handoffs as pending sends, never failed, delivered or stuck", async () => {
    for (let i = 0; i < 3; i++) {
      await insertSubmission(db, {
        bioguide_id: "B001243", campaign_id: "campaign", endpoint: "/write",
        delivery_status: "queued_an", delivery_error: `an_assumed: ${FORM_ERR}`, submitted_at: "2026-12-12T04:30:00.000Z",
      });
    }
    const h = await sendHealth(db, { range: "7d", now: NOW });
    expect(h.totals).toMatchObject({ sends: 3, queuedAn: 3, queued: 0, stuck: 0, failed: 0, unknown: 0, delivered: 0 });
    expect(h.sources[0]).toMatchObject({ waiting: 3, failed: 0 });
    expect(h.recent).toEqual([]);
    expect(await deliveryHealth(db, NOW)).toEqual({ attempts: 3, failures: 0, stuck: 0 });
    expect(await officeDeliveryStats(db, NOW)).toEqual([{ bioguide_id: "B001243", attempts: 3, failures: 0, errors: null }]);
    expect((await checkFormHealth(db, {}, { now: NOW })).flagged).toEqual([]);
    await refreshRecentCounts(db, new Date(NOW));
    expect(await db.prepare("SELECT people FROM send_counts WHERE scope = 'rep' AND key = 'B001243'").first("people")).toBe(3);
    const stats = await campaignStats(db, { id: "campaign", ends_at: null, ends_tz: null }, { now: NOW });
    expect(stats).toMatchObject({ sends: 3, onTheWay: 3, delivered: 0, failed: 0 });
  });

  it("clears a stale failing-form flag when only Action Network handoffs remain", async () => {
    await db.prepare("INSERT INTO form_health (bioguide_id, status, failures, attempts, updated_at) VALUES ('B001243', 'failing', 3, 3, '2026-12-12T03:00:00.000Z')").run();
    await insertSubmission(db, { bioguide_id: "B001243", delivery_status: "queued_an", delivery_error: `an_assumed: ${FORM_ERR}`, submitted_at: "2026-12-12T04:30:00.000Z" });
    await checkFormHealth(db, {}, { now: NOW });
    expect(await db.prepare("SELECT status FROM form_health WHERE bioguide_id = 'B001243'").first("status")).toBe("ok");
  });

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
        state_abbreviation: "OR",
        district: "03",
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
    // An office with no contact form, a stuck queued retry, a fresh CAPTCHA, an old unsolved CAPTCHA.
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
      batch_id: "b6b",
      request_ip_hash: "ip4",
      bioguide_id: "S001181",
      delivery_status: "captcha_needed",
      endpoint: "/write",
      submitted_at: "2026-12-10T10:00:00.000Z",
    });
    // Old-site statuses: capitalized, "failed", and "submitted" (no known outcome).
    await insertSubmission(db, {
      batch_id: "b7",
      bioguide_id: "L000001",
      delivery_status: "Error",
      delivery_error: "error",
      endpoint: "/legacy",
      submitted_at: "2026-12-10T12:00:00.000Z",
    });
    await insertSubmission(db, {
      batch_id: "b8",
      bioguide_id: "L000002",
      delivery_status: "failed",
      delivery_error: "Field email: me@example.com rejected, call 415-555-1234",
      endpoint: "/legacy",
      submitted_at: "2026-12-10T13:00:00.000Z",
    });
    await insertSubmission(db, { batch_id: "b9", delivery_status: "submitted", endpoint: "/legacy", submitted_at: "2026-12-10T14:00:00.000Z" });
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
      messages: 12,
      sends: 10,
      people: 4,
      noHash: 3,
      delivered: 2,
      failed: 6,
      failedNoForm: 1,
      queued: 1,
      queuedAn: 0,
      stuck: 1,
      captcha: 1,
      unsolved: 1,
      unknown: 1,
    });
    expect(h.previous).toEqual({ delivered: 1, failed: 0, messages: 1 });

    expect(h.offices[0]).toMatchObject({ bioguideId: "W000779", failed: 2, delivered: 0, topReason: "Couldn't fill in the office's form", issue: 41 });
    expect(h.offices.map((o) => o.bioguideId)).not.toContain("M001111");
    // An office with only an unfinished CAPTCHA still shows, with the no-form list's own label.
    expect(h.offices.find((o) => o.bioguideId === "S001181")).toMatchObject({
      unsolved: 1,
      failed: 0,
      topReason: "CAPTCHA not finished",
      noForm: "No form – retiring",
    });
    expect(h.officeTotal).toBe(h.offices.length);

    expect(h.reasons[0]).toMatchObject({ key: "form_fill", count: 2, officeCount: 1, offices: ["Senator Ron Wyden"], examples: [] });
    expect(h.reasons.reduce((s, r) => s + r.count, 0)).toBe(h.totals.failed);
    expect(h.reasons.map((r) => r.key)).toEqual(expect.arrayContaining(["missing_topic", "no_form", "bare", "other"]));

    // Error text that echoes what someone typed never leaves the server unscrubbed.
    const json = JSON.stringify(h);
    expect(json).not.toContain("me@example.com");
    expect(json).not.toContain("415-555-1234");
    expect(h.reasons.find((r) => r.key === "other")!.examples).toEqual([]);

    expect(h.recent[0]).toMatchObject({ name: "Senator Ron Wyden", source: "Democracy.io", topic: "Health", others: 2, othersDelivered: 2, detail: null });
    expect(h.recent).toHaveLength(6);
    expect(json).not.toContain('"OR"');

    const sources = Object.fromEntries(h.sources.map((s) => [s.source, s]));
    // The unfinished CAPTCHA (S001181, from /write) counts as failed here too, like the headline.
    expect(sources["Democracy.io"]).toMatchObject({ sends: 5, messages: 7, delivered: 2, failed: 4, waiting: 1 });
    expect(sources["Embedded forms"]).toMatchObject({ sends: 1, failed: 1 });
    expect(sources["AI assistants"]).toMatchObject({ sends: 1, messages: 1, waiting: 1 });
    expect(sources["Old site"]).toMatchObject({ sends: 3, messages: 3, failed: 2 });

    expect(h.slots.find((x) => x.slot === "2026-12-12T01:00")).toEqual({ slot: "2026-12-12T01:00", delivered: 2, failed: 1, waiting: 0, unknown: 0 });
    expect(h.slots.find((x) => x.slot === "2026-12-12T05:45")).toEqual({ slot: "2026-12-12T05:45", delivered: 0, failed: 0, waiting: 1, unknown: 0 });
    // The CAPTCHA nobody finished in a day draws as failed; the old site's "submitted" as unknown.
    expect(h.slots.find((x) => x.slot === "2026-12-10T10:00")).toEqual({ slot: "2026-12-10T10:00", delivered: 0, failed: 1, waiting: 0, unknown: 0 });
    expect(h.slots.find((x) => x.slot === "2026-12-10T14:00")).toEqual({ slot: "2026-12-10T14:00", delivered: 0, failed: 0, waiting: 0, unknown: 1 });

    const withTests = await sendHealth(db, { range: "7d", now: NOW, includeTests: true });
    expect(withTests.totals.messages).toBe(13);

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

  it("groups every failure under a reason, however many distinct error texts there are", async () => {
    for (let i = 0; i < 70; i++)
      await insertSubmission(db, {
        delivery_status: "error",
        delivery_error: `Relay returned 50${i % 4} attempt ${i}`,
        submitted_at: "2026-12-11T12:00:00.000Z",
      });
    const h = await sendHealth(db, { range: "7d", now: NOW });
    expect(h.totals.failed).toBe(70);
    expect(h.reasons).toHaveLength(1);
    expect(h.reasons[0]).toMatchObject({ key: "relay", count: 70 });
    expect(h.reasons[0].examples).toEqual(["Status 500", "Status 501", "Status 502", "Status 503"].filter((e) => h.reasons[0].examples.includes(e)));
    expect(h.reasons[0].examples.length).toBeGreaterThan(0);
  });

  it("counts an office once even when its name has a comma or changed", async () => {
    await insertSubmission(db, {
      bioguide_id: "A000001",
      recipient_name: "Rep. One, Jr.",
      delivery_status: "error",
      delivery_error: FORM_ERR,
      submitted_at: "2026-12-11T12:00:00.000Z",
    });
    await insertSubmission(db, {
      bioguide_id: "A000001",
      recipient_name: "Representative One",
      delivery_status: "error",
      delivery_error: FORM_ERR,
      submitted_at: "2026-12-11T13:00:00.000Z",
    });
    const h = await sendHealth(db, { range: "7d", now: NOW });
    expect(h.reasons[0].officeCount).toBe(1);
    expect(h.offices).toHaveLength(1);
  });
});

describe("labels and verdicts", () => {
  it("builds details from field names and status codes only, never the error's own words", () => {
    expect(safeDetail("form_fill", FORM_ERR)).toBeNull();
    expect(safeDetail("missing_fields", "Missing parameters ($PHONE, $NAME_PREFIX) for Jane Doe")).toBe("Missing: PHONE, NAME_PREFIX");
    expect(safeDetail("missing_fields", "Missing parameters ($PHONE) while processing payment handle $JANE_DOE")).toBe("Missing: PHONE");
    expect(safeDetail("relay", "Relay returned 502")).toBe("Status 502");
    expect(safeDetail("relay", "Relay returned 500 (ECONNRESET)")).toBe("Status 500 (ECONNRESET)");
    expect(safeDetail("relay", "Relay returned 500 (ECONNRESET extra)")).toBe("Status 500");
    expect(safeDetail("relay", "Relay unreachable: TypeError")).toBe("Unreachable");
    expect(safeDetail("other", "Jane Doe wrote: please vote no")).toBeNull();
    expect(sourceLabel("/write?c")).toBe("Democracy.io");
    expect(sourceLabel("unknown")).toBe("Old site");
    expect(parseRange("90d")).toBe("90d");
    expect(parseRange("1y")).toBe("7d");
    expect(parseRange("constructor")).toBe("7d");
  });

  it("rounds the delivered share down, without floating-point slips", () => {
    expect(deliveredPct({ delivered: 999, failed: 1 })).toBe("99%");
    expect(deliveredPct({ delivered: 29, failed: 71 })).toBe("29%");
    expect(deliveredPct({ delivered: 57, failed: 43 })).toBe("57%");
  });

  it("calls a stuck queue bad whatever the delivered share, and doesn't count no-form offices against it", () => {
    const v = (o: Partial<Parameters<typeof verdict>[0]>) => verdict({ delivered: 0, failed: 0, failedNoForm: 0, stuck: 0, unsolved: 0, ...o });
    expect(v({ delivered: 100, stuck: 3 }).tone).toBe("bad");
    expect(v({ failed: 5, failedNoForm: 5 })).toEqual({ tone: "good", text: "Only offices with no usable form failed" });
    expect(v({ delivered: 99, failed: 1 }).tone).toBe("ok");
    expect(v({ delivered: 90, failed: 10 }).tone).toBe("bad");
    expect(v({}).tone).toBe("none");
    // 99 expected no-form failures don't hide that the one real attempt failed.
    expect(v({ failed: 100, failedNoForm: 99 }).tone).toBe("bad");
    // A CAPTCHA nobody finished isn't "All delivered".
    expect(v({ delivered: 1, unsolved: 1 }).tone).toBe("bad");
  });
});

describe("bucketSlots", () => {
  const rows = [
    { slot: "2026-12-12T01:00", delivered: 2, failed: 1, waiting: 0 },
    { slot: "2026-12-12T07:45", delivered: 1, failed: 0, waiting: 0 },
  ];
  it("makes one bar per hour for a day, with empty bars for quiet hours", () => {
    const b = bucketSlots(rows, { range: "24h", since: "2026-12-11T08:30:00.000Z", until: "2026-12-12T08:30:00.000Z", timeZone: "UTC" });
    expect(b).toHaveLength(25);
    expect(b.find((x) => x.label === "Sat, Dec 12, 1–2 AM")).toMatchObject({ delivered: 2, failed: 1 });
    expect(b.reduce((s, x) => s + x.delivered, 0)).toBe(3);
  });

  it("groups by the viewer's local day", () => {
    // 01:00 UTC on Dec 12 is still Dec 11 in Los Angeles.
    const b = bucketSlots(rows, { range: "30d", since: "2026-11-12T08:00:00.000Z", until: "2026-12-12T08:00:00.000Z", timeZone: "America/Los_Angeles" });
    expect(b.find((x) => x.key === "2026-12-11")).toMatchObject({ delivered: 3, failed: 1, label: "Fri, Dec 11" });
    expect(new Set(b.map((x) => x.key)).size).toBe(b.length);
  });

  it("puts a :30 slot on the right local day in a half-hour zone", () => {
    // 18:30 UTC is 00:00 the next day in Kolkata (UTC+5:30); 18:00 UTC is still the day before.
    const b = bucketSlots(
      [
        { slot: "2026-12-10T18:00", delivered: 1, failed: 0, waiting: 0 },
        { slot: "2026-12-10T18:30", delivered: 5, failed: 0, waiting: 0 },
      ],
      { range: "30d", since: "2026-11-12T00:00:00.000Z", until: "2026-12-12T00:00:00.000Z", timeZone: "Asia/Kolkata" },
    );
    expect(b.find((x) => x.key === "2026-12-10")!.delivered).toBe(1);
    expect(b.find((x) => x.key === "2026-12-11")!.delivered).toBe(5);
  });

  it("puts a :45 slot on the right local day in Kathmandu", () => {
    // 18:15 UTC is 00:00 the next day in Kathmandu (UTC+5:45); 18:00 UTC is 23:45 the day before.
    const b = bucketSlots(
      [
        { slot: "2026-12-10T18:00", delivered: 1, failed: 0, waiting: 0 },
        { slot: "2026-12-10T18:15", delivered: 5, failed: 0, waiting: 0 },
      ],
      { range: "30d", since: "2026-11-12T00:00:00.000Z", until: "2026-12-12T00:00:00.000Z", timeZone: "Asia/Kathmandu" },
    );
    expect(b.find((x) => x.key === "2026-12-10")!.delivered).toBe(1);
    expect(b.find((x) => x.key === "2026-12-11")!.delivered).toBe(5);
  });

  it("keeps a 4-hour block whole across the fall-back change", () => {
    const b = bucketSlots([], { range: "7d", since: "2026-10-29T00:00:00.000Z", until: "2026-11-04T00:00:00.000Z", timeZone: "America/New_York" });
    expect(b.filter((x) => x.label === "Sun, Nov 1, 12–4 AM")).toHaveLength(1);
    expect(b.filter((x) => x.tick === "Sun")).toHaveLength(1);
  });

  it("gives the repeated fall-back hour two bars", () => {
    // New York, Nov 1 2026: 1–2 AM happens at 05:00 UTC (EDT) and again at 06:00 UTC (EST).
    const b = bucketSlots(
      [
        { slot: "2026-11-01T05:00", delivered: 1, failed: 0, waiting: 0 },
        { slot: "2026-11-01T06:00", delivered: 2, failed: 0, waiting: 0 },
      ],
      { range: "24h", since: "2026-11-01T00:00:00.000Z", until: "2026-11-01T23:59:00.000Z", timeZone: "America/New_York" },
    );
    const oneAm = b.filter((x) => x.label.startsWith("Sun, Nov 1, 1–2 AM"));
    expect(oneAm.map((x) => x.delivered)).toEqual([1, 2]);
    expect(oneAm[1].label).toBe("Sun, Nov 1, 1–2 AM EST");
  });

  it("labels 4-hour blocks and Monday weeks", () => {
    const four = bucketSlots(rows, { range: "7d", since: "2026-12-05T08:00:00.000Z", until: "2026-12-12T08:00:00.000Z", timeZone: "UTC" });
    expect(four.find((x) => x.label === "Sat, Dec 12, 12–4 AM")).toMatchObject({ delivered: 2 });
    expect(four.find((x) => x.label === "Sat, Dec 12, 4–8 AM")).toMatchObject({ delivered: 1 });
    const weeks = bucketSlots(rows, { range: "90d", since: "2026-09-13T08:00:00.000Z", until: "2026-12-12T08:00:00.000Z", timeZone: "UTC" });
    expect(weeks.at(-1)).toMatchObject({ key: "2026-12-07", label: "Week of Dec 7", delivered: 3 });
  });

  it("falls back to UTC for an unknown time zone", () => {
    const b = bucketSlots(rows, { range: "24h", since: "2026-12-11T08:00:00.000Z", until: "2026-12-12T08:00:00.000Z", timeZone: "Not/AZone" });
    expect(b.length).toBeGreaterThan(20);
  });
});
