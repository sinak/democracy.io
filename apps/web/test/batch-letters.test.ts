import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { LegislatorIndex, OWN_SENDER_OFFICES, verifyRelayRequest, type POTCMessage } from "@dio/core";
import { env } from "../app/lib/config.server";
import { deleteAccount } from "../app/lib/auth.server";
import { firstPossibleBatch } from "../app/lib/batch-letters.server";
import { crossSiteBlocked } from "../app/lib/cross-site.server";
import { openValue, sha256Hex } from "../app/lib/crypto.server";
import { heldDeps } from "../app/lib/held-letters-env.server";
import { cancelHeld, heldSummary, processResend, runHeldLetters, type HeldPayload, type QueuedResend } from "../app/lib/held-letters.server";
import { setLegislatorDataForTest } from "../app/lib/legislators.server";
import { EXPIRED_CLAIM } from "../app/lib/send-claims.server";
import { sendMessages, solveCaptcha, type SendRequest } from "../app/lib/send.server";
import { action, loader } from "../app/routes/resend";
import { freshDb, insertSubmission } from "./helpers/d1";

vi.mock("cloudflare:workers", () => ({
  env: { SESSION_SECRET: "s".repeat(40), RELAY_URL: "https://relay.test", RELAY_SECRET: "r".repeat(40),
    SITE_URL: "https://site.test", ADMIN_EMAIL: "admin@example.test" },
  waitUntil() {},
}));

const hour = 3600_000;
const office = "B001243";
const senate = "Z000002";
const house = "Z000003";
const own = OWN_SENDER_OFFICES[0];
const letter: SendRequest = {
  address: { address: "Private street", district: "1", state: "CA", components: { streetName: "Private", streetSuffix: "Street" } },
  sender: { firstName: "Private", lastName: "Signer", email: "private@example.test" },
  subject: "Fund schools", message: "Please support school funding.",
  recipients: [{ bioguideId: office, chamber: "senate", recipientName: "Senate office", greeting: "Dear Senator," }],
  endpoint: "/write",
};

let db: D1Database;
let dispose: () => Promise<void>;
let now: number;
const mail: { text: string; html?: string; subject: string }[] = [];
const alerts: string[] = [];
const jobs: QueuedResend[] = [];
const fills: POTCMessage[] = [];
const checks: string[] = [];
const delivered = new Map<string, string>();
let failEmail = false;
let lookup: (tag: string) => Response;
let captcha = false;

beforeAll(async () => {
  ({ db, dispose } = await freshDb());
  env.DB = db;
  setLegislatorDataForTest(LegislatorIndex.fromRaw([office, senate, house, own].map(bioguide => ({
    id: { bioguide }, name: { first: "", last: "" },
    terms: [{ type: bioguide === house ? "rep" : "sen", state: "CA", start: "2025-01-03", end: "2099-01-03",
      phone: "202-555-0100", contact_form: "https://office.test/contact" }],
  }))));
  env.EMAIL = { send: async m => {
    if (m.to === "admin@example.test") alerts.push(m.text);
    else if (failEmail) throw new Error("offline");
    else mail.push(m);
    return { messageId: "" };
  } };
  env.DELIVERY_QUEUE = { send: async (job: QueuedResend) => jobs.push(job) } as unknown as Queue;
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    const body = String(init.body);
    const headers = new Headers(init.headers);
    const signed = await verifyRelayRequest("r".repeat(40), init.method!, url.pathname, body,
      headers.get("x-dio-timestamp")!, headers.get("x-dio-signature")!);
    if (!signed.ok) return new Response(null, { status: 401 });
    const msg = JSON.parse(body);
    if (url.pathname === "/letter-status" && Object.keys(msg).join() === "campaign_tag") {
      checks.push(msg.campaign_tag);
      return lookup(msg.campaign_tag);
    }
    if (url.pathname === "/retrieve-form-elements") return Response.json({});
    if (url.pathname === "/fill-out-form") {
      fills.push(msg);
      if (captcha) return Response.json({ status: "captcha_needed", uid: "challenge", url: "https://captcha.test/image" });
    }
    return Response.json({ status: "error", message: "An error has occurred while filling out the remote form." });
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await dispose();
});
beforeEach(async () => {
  await db.batch(["held_letters", "message_submissions", "alert_log", "send_claims", "rate_limits"].map(t => db.prepare("DELETE FROM " + t)));
  mail.length = alerts.length = jobs.length = fills.length = checks.length = 0;
  delivered.clear();
  failEmail = captcha = false;
  lookup = tag => Response.json({ successes: delivered.has(tag) ? { [delivered.get(tag)!]: 1 } : {} });
});

const deps = () => ({ ...heldDeps()!, now: () => now });
const run = () => runHeldLetters(deps());
const post = (url: string) => action({ request: new Request(url, { method: "POST" }) });
const get = (url: string) => loader({ request: new Request(url) });
const copy = (id: string) => db.prepare("SELECT * FROM held_letters WHERE submission_id = ?").bind(id).first<any>();
const record = (id: string) => db.prepare("SELECT delivery_status, delivery_error, delivered_at, campaign_tag FROM message_submissions WHERE id = ?").bind(id).first<any>();
async function send(input = letter) {
  const { secret, relay } = deps();
  const [result] = await sendMessages(input, { db, relay, guard: { secret }, hold: { secret }, defaultCampaignTag: "test" });
  now = Date.now();
  return result.submissionId;
}
// Handed off at 14:15, so no batch could have taken it before 17:15.
async function sendBetweenBatches(submitted = "2027-01-02T14:15:00.000Z", resent = 0) {
  const id = await send();
  now = Date.parse("2027-01-02T14:15:00Z");
  await db.batch([
    db.prepare("UPDATE message_submissions SET submitted_at = ? WHERE id = ?").bind(submitted, id),
    db.prepare("UPDATE held_letters SET outcome_at = ?, expires_at = ?, resent = ? WHERE submission_id = ?")
      .bind(new Date(now).toISOString(), new Date(now + 72 * hour).toISOString(), resent, id),
  ]);
  return id;
}
async function control(bioguide_id = senate, hours = -1, deliveredHours: number | null = hours) {
  const campaign_tag = "test-" + crypto.randomUUID().replaceAll("-", "");
  await insertSubmission(db, { bioguide_id, campaign_tag, submitted_at: new Date(now + hours * hour).toISOString(),
    delivered_at: deliveredHours === null ? null : new Date(now + deliveredHours * hour).toISOString() });
  delivered.set(campaign_tag, bioguide_id);
  return campaign_tag;
}
const controls = async () => [await control(), await control()];
async function offer() {
  const id = await send();
  await controls();
  now += 25 * hour;
  await run();
  expect(mail).toHaveLength(1);
  const url = mail[0].text.match(/https:\/\/site\.test\/resend\?t=[a-f0-9]+/)?.[0];
  if (!url) throw new Error("Missing offer");
  return { id, url };
}

it("seals the handoff without blocking a fresh send after an hour and removes it on confirmation", async () => {
  const id = await send();
  const row = await copy(id);
  expect(row.state).toBe("watching");
  expect(row.payload).not.toMatch(/private|support school/i);
  const opened = await openValue<HeldPayload>("s".repeat(40), "held-letter", row.payload, id);
  expect(opened?.potc.fields.$MESSAGE).toContain("Please support school funding.");
  expect(Date.parse(row.expires_at) - Date.parse(row.outcome_at)).toBe(72 * hour);
  expect(await heldSummary(db)).toEqual([]);
  expect((await db.prepare(`DELETE FROM send_claims WHERE ${EXPIRED_CLAIM}`).bind(new Date(now + 2 * hour).toISOString()).run()).meta.changes).toBe(1);
  delivered.set(fills[0].campaign_tag, office);
  await run();
  expect(await record(id)).toMatchObject({ delivery_status: "success", delivery_error: null, delivered_at: null });
  expect(await copy(id)).toBeNull();
  expect(mail).toHaveLength(0);
});

it("keeps the status when D1 rejects the sealed copy and skips TEST letters", async () => {
  await db.prepare("CREATE TRIGGER reject_copy BEFORE INSERT ON held_letters BEGIN SELECT RAISE(ABORT, 'full'); END").run();
  try {
    const id = await send();
    expect((await record(id)).delivery_status).toBe("queued_an");
    expect(await copy(id)).toBeNull();
  } finally {
    await db.prepare("DROP TRIGGER reject_copy").run();
  }
  const test = await send({ ...letter, subject: "  TEST - please ignore this" });
  expect((await record(test)).delivery_status).toBe("queued_an");
  expect(await copy(test)).toBeNull();
});

it("keeps a handoff after a CAPTCHA", async () => {
  captcha = true;
  const id = await send();
  expect((await copy(id)).state).toBe("captcha");
  expect((await solveCaptcha(deps(), id, "answer")).status).toBe("queued_an");
  expect((await record(id)).delivered_at).toBeNull();
  expect((await copy(id)).state).toBe("watching");
});

it("keeps campaign metadata and gives each letter a different random tag", async () => {
  const campaign = { campaignId: "campaign", letterVersionId: "version", personalization: "written" as const,
    cwcCampaignUuid: crypto.randomUUID(), orgName: "Schools", orgUrl: "https://org.test" };
  const a = await send({ ...letter, campaign });
  const b = await send({ ...letter, campaign, subject: "More funding" });
  expect(fills).toHaveLength(2);
  expect(fills[0].campaign_tag).not.toBe(fills[1].campaign_tag);
  for (const [i, id] of [a, b].entries()) {
    expect(fills[i].campaign_tag).toMatch(/^test-[a-f0-9]{32}$/);
    expect((await record(id)).campaign_tag).toBe(fills[i].campaign_tag);
    expect(fills[i].fields).toMatchObject({ $CAMPAIGN_UUID: campaign.cwcCampaignUuid, $ORG_NAME: "Schools", $ORG_URL: "https://org.test" });
  }
  expect(await db.prepare("SELECT count(*) AS n FROM message_submissions WHERE campaign_id = 'campaign'").first("n")).toBe(2);
});

it.each([
  ["14:15", "17:15"], ["17:14", "17:15"], ["17:15", "17:15"], ["17:42", "17:42"],
  ["18:25", "18:25"], ["19:14", "19:14"], ["19:15", "23:15"], ["23:20", "23:20"],
  ["22:00", "23:15"], ["01:15", "05:15"],
])("sets the cutoff for a %s UTC handoff to %s", (handoff, limit) => {
  expect(firstPossibleBatch(Date.parse(`2027-01-02T${handoff}:00Z`))).toBe(Date.parse(`2027-01-02T${limit}:00Z`));
});

it("keeps handoffs on both sides of New Year inside the same window", () => {
  expect(firstPossibleBatch(Date.parse("2026-12-31T23:59:59.999Z"))).toBe(Date.parse("2026-12-31T23:59:59.999Z"));
  expect(firstPossibleBatch(Date.parse("2027-01-01T00:01:00Z"))).toBe(Date.parse("2027-01-01T00:01:00Z"));
});

it("offers a resend when only deliveries between handoff and the next window remain", async () => {
  const id = await sendBetweenBatches();
  await control(senate, -4);
  await control(senate, -3);
  delivered.clear();
  await control(senate, 1);
  await control(senate, 2);
  now += 25 * hour;
  await run();
  expect((await copy(id)).state).toBe("offered");
  expect(mail).toHaveLength(1);
});

it.each([[0, "watching", 0], [1, undefined, 1]] as const)("counts from the first try unless the sender asked for a resend (%i)", async (resent, state, mails) => {
  const id = await sendBetweenBatches("2027-01-01T14:15:00.000Z", resent);
  await controls();
  now += 25 * hour;
  await run();
  expect((await copy(id))?.state).toBe(state);
  expect(mail).toHaveLength(mails);
});

it.each([3, 4, null])("ignores earlier submissions delivered at or after the limit or at an unknown time (%s)", async hours => {
  const id = await sendBetweenBatches();
  await control(senate, -4, hours);
  await control(senate, -3, hours);
  now += 25 * hour;
  await run();
  expect((await copy(id)).state).toBe("watching");
  expect(mail).toHaveLength(0);
  expect(checks).toEqual([fills[0].campaign_tag]);
});

it("tries the ten latest deliveries, including a late success from a hold", async () => {
  const id = await sendBetweenBatches();
  for (let i = 1; i <= 10; i++) await control(senate, -i);
  delivered.clear();
  await control(senate, -11, 1);
  await control(senate, -12, 2);
  now += 25 * hour;
  await run();
  expect((await copy(id)).state).toBe("offered");
  expect(checks).toHaveLength(3);
});

it("doesn't mistake cleared records for missing deliveries and tries only ten cached controls", async () => {
  const a = await send();
  await send({ ...letter, subject: "Another letter" });
  const tags = [];
  for (let i = 1; i <= 12; i++) tags.push(await control(senate, -i));
  delivered.clear();
  // One old record survived.
  delivered.set(tags[3], senate);
  now += 25 * hour;
  await run();
  expect(checks).toHaveLength(12);
  expect(new Set(checks).size).toBe(12);
  expect((await copy(a)).state).toBe("watching");
  expect([mail.length, alerts.length, jobs.length]).toEqual([0, 0, 0]);
});

it.each([[senate, 4], [house, -1], [own, -1], [office, -1], [senate, -142]] as const)("excludes ineligible controls (%s, %i hours)", async (office, hours) => {
  const id = await sendBetweenBatches();
  // The cutoff is three hours after handoff, so this is exactly six days before it.
  const eligible = await control(senate, -141);
  await control(office, hours);
  await control(office, hours);
  now += 25 * hour;
  await run();
  expect(checks).toEqual([fills[0].campaign_tag, eligible]);
  expect((await copy(id)).state).toBe("watching");
  expect([mail.length, alerts.length]).toEqual([0, 0]);
});

it.each([404, 502, { successes: [] }, { successes: { Z000002: 0 } }, { successes: {}, error: true }, {}])("ignores a failed or malformed lookup %j", async answer => {
  const id = await send();
  const ok = lookup;
  const tags = await controls();
  lookup = t => tags.includes(t) ? ok(t) : typeof answer === "number" ? new Response(null, { status: answer }) : Response.json(answer);
  now += 25 * hour;
  await run();
  expect(checks).toEqual([fills[0].campaign_tag]);
  expect((await copy(id)).state).toBe("watching");
  expect([mail.length, alerts.length, jobs.length]).toEqual([0, 0, 0]);
});

it("warns only the admin after a full day without working lookups and repeats at most daily", async () => {
  await send();
  lookup = () => new Response(null, { status: 502 });
  await run();
  now += 23 * hour;
  await run();
  expect(alerts).toHaveLength(0);
  now += hour;
  await run();
  now += hour;
  await run();
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toContain("can't tell whether the letters arrived");
  expect(mail).toHaveLength(0);
});

it("waits 24 hours, needs a success for this office, then offers once and alerts with counts", async () => {
  const id = await send();
  await controls();
  delivered.set(fills[0].campaign_tag, senate);
  now += 23 * hour;
  await run();
  expect([mail.length, alerts.length]).toEqual([0, 0]);
  now += 2 * hour;
  await Promise.all([run(), run()]);
  now += hour;
  await run();
  expect(mail).toHaveLength(1);
  expect(mail[0].text).toMatch(/Senate office.*probably didn't/);
  expect(mail[0].text).toMatch(/until .*Pacific time.*two copies/);
  expect(mail[0].text).toContain("typed your email by mistake");
  expect(mail[0].text).toContain("202-555-0100");
  for (const part of [mail[0].subject, mail[0].text, mail[0].html]) expect(part).not.toMatch(/private|signer|school/i);
  expect(alerts).toEqual(["1 letter to 1 office has no recorded delivery after 24 hours.\nB001243: 1"]);
  expect((await copy(id)).state).toBe("offered");
  expect(jobs).toHaveLength(0);
});

it("retries the offer hourly, then expires quietly even with email down", async () => {
  const id = await send();
  await controls();
  failEmail = true;
  now = Date.parse((await copy(id)).outcome_at) + 25 * hour;
  await run();
  const before = await copy(id);
  expect(before.notify).toBe("offer");
  now += hour;
  await run();
  expect((await copy(id)).token_hash !== before.token_hash).toBe(true);
  now += 46 * hour;
  await run();
  expect(await copy(id)).toBeNull();
  expect((await record(id)).delivery_status).toBe("queued_an");
  expect(mail).toHaveLength(0);
});

it("keeps GET private and read-only even for repeated scans", async () => {
  const { id, url } = await offer();
  const row = await copy(id);
  const token = new URL(url).searchParams.get("t")!;
  expect(row.token_hash === await sha256Hex(token)).toBe(true);
  expect(JSON.stringify(row).includes(token)).toBe(false);
  for (let i = 0; i < 12; i++) {
    const response = await get(url);
    const html = await response.text();
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("same-origin");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(html).toContain("Senate office");
    expect(html).toContain("Pacific time");
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(/private|signer|school|script/i.test(html) || html.includes(token)).toBe(false);
  }
  expect(await copy(id)).toEqual(row);
  expect([checks.length, jobs.length, fills.length]).toEqual([3, 0, 1]);
  // The header browsers send for a same-origin form under this page's referrer policy.
  expect(crossSiteBlocked(new Request(url, { method: "POST", headers: { Origin: "https://site.test" } }))).toBe(false);
  expect(crossSiteBlocked(new Request(url, { method: "POST", headers: { Origin: "null" } }))).toBe(true);
});

it.each(["double", "concurrent"])("accepts %s POSTs and repeated jobs only once, with a fresh tag and no third try", async mode => {
  const { id, url } = await offer();
  const first = fills[0].campaign_tag;
  if (mode === "double") {
    await post(url);
    await post(url);
  } else await Promise.all([post(url), post(url)]);
  expect(jobs).toHaveLength(1);
  const next = (await record(id)).campaign_tag;
  expect(next).toMatch(/^[a-z0-9.-]{1,40}-[a-f0-9]{32}$/);
  expect(next).not.toBe(first);
  await Promise.all([processResend(deps(), jobs[0]), processResend(deps(), jobs[0])]);
  expect(fills).toHaveLength(2);
  expect(fills[1].campaign_tag).toBe(next);
  expect(fills[1].fields.$MESSAGE).toContain("Please support school funding.");
  expect(Date.parse((await copy(id)).expires_at)).toBe(now + 72 * hour);
  // Handed off, not delivered: a later confirmation mustn't make it look dated.
  expect((await record(id)).delivered_at).toBeNull();
  now += 25 * hour;
  await run();
  expect(checks.at(-3)).toBe(next);
  expect(mail).toHaveLength(2);
  expect(mail[1].text).toContain("202-555-0100");
  expect(mail[1].text).toContain("https://office.test/contact");
  expect(mail[1].html).not.toContain("/resend");
  expect(await copy(id)).toBeNull();
});

it("leaves a link intact during a failed recheck and stops if delivery arrived before the click", async () => {
  const { id, url } = await offer();
  const before = await copy(id);
  const ok = lookup;
  lookup = () => new Response(null, { status: 404 });
  expect(await (await post(url)).text()).toContain("try again later");
  expect(await copy(id)).toEqual(before);
  lookup = ok;
  delivered.set(fills[0].campaign_tag, office);
  expect(await (await post(url)).text()).toContain("message arrived");
  expect(await copy(id)).toBeNull();
  expect((await record(id)).delivery_status).toBe("success");
  expect(jobs).toHaveLength(0);
});

it.each(["delete", "cancel", "expire"])("invalidates the link on %s", async reason => {
  const { id, url } = await offer();
  if (reason === "delete") {
    await db.prepare("UPDATE message_submissions SET user_id = 'account' WHERE id = ?").bind(id).run();
    await deleteAccount(db, "account");
  } else if (reason === "cancel") {
    expect(await cancelHeld(db, id)).toBe("queued_an");
  } else {
    await db.prepare("UPDATE held_letters SET expires_at = '2000-01-01'").run();
  }
  const invalid = await (await get("https://site.test/resend?t=bad")).text();
  expect(await (await get(url)).text()).toBe(invalid);
  expect(await (await post(url)).text()).toBe(invalid);
  expect(jobs).toHaveLength(0);
  if (reason !== "expire") expect(await copy(id)).toBeNull();
});

it("checks a previously visited letter ahead of a full page of newer arrivals", async () => {
  const id = await send();
  const earlier = new Date(now - hour).toISOString();
  await db.prepare("UPDATE held_letters SET outcome_at = ?, last_tried_at = ?").bind(earlier, earlier).run();
  // New arrivals can have no check time yet. They mustn't jump the line.
  await db.batch([
    db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100)
      INSERT INTO message_submissions (id, batch_id, endpoint, bioguide_id, subject, message_body, subject_length, message_length, delivery_status)
      SELECT 'new-' || i, 'batch', 'test', ?, 'a', 'b', 1, 1, 'queued_an' FROM n`).bind(office),
    db.prepare(`INSERT INTO held_letters (submission_id, bioguide_id, payload, state, next_try_at, created_at, outcome_at, expires_at)
      SELECT id, bioguide_id, 'old', 'watching', submitted_at, submitted_at, submitted_at, '2099-01-01'
      FROM message_submissions WHERE batch_id = 'batch'`),
  ]);
  delivered.set(fills[0].campaign_tag, office);
  await run();
  expect((await record(id)).delivery_status).toBe("success");
  expect(await db.prepare("SELECT count(*) AS n FROM held_letters WHERE last_tried_at IS NULL").first("n")).toBe(1);
});

it("rate limits repeated POSTs before another lookup", async () => {
  const { url } = await offer();
  const request = new Request(url, { method: "POST", headers: { "CF-Connecting-IP": "192.0.2.1" } });
  lookup = () => new Response(null, { status: 502 });
  for (let i = 0; i < 60; i++) expect((await action({ request })).status).toBe(503);
  expect((await action({ request })).status).toBe(429);
  expect(checks).toHaveLength(63);
  expect(jobs).toHaveLength(0);
});

it("retries a failed email once the lease is due and stops emailing after delivery", async () => {
  await send();
  await controls();
  failEmail = true;
  now += 25 * hour;
  await run();
  failEmail = false;
  now += hour - 1;
  await run();
  expect(mail).toHaveLength(0);
  now++;
  await Promise.all([run(), run()]);
  now += hour;
  await run();
  expect(mail).toHaveLength(1);
  expect(mail[0].text).toContain("/resend?t=");
});
