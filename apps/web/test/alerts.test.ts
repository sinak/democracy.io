import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LegislatorIndex, NO_FORM_OFFICES, OWN_SENDER_OFFICES } from "@dio/core";
import { checkAlerts, deliveryHealth, deliveryProblem } from "../app/lib/alerts.server";
import { setLegislatorDataForTest } from "../app/lib/legislators.server";
import { fillOutForm, getFormsResilient } from "../app/lib/potc.server";
import { sendHealth } from "../app/lib/send-health.server";
import { sendMessages } from "../app/lib/send.server";
import { freshDb, insertSubmission } from "./helpers/d1";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil() {} }));

it.each([
  ["Errno::ECONNREFUSED", " (ECONNREFUSED)"],
  ["HTTP 503 Service Unavailable", " (HTTP 503)"],
  ["request timed out", " (timeout)"],
  ["unrecognized text", ""],
])("keeps only a recognized reason from a 5xx (%s)", async (body, suffix) => {
  const relay = { url: "http://localhost", secret: crypto.randomUUID() };
  const msg = { bio_id: "X000001", fields: {}, campaign_tag: "" };
  await expect(fillOutForm(relay, msg, "", async () => new Response(body, { status: 500 })))
    .rejects.toMatchObject({ message: `Relay returned 500${suffix}`, retryable: true });
});

describe("deliveryProblem", () => {
  it("stays quiet with few sends or mostly successes", () => {
    expect(deliveryProblem({ attempts: 3, failures: 3, stuck: 0 })).toBeNull();
    expect(deliveryProblem({ attempts: 20, failures: 5, stuck: 2 })).toBeNull();
  });
  it("reports mass failures and a stuck queue", () => {
    expect(deliveryProblem({ attempts: 10, failures: 9, stuck: 0 })).toMatch(/9 of 10/);
    expect(deliveryProblem({ attempts: 0, failures: 0, stuck: 4 })).toMatch(/4 messages have waited/);
  });
});

describe("checkAlerts", () => {
  let t: Awaited<ReturnType<typeof freshDb>>;
  beforeAll(async () => {
    t = await freshDb();
  });
  afterAll(async () => t?.dispose());
  const own = OWN_SENDER_OFFICES[0];
  const noForm = NO_FORM_OFFICES[0].bioguide;
  const index = LegislatorIndex.fromRaw(["X000001", "X000002", "X000003", "X000004", own, noForm].map((bioguide, i) => ({
    id: { bioguide }, name: { first: "", last: "" },
    terms: [{ type: i < 2 ? "rep" : "sen", state: "CA", start: "2025-01-03", end: "2031-01-03" }],
  })), new Date("2026-12-01"));
  beforeEach(async () => {
    await t.db.batch([t.db.prepare("DELETE FROM message_submissions"), t.db.prepare("DELETE FROM alert_log")]);
    setLegislatorDataForTest(index);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function addSend(id: string, status: string, minutesAgo: number) {
    const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    await t.db
      .prepare(
        `INSERT INTO message_submissions (id, batch_id, submitted_at, endpoint, bioguide_id, subject, message_body, subject_length, message_length, delivery_status)
         VALUES (?, ?, ?, 'fill-out-form', 'S000033', 's', 'b', 1, 1, ?)`,
      )
      .bind(id, `b-${id}`, at, status)
      .run();
  }

  function env(site: string) {
    const sent: Array<{ to: string; subject: string; text: string }> = [];
    return {
      sent,
      env: {
        DB: t.db,
        ADMIN_EMAIL: "admin@example.org",
        SITE_URL: site,
        OPENROUTER_API_KEY: "test-key",
        EMAIL: { send: async (m: { to: string; subject: string; text: string }) => void sent.push(m) },
      },
    };
  }

  const spendAt = (usage: number) =>
    (async () => new Response(JSON.stringify({ data: { usage: 999, usage_monthly: usage, limit: 50, limit_reset: "monthly" } }))) as unknown as typeof fetch;

  function hour(h: number) {
    vi.setSystemTime(Date.UTC(2026, 11, 1, h));
    setLegislatorDataForTest(index);
  }

  function letter(id: string, status: string, error: string | null = null, minutes = 30, subject = "") {
    return insertSubmission(t.db, {
      bioguide_id: id, delivery_status: status, delivery_error: error, district: "01",
      submitted_at: new Date(Date.now() - minutes * 60_000).toISOString(), subject, message_body: "",
    });
  }

  it.each([
    ["House", "X000001", "X000002"],
    ["Senate", "X000003", "X000004"],
  ])("requires failures at two %s offices, looking back further when the last hour has one", async (chamber, first, second) => {
    const a = env("https://democracy.io");
    for (let i = 0; i < 3; i++) await letter(first, "error", "Relay returned 500");
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent.length).toBe(0);

    await letter(second, "error", "Relay returned 500", 150);
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent[0].subject).toContain(chamber);
  });

  it("alerts when every House letter times out, which we record as unconfirmed", async () => {
    const a = env("https://democracy.io");
    for (const id of ["X000001", "X000001", "X000002"]) await letter(id, "error", "submitted_unconfirmed");
    for (let i = 0; i < 3; i++) await letter(own, "error", "submitted_unconfirmed");
    await checkAlerts(a.env, spendAt(0));
    const routes = a.sent.filter(m => /House|our sender/.test(m.subject));
    expect(routes.map(m => m.subject)).toEqual([expect.stringContaining("House")]);
    expect(routes[0].text).toContain("No confirmation (3)");
  });

  it("allows for unconfirmed deliveries and retries in the outage email", async () => {
    const a = env("https://democracy.io");
    await letter("X000001", "error", "submitted_unconfirmed");
    await letter("X000001", "error", "Relay returned 500");
    await letter("X000002", "queued", "Relay returned 500");
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent[0].text).toContain("3 of 3 letters to 2 offices failed or weren't confirmed, and some may still be retried.");
  });

  async function houseFailures() {
    return Promise.all(["X000001", "X000001", "X000002"].map(id => letter(id, "error", "Relay returned 500")));
  }

  it("clears the outage when a held letter succeeds days later without new traffic", async () => {
    const a = env("https://democracy.io");
    hour(1);
    const [retry] = await houseFailures();
    await checkAlerts(a.env, spendAt(0));

    hour(73);
    await t.db.prepare("UPDATE message_submissions SET delivery_status = 'success', delivery_error = NULL WHERE id = ?").bind(retry).run();
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent.map(m => m.subject)).toEqual([expect.stringContaining("is failing"), expect.stringContaining("working again")]);
    expect(await t.db.prepare("SELECT sent_at FROM alert_log WHERE key = 'delivery-house-since'").first()).toBeNull();
  });

  it("reports continuing failures after six hours despite an older success", async () => {
    const a = env("https://democracy.io");
    hour(1);
    await houseFailures();
    await checkAlerts(a.env, spendAt(0));
    hour(4);
    await letter("X000002", "success");
    hour(6);
    await houseFailures();
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent.length).toBe(1);
    hour(7);
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent[1].subject).toContain("House delivery via Phantom is failing");
  });

  it("doesn't call an older letter's success a recovery once new failures were reported", async () => {
    const a = env("https://democracy.io");
    hour(1);
    const [older] = await houseFailures();
    await checkAlerts(a.env, spendAt(0));
    hour(8);
    await houseFailures();
    await checkAlerts(a.env, spendAt(0));
    await t.db.prepare("UPDATE message_submissions SET delivery_status = 'success', delivery_error = NULL WHERE id = ?").bind(older).run();
    hour(14);
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent.map(m => m.subject)).toEqual([expect.stringContaining("is failing"), expect.stringContaining("is failing")]);
  });

  it("doesn't call it a recovery when letters kept failing between emails", async () => {
    const a = env("https://democracy.io");
    hour(1);
    const [older] = await houseFailures();
    await checkAlerts(a.env, spendAt(0));
    hour(2);
    await t.db.prepare("UPDATE message_submissions SET delivery_status = 'success', delivery_error = NULL WHERE id = ?").bind(older).run();
    await houseFailures();
    await checkAlerts(a.env, spendAt(0));
    hour(7);
    await checkAlerts(a.env, spendAt(0));
    // The general alert can fire too.
    expect(a.sent.map(m => m.subject).filter(m => m.includes("House"))).toEqual([expect.stringContaining("is failing")]);
  });

  it("doesn't count cancelled letters as failures", async () => {
    for (let i = 0; i < 5; i++) await letter("X000001", "error", "cancelled_by_sender");
    expect(await deliveryHealth(t.db)).toEqual({ attempts: 0, failures: 0, stuck: 0 });
  });

  it("sends one alert and one recovery when two hourly runs overlap", async () => {
    const a = env("https://democracy.io");
    const both = () => Promise.all([checkAlerts(a.env, spendAt(0)), checkAlerts(a.env, spendAt(0))]);
    hour(1);
    await houseFailures();
    await both();
    expect(a.sent.map(m => m.subject)).toEqual([expect.stringContaining("House delivery via Phantom is failing")]);
    hour(2);
    await letter("X000001", "success");
    await both();
    expect(a.sent.slice(1).map(m => m.subject)).toEqual([expect.stringContaining("working again")]);
  });

  it("doesn't report an outage again from rows read before an overlapping run's recovery", async () => {
    const a = env("https://democracy.io");
    hour(1);
    await houseFailures();
    await checkAlerts(a.env, spendAt(0));
    hour(2);
    // This run has read the failures, but not yet acted, when another run reports the recovery.
    let raced = false;
    const slow = new Proxy(t.db, {
      get: (d, k) => k === "prepare" ? (sql: string) => {
        const real = d.prepare(sql);
        if (raced || !sql.includes("GROUP BY bioguide_id")) return real;
        return { bind: (...args: unknown[]) => ({ all: async () => {
          const rows = await real.bind(...args).all();
          raced = true;
          await letter("X000001", "success");
          await checkAlerts(a.env, spendAt(0));
          return rows;
        } }) };
      } : (d as any)[k].bind(d),
    });
    await checkAlerts({ ...a.env, DB: slow }, spendAt(0));
    expect(raced).toBe(true);
    expect(a.sent.map(m => m.subject).filter(m => m.includes("House"))).toEqual([
      expect.stringContaining("is failing"), expect.stringContaining("working again"),
    ]);
  });

  it("reports a new outage at the hourly run 17 minutes after the weekly one reported a recovery", async () => {
    const a = env("https://democracy.io");
    hour(1);
    const at = (h: number, m: number) => {
      vi.setSystemTime(Date.UTC(2026, 11, 7, h, m));
      setLegislatorDataForTest(index);
    };
    at(12, 0);
    await houseFailures();
    await checkAlerts(a.env, spendAt(0));
    at(13, 5);
    await letter("X000001", "success");
    at(14, 0);
    await checkAlerts(a.env, spendAt(0));
    at(14, 15);
    await houseFailures();
    at(14, 17);
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent.map(m => m.subject).filter(m => m.includes("House"))).toEqual([
      expect.stringContaining("is failing"), expect.stringContaining("working again"), expect.stringContaining("is failing"),
    ]);
  });

  it("doesn't call it a recovery after a reminder email failed", async () => {
    const a = env("https://democracy.io");
    hour(1);
    const [older] = await houseFailures();
    await checkAlerts(a.env, spendAt(0));
    hour(7);
    await t.db.prepare("UPDATE message_submissions SET delivery_status = 'success', delivery_error = NULL WHERE id = ?").bind(older).run();
    await houseFailures();
    await checkAlerts({ ...a.env, EMAIL: { send: async () => { throw new Error("email down"); } } }, spendAt(0)).catch(() => {});
    hour(12);
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent.filter(m => m.subject.includes("working again"))).toEqual([]);
  });

  it("still reports one route when another route's email fails", async () => {
    const a = env("https://democracy.io");
    hour(1);
    await houseFailures();
    for (const id of ["X000003", "X000003", "X000004"]) await letter(id, "error", "Relay returned 500");
    const send = async (m: { subject: string }) => {
      if (m.subject.includes("House")) throw new Error("email down");
      a.sent.push(m as never);
    };
    await expect(checkAlerts({ ...a.env, EMAIL: { send } } as typeof a.env, spendAt(0))).rejects.toThrow("email down");
    expect(a.sent.map(m => m.subject)).toContainEqual(expect.stringContaining("Senate delivery via Phantom is failing"));
  });

  it("tries a failed alert or recovery email again the next hour", async () => {
    const a = env("https://democracy.io");
    const down = { ...a.env, EMAIL: { send: async () => { throw new Error("email down"); } } };
    const since = () => t.db.prepare("SELECT sent_at FROM alert_log WHERE key = 'delivery-house-since'").first();
    hour(1);
    await houseFailures();
    await expect(checkAlerts(down, spendAt(0))).rejects.toThrow("email down");
    expect(await since()).toBeNull();
    hour(2);
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent.map(m => m.subject)).toEqual([expect.stringContaining("is failing")]);
    await letter("X000001", "success");
    await expect(checkAlerts(down, spendAt(0))).rejects.toThrow("email down");
    expect(await since()).not.toBeNull();
    hour(3);
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent.slice(1).map(m => m.subject)).toEqual([expect.stringContaining("working again")]);
  });

  it("reports a new outage soon after a recovery", async () => {
    const a = env("https://democracy.io");
    hour(1);
    await houseFailures();
    await checkAlerts(a.env, spendAt(0));
    hour(2);
    await letter("X000001", "success");
    await checkAlerts(a.env, spendAt(0));
    hour(3);
    await houseFailures();
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent.map(m => m.subject)).toEqual([
      expect.stringContaining("is failing"), expect.stringContaining("working again"), expect.stringContaining("is failing"),
    ]);
  });

  it("counts a handoff even when the error mentions reCAPTCHA", async () => {
    const a = env("https://democracy.io");
    await houseFailures();
    await letter("X000002", "queued_an", "an_assumed: Error has occurred while filling out the remote form: reCAPTCHA");
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent.length).toBe(0);
  });

  it("spots a House outage among twice as many Senate successes and reports recovery once", async () => {
    const a = env("https://democracy.io");
    const alerts = () => a.sent.filter(m => m.subject.includes("House"));
    hour(0);
    await letter("X000001", "success");
    // One statement for the whole outage: row-by-row inserts are too slow when every suite runs at once.
    const outage = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2026, 11, 1, i, 30)).toISOString()).flatMap(at => [
      ...["X000001", "X000001", "X000002"].map(office => ({ at, office, status: "queued", error: "Relay returned 500" })),
      ...Array.from({ length: 6 }, () => ({ at, office: "X000003", status: "success", error: null })),
    ]);
    await t.db.prepare(
      `INSERT INTO message_submissions (id, batch_id, submitted_at, endpoint, bioguide_id, subject, message_body, subject_length, message_length, delivery_status, delivery_error, district)
       SELECT hex(randomblob(16)), hex(randomblob(16)), value->>'at', 'test', value->>'office', '', '', 0, 0, value->>'status', value->>'error', '01' FROM json_each(?)`,
    ).bind(JSON.stringify(outage)).run();
    const emailed: number[] = [];
    for (const h of [1, 2, 6, 7]) {
      hour(h);
      await t.db.prepare("UPDATE message_submissions SET delivery_status = 'error' WHERE delivery_status = 'queued' AND submitted_at < ?")
        .bind(new Date(Date.now() - 3 * 3600_000).toISOString()).run();
      await checkAlerts(a.env, spendAt(0));
      if (alerts().length > emailed.length) emailed.push(h);
    }
    expect(emailed).toEqual([1, 7]);
    expect(alerts()[0].text).toMatch(/3 of 3.*failed/);
    expect(alerts()[0].text).toContain("2026-12-01 00:00 UTC");
    expect(alerts()[0].text).toContain("2 offices");
    expect(alerts()[0].text).toContain("HTTP 500 from Phantom");
    hour(8);
    await letter("X000001", "queued_an");
    await checkAlerts(a.env, spendAt(0));
    expect(alerts()).toHaveLength(2);
    hour(9);
    await letter("X000002", "success");
    await checkAlerts(a.env, spendAt(0));
    hour(10);
    await checkAlerts(a.env, spendAt(0));
    expect(alerts()).toHaveLength(3);
    expect(alerts()[2].subject).toMatch(/working again/);
  });

  it("widens only on quiet routes, ignores an isolated failure and notices a successful retry", async () => {
    const a = env("https://democracy.io");
    hour(1);
    await letter("X000003", "error", "Relay returned 500");
    for (let h = 1; h <= 6; h++) {
      hour(h);
      await checkAlerts(a.env, spendAt(0));
    }
    await letter("X000003", "error", "Relay returned 500");
    await letter("X000003", "error", "Relay returned 500", 95);
    await letter("X000003", "queued", null, 0);
    await letter("X000003", "queued", "Sender retry pending", 0);
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent).toHaveLength(0);
    const retry = await letter("X000004", "queued", "Relay returned 500", 190);
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent).toHaveLength(1);
    expect(a.sent[0].subject).toContain("Senate");
    expect(a.sent[0].text).toContain("2026-12-01 02:00 UTC");
    hour(7);
    await t.db.prepare("UPDATE message_submissions SET delivery_status = 'success', delivery_error = NULL WHERE id = ?").bind(retry).run();
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent[1].subject).toContain("working again");
    hour(8);
    for (const id of ["X000003", "X000003", "X000004"]) await letter(id, "error", "Relay returned 500");
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent).toHaveLength(3);
    hour(12);
    for (const id of ["X000003", "X000003", "X000004"]) await letter(id, "error", "Relay returned 500");
    await letter("X000003", "success");
    await checkAlerts(a.env, spendAt(0));
    expect(a.sent).toHaveLength(4);
    expect(a.sent[3].subject).toContain("working again");
  });

  it("separates our sender and Senate, skipping exclusions and counting handoffs against an outage", async () => {
    hour(1);
    const a = env("https://democracy.io");
    for (const error of ["no_contact_form", "captcha_after_retry", "captcha_required", "Missing parameters ($TOPIC).", "cancelled_by_sender: error"]) {
      await letter("X000003", "error", error);
    }
    await letter(noForm, "error", "Relay returned 500");
    await letter("X000003", "captcha_needed");
    await letter("X000003", "error", "Relay returned 500", 10, "TEST - please ignore");
    for (const id of ["X000001", "X000001", "X000002"]) {
      await letter(id, "error", "Relay returned 500");
      await letter(own, "queued", "Sender returned 503");
    }
    await letter("X000002", "queued_an");
    const staging = env("https://staging.democracy.io");
    await checkAlerts(staging.env, spendAt(0));
    expect(staging.sent).toHaveLength(0);
    await checkAlerts(a.env, spendAt(0));
    const routes = () => a.sent.filter(m => /House|Senate|our sender/i.test(m.subject));
    expect(routes().map(m => m.subject)).toEqual([expect.stringMatching(/our sender/i)]);
    for (const id of ["X000003", "X000003", "X000004"]) await letter(id, "error", "Relay returned 500");
    await checkAlerts(a.env, spendAt(0));
    expect(routes()[1].subject).toContain("Senate");
    expect(routes()[1].text).toMatch(/3 of 3.*failed/);
  });

  it("keeps only the Phantom exception on queued and final failures, in logs and in alerts", async () => {
    const a = env("https://democracy.io");
    const relay = { url: "http://localhost", secret: crypto.randomUUID() };
    const words = Array.from({ length: 3 }, () => crypto.randomUUID().slice(0, 8).replace(/\d/g, d => "ghijklmnop"[Number(d)]));
    const echoed = `${words[0]} ${words[1]}, 123 ${words[2]} Street`;
    const fetchImpl = async () => Response.json({ error: `NoMethodError: ${echoed}` }, { status: 500 });
    const logs = (["warn", "error", "info", "log"] as const).map(k => vi.spyOn(console, k).mockImplementation(() => {}));
    await getFormsResilient(relay, ["X000001"], { fetchImpl });
    for (const queued of [true, true, false]) {
      const bioguideId = queued ? "X000001" : "X000002";
      await sendMessages({
        address: { address: "", components: {}, state: "", district: "" },
        sender: { firstName: "", lastName: "", email: "" }, subject: "", message: "", endpoint: "/write",
        recipients: [{ bioguideId, chamber: "house", greeting: "", recipientName: "" }],
      }, { db: t.db, relay, defaultCampaignTag: "", fetchImpl, queue: queued ? { send: async () => {} } : undefined });
    }
    await checkAlerts(a.env, spendAt(0));
    const rows = (await t.db.prepare("SELECT * FROM message_submissions").all()).results;
    const output = JSON.stringify([rows, logs.map(l => l.mock.calls), a.sent], (_, v) => v instanceof Error ? v.message : v);
    expect(words.some(word => output.includes(word))).toBe(false);
    expect(rows.map(r => r.delivery_error)).toEqual(Array(3).fill("Relay returned 500 (NoMethodError)"));
    expect((await sendHealth(t.db, { range: "24h" })).recent[0].detail).toBe("Status 500 (NoMethodError)");
    expect(a.sent[0].text).toContain("HTTP 500 from Phantom");
  });

  it("emails once when monthly AI spending passes 80%, and not below it", async () => {
    const a = env("https://staging.democracy.io");
    expect((await checkAlerts(a.env, spendAt(30))).spend).toBe(false);
    expect((await checkAlerts(a.env, spendAt(41))).spend).toBe(true);
    expect((await checkAlerts(a.env, spendAt(45))).spend).toBe(false);
    expect(a.sent).toHaveLength(1);
    expect(a.sent[0].subject).toMatch(/82%/);
  });

  it("alerts on stuck deliveries in production only, at most every few hours", async () => {
    for (const i of [1, 2, 3]) await addSend(`stuck-${i}`, "queued", 90);
    await addSend("fresh", "queued", 5);
    expect(await deliveryHealth(t.db)).toMatchObject({ stuck: 3 });

    const staging = env("https://staging.democracy.io");
    expect((await checkAlerts(staging.env, spendAt(0))).delivery).toBe(false);

    const prod = env("https://democracy.io");
    expect((await checkAlerts(prod.env, spendAt(0))).delivery).toBe(true);
    expect((await checkAlerts(prod.env, spendAt(0))).delivery).toBe(false);
    expect(prod.sent[0].text).toMatch(/3 messages have waited/);
    expect(prod.sent[0].text).not.toMatch(/S000033/);
  });
});
