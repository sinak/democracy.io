import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkAlerts, deliveryHealth, deliveryProblem } from "../app/lib/alerts.server";
import { freshDb } from "./helpers/d1";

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
