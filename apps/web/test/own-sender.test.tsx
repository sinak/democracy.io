import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { LegislatorIndex, OWN_SENDER_OFFICES, verifyRelayRequest } from "@dio/core";
import { freshDb, insertSubmission, statements } from "./helpers/d1";
import { consumeSignInToken, createSignInToken, sessionCookie } from "../app/lib/auth.server";
import { messageHistory } from "../app/lib/account.server";
import { heldDeps } from "../app/lib/held-letters-env.server";
import { pickTopicFromForm } from "../app/lib/deliver.server";
import { action as write } from "../app/routes/write";
import { outbox } from "../app/lib/email.server";
import { env } from "../app/lib/config.server";
import { setLegislatorDataForTest } from "../app/lib/legislators.server";
import { d1FormCache, getFormsResilient, type RelayConfig } from "../app/lib/potc.server";
import { processQueuedDelivery, sendMessages, solveCaptcha, type QueuedDelivery, type SendRequest } from "../app/lib/send.server";
import { processResend, retryOfficeNow, runHeldLetters, type OutgoingEmail, type QueuedResend } from "../app/lib/held-letters.server";
import { topicAfterMissing } from "../app/lib/topics.server";
import { newReceipt, readReceipt } from "../app/lib/receipts.server";
import { signValue } from "../app/lib/crypto.server";
import Sent, { loader as sentLoader } from "../app/routes/sent";
import Privacy from "../app/routes/privacy";
import Copy, { loader as copyLoader } from "../app/routes/copy";
import { loader as health } from "../app/routes/health";

vi.mock("cloudflare:workers", () => ({ waitUntil: () => {}, env: { SESSION_SECRET: "s".repeat(40), RELAY_URL: "https://relay.test", RELAY_SECRET: "r".repeat(40), SENDER_URL: "https://sender.test", SENDER_SECRET: "y".repeat(40) } }));

const ours = "M001153";
const theirs = "S001195";
const sender = { url: "https://sender.test", secret: "y".repeat(40) };
const relay = { url: "https://relay.test", secret: "r".repeat(40), sender, ownOffices: new Set([ours]) };
const secret = "s".repeat(40);
const fillError = "An error has occurred while filling out the remote form";
const unconfirmed = "submitted_unconfirmed";
const captchaNote = "This office's form asks you to prove you're a person, which we can't do for you.";
const failure = (message: string) => Response.json({ status: "error", message });
const busy = () => Response.json({ error: "busy" }, { status: 503 });
const ok = () => Response.json({ status: "success" });
const entry = { required_actions: [{ value: "$TOPIC", options_hash: ["Education", "Health"] }] };

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => {
  ({ db, dispose } = await freshDb());
  env.DB = db;
  await db.prepare("INSERT INTO users (id, email) VALUES ('u1', 'a@example.test')").run();
  setLegislatorDataForTest(LegislatorIndex.fromRaw([{
    id: { bioguide: ours }, name: { first: "A", last: "Member" },
    terms: [{ type: "sen", state: "WA", start: "2020-01-01", end: "2099-01-01", phone: "202-555-0100", contact_form: "https://office.test/contact" }],
  }, {
    id: { bioguide: theirs }, name: { first: "B", last: "Other" },
    terms: [{ type: "sen", state: "WA", start: "2020-01-01", end: "2099-01-01" }],
  }, {
    id: { bioguide: "X000001" }, name: { first: "C", last: "First" },
    terms: [{ type: "rep", state: "WA", district: 1, start: "2020-01-01", end: "2099-01-01" }],
  }]));
});
afterAll(() => dispose());
beforeEach(async () => {
  await db.batch(["held_letters", "send_claims", "message_submissions", "office_forms", "rate_limits"].map((table) => db.prepare(`DELETE FROM ${table}`)));
});

function request(...ids: string[]): SendRequest {
  return {
    address: { address: "Test", state: "WA", district: "1", components: { cityName: "Seattle" } },
    sender: { firstName: "A", lastName: "Writer", email: "a@example.test" },
    subject: "Education", message: "Please support our public schools.", endpoint: "/write",
    recipients: ids.map((bioguideId) => ({ bioguideId, recipientName: "Sen. Member", greeting: "Dear Senator Member,", chamber: "senate" })),
  };
}

function services(answer: (host: string, path: string) => Response | Promise<Response>, config: RelayConfig = relay) {
  const calls: Array<{ host: string; path: string; body: string; signature: string | null }> = [];
  const jobs: QueuedDelivery[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    // Workers rejects other redirect modes before making a request.
    if (init?.redirect !== undefined && init.redirect !== "follow" && init.redirect !== "manual") throw new TypeError("Invalid redirect value");
    const { host, pathname: path } = new URL(String(url));
    const body = String(init?.body);
    const headers = new Headers(init?.headers);
    const signature = headers.get("x-dio-signature");
    calls.push({ host, path, body, signature });
    const key = host === "sender.test" ? sender.secret : relay.secret;
    const check = await verifyRelayRequest(key, init?.method ?? "", path, body, headers.get("x-dio-timestamp") ?? "", signature ?? "");
    if (!check.ok) return new Response(null, { status: 401 });
    return answer(host, path);
  };
  const deps = { db, relay: config, defaultCampaignTag: "test", fetchImpl, hold: { secret }, queue: { send: async (job: QueuedDelivery) => void jobs.push(job) } };
  const lookup = (...ids: string[]) => getFormsResilient(config, ids, { fetchImpl, cache: d1FormCache(db), log: () => {} });
  return { deps, lookup, calls, jobs };
}

async function outcome(id: string) {
  return db.prepare("SELECT delivery_status, delivery_error FROM message_submissions WHERE id = ?").bind(id).first();
}

it("signs each fill for its service and gives only our sender the row id", async () => {
  const { deps, calls } = services(ok);
  const letter = request(ours, theirs);
  letter.message += "1\u20282";
  const results = await sendMessages(letter, deps);
  expect(results.map((o) => o.status)).toEqual(["success", "success"]);
  expect(calls).toHaveLength(2);
  for (const { host, path, body } of calls) {
    expect(path).toBe("/fill-out-form");
    const data = JSON.parse(body);
    expect(data.fields.$MESSAGE.includes("1\n2")).toBe(true);
    if (data.bio_id === ours) {
      expect(host).toBe("sender.test");
      expect(data.submission_id).toBe(await db.prepare("SELECT id FROM message_submissions WHERE bioguide_id = ?").bind(ours).first("id"));
    } else {
      expect(host).toBe("relay.test");
      expect(data.bio_id).toBe(theirs);
      expect(data).not.toHaveProperty("submission_id");
    }
  }
});

it("keeps the live form when the sender is down", async () => {
  const { lookup, calls } = services((host) => host === "sender.test" ? busy() : Response.json({ [theirs]: entry }));
  const result = await lookup(ours, theirs);
  expect(result.failed).toEqual([ours]);
  expect(result.forms[1].elements[0].value).toBe("$TOPIC");
  expect(calls.map((c) => c.host).sort()).toEqual(["relay.test", "sender.test", "sender.test"]);
});

it("stops a pending CAPTCHA when an office switches to our sender", async () => {
  const id = await insertSubmission(db, { bioguide_id: ours, delivery_status: "captcha_needed", delivery_uid: "previous" });
  const { deps, calls } = services(ok);
  const result = await solveCaptcha(deps, id, "answer");
  expect(calls).toEqual([]);
  expect(result.error).toBe(captchaNote);
  expect(await outcome(id)).toEqual({ delivery_status: "error", delivery_error: "captcha_required" });
  const token = await newReceipt([{ submissionId: id, bioguideId: ours, recipientName: "Sen. Member", status: "captcha_needed" }], null, false);
  expect(await receiptPage(token)).toContain(captchaNote);
});

it.each(["sender.test", "relay.test"])("keeps the other service's results when %s is malformed", async (broken) => {
  const { lookup, calls } = services((host) => host === broken ? Response.json({ status: "error" }) : Response.json({ [ours]: entry, [theirs]: entry }));
  const result = await lookup(theirs, ours);
  expect(result.failed).toEqual([broken === "sender.test" ? ours : theirs]);
  expect(result.cached).toEqual([]);
  expect(result.forms.map((f) => f.bioguideId)).toEqual([theirs, ours]);
  expect(result.forms.find((f) => f.bioguideId === (broken === "sender.test" ? theirs : ours))?.elements[0].value).toBe("$TOPIC");
  expect(calls).toHaveLength(3);
  for (const { host, path, body } of calls) {
    expect(path).toBe("/retrieve-form-elements");
    expect(JSON.parse(body)).toEqual({ bio_ids: [host === "sender.test" ? ours : theirs] });
  }
});

it("looks up both groups in parallel and retries only the relay when it is down", async () => {
  const started = Promise.withResolvers<void>();
  const { lookup, calls } = services(async (host) => {
    if (host === "relay.test") {
      await started.promise;
      return busy();
    }
    started.resolve();
    return Response.json({ [ours]: entry });
  });
  const result = await lookup(theirs, ours, "S001150");
  expect(result.failed.sort()).toEqual(["S001150", theirs]);
  expect(result.forms[1].elements[0].value).toBe("$TOPIC");
  expect(calls.filter((c) => c.host === "relay.test").map((c) => JSON.parse(c.body).bio_ids)).toEqual([[theirs, "S001150"], [theirs, "S001150"]]);
});

it("waits for a topic only for offices whose lookup can recover", async () => {
  const { lookup } = services((host) => host === "sender.test" ? new Response(null, { status: 401 }) : busy());
  const result = await lookup(ours, theirs);
  expect(result.failed.sort()).toEqual([ours, theirs]);
  for (const id of [ours, theirs]) {
    await expect(async () => topicAfterMissing(result, id, "Education")).rejects.toMatchObject({ retryable: id === theirs });
  }
});

it.each([{ url: sender.url }, { secret: sender.secret }, undefined])("never falls back when sender settings are incomplete (case %#)", async (settings) => {
  const { deps, calls, jobs, lookup } = services(() => Response.json({ [theirs]: entry }), { ...relay, sender: settings });
  const result = await lookup(ours, theirs);
  expect(result.failed).toEqual([ours]);
  expect(result.retryable).toBe(false);
  expect(result.forms[1].elements[0].value).toBe("$TOPIC");
  expect(await sendMessages(request(ours), deps)).toMatchObject([{ status: "error", error: "Sender is not configured." }]);
  expect(jobs).toEqual([]);
  expect(calls.map((c) => [c.host, c.path, JSON.parse(c.body)])).toEqual([["relay.test", "/retrieve-form-elements", { bio_ids: [theirs] }]]);
});

it("uses our sender when the relay is not configured", async () => {
  const { lookup, calls } = services(() => Response.json({ [ours]: entry }), { ...relay, secret: undefined });
  const result = await lookup(ours, theirs);
  expect(result.failed).toEqual([theirs]);
  expect(result.forms[0].elements[0].value).toBe("$TOPIC");
  expect(calls.map((c) => c.host)).toEqual(["sender.test"]);
});

it("treats an omitted office as unsupported", async () => {
  const { lookup } = services(() => Response.json({}));
  const result = await lookup(ours);
  expect(result.forms[0].supported).toBe(false);
  expect(result.failed).toEqual([]);
});

it.each([true, false])("uses a kept form only for the service that supplied it (ours = %s)", async (own) => {
  const phantom = { ...relay, ownOffices: new Set<string>() };
  const original = own ? relay : phantom;
  const other = own ? phantom : relay;
  await services(() => Response.json({ [ours]: entry }), original).lookup(ours);
  const stored = JSON.parse((await db.prepare("SELECT form FROM office_forms WHERE bioguide_id = ?").bind(ours).first<string>("form"))!);
  if (own) expect(stored.source).toBe("sender");
  else expect(stored).not.toHaveProperty("source");
  expect((await services(busy, original).lookup(ours)).cached).toEqual([ours]);
  const result = await services(busy, other).lookup(ours);
  expect(result).toMatchObject({ failed: [ours], cached: [], forms: [{ elements: [] }] });
});

it.each(["captcha_required", "bot_wall", "Missing parameters ($TOPIC, $PHONE).", "over_limit ($MESSAGE)", "no_form_definition", unconfirmed])(
  "records %s as a final error without a fallback, queue job or hold", async (error) => {
    const { deps, calls, jobs } = services(() => failure(error));
    const [result] = await sendMessages(request(ours), deps);
    expect(result).toMatchObject({ status: "error", error });
    expect(calls.map((c) => c.host)).toEqual(["sender.test"]);
    expect(jobs).toEqual([]);
    expect(await outcome(result.submissionId)).toEqual({ delivery_status: "error", delivery_error: error });
    expect(await db.prepare("SELECT count(*) AS n FROM held_letters").first("n")).toBe(0);
  },
);

it.each([["sender.test", ours], ["relay.test", theirs]])("stays with %s on network and HTTP failures", async (host, id) => {
  for (const answer of [busy, () => { throw new TypeError("network"); }]) {
    const { deps, calls, jobs } = services(answer);
    const [result] = await sendMessages(request(id), deps);
    expect(result.status).toBe("queued");
    expect(jobs).toHaveLength(1);
    expect(await processQueuedDelivery(deps, jobs[0], 1)).toBe("retry");
    expect(await processQueuedDelivery(deps, jobs[0], 8)).toBe("done");
    const name = id === ours ? "Sender" : "Relay";
    const held = await db.prepare("SELECT state FROM held_letters WHERE submission_id = ?").bind(result.submissionId).first("state");
    expect(held).toBe(id === ours ? null : "waiting");
    expect(await outcome(result.submissionId)).toEqual({ delivery_status: "error", delivery_error: answer === busy ? `${name} returned 503` : `${name} unreachable: TypeError` });
    expect(calls.map((c) => c.host)).toEqual([host, host, host]);
  }
});

it("doesn't report a letter as failed when the sender's reply was lost and it can't be queued", async () => {
  const { deps } = services(() => { throw new TypeError("network"); });
  const queue = { send: async () => { throw new Error("queue down"); } };
  const [result] = await sendMessages(request(ours), { ...deps, queue });
  expect((await readReceipt(await newReceipt([result], null, false)))!.outcomes[0].status).toBe("submitted_unconfirmed");
  expect(await outcome(result.submissionId)).toEqual({ delivery_status: "error", delivery_error: "Sender unreachable: TypeError" });
});

it("keeps a queued sender letter and its hold with the sender after rollback", async () => {
  const office = "B001243";
  const answers = [busy, () => failure("Missing parameters ($TOPIC)."), () => failure(fillError), ok];
  const { deps, jobs, calls } = services((_, path) => path === "/retrieve-form-elements"
    ? Response.json({ [office]: entry }) : answers.shift()!(), { ...relay, ownOffices: new Set([office]) });
  const [result] = await sendMessages(request(office), deps);
  const rolledBack = { ...deps, relay: { ...relay, ownOffices: new Set<string>() } };
  expect(await processQueuedDelivery({ ...rolledBack, topicFor: pickTopicFromForm }, jobs[0], 1)).toBe("done");
  expect(await outcome(result.submissionId)).toEqual({ delivery_status: "error", delivery_error: fillError });
  const queue: QueuedResend[] = [];
  const held = { ...rolledBack, secret, queue: { send: async (job: QueuedResend) => void queue.push(job) } };
  await runHeldLetters(held);
  expect(await retryOfficeNow(held, office)).toBe("queued");
  await processResend(held, queue[0]);
  expect(await outcome(result.submissionId)).toEqual({ delivery_status: "success", delivery_error: null });
  expect(calls.map((c) => c.host)).toEqual(Array(5).fill("sender.test"));
  expect(JSON.parse(calls[4].body)).toMatchObject({ submission_id: result.submissionId, fields: { $TOPIC: "Education" } });
});

it.each(["queued", "held"])("moves a Phantom %s letter to the sender and stays there after a lost reply", async (kind) => {
  const answers = [kind === "queued" ? busy : () => failure(fillError), () => { throw new TypeError(); }, ok];
  const { deps, jobs, calls } = services(() => answers.shift()!(), { ...relay, ownOffices: new Set() });
  const [result] = await sendMessages(request(ours), deps);
  if (kind === "queued") {
    expect(await processQueuedDelivery({ ...deps, relay }, jobs[0], 1)).toBe("retry");
    expect(await processQueuedDelivery(deps, jobs[0], 2)).toBe("done");
  } else {
    const queue: QueuedResend[] = [];
    const held = { ...deps, secret, queue: { send: async (job: QueuedResend) => void queue.push(job) } };
    for (const config of [relay, deps.relay]) {
      expect(await retryOfficeNow({ ...held, relay: config }, ours)).toBe("queued");
      await processResend({ ...held, relay: config }, queue.shift()!);
    }
  }
  expect(calls.map((c) => c.host)).toEqual(["relay.test", "sender.test", "sender.test"]);
  expect(JSON.parse(calls[2].body).submission_id).toBe(result.submissionId);
});

it.each(['{"status":', 'null', '{}', '{"status":"error"}', '{"status":"error","message":"unknown"}', '{"status":"captcha_needed"}', '{"status":5}'])(
  "retries invalid sender answer %s with the same id", async (body) => {
    const answers = [new Response(body), ok()];
    const { deps, jobs, calls } = services(() => answers.shift()!);
    const [result] = await sendMessages(request(ours), deps);
    expect(result.status).toBe("queued");
    await processQueuedDelivery(deps, jobs[0], 1);
    expect(calls.map((c) => JSON.parse(c.body).submission_id)).toEqual([result.submissionId, result.submissionId]);
    expect(await outcome(result.submissionId)).toEqual({ delivery_status: "success", delivery_error: null });
  },
);

it("leaves a truncated Phantom answer final", async () => {
  const { deps, jobs } = services(() => new Response('{"status":'));
  expect(await sendMessages(request(theirs), deps)).toMatchObject([{ status: "error", error: unconfirmed }]);
  expect(jobs).toHaveLength(0);
});

it("uses one submission id through a topic correction and a queue retry, then stops on an unconfirmed submit", async () => {
  const answers = [() => failure("Missing parameters ($TOPIC)."), busy, () => failure(unconfirmed)];
  const { deps, jobs, calls } = services((_, path) => path === "/retrieve-form-elements" ? Response.json({ [ours]: entry }) : answers.shift()!());
  const [result] = await sendMessages(request(ours), { ...deps, topicFor: pickTopicFromForm });
  expect(result.status).toBe("queued");
  expect(jobs).toHaveLength(1);
  expect(await processQueuedDelivery(deps, jobs[0], 1)).toBe("done");
  expect(await processQueuedDelivery(deps, jobs[0], 2)).toBe("done");
  const id = await db.prepare("SELECT id FROM message_submissions").first("id");
  expect(await outcome(result.submissionId)).toEqual({ delivery_status: "error", delivery_error: unconfirmed });
  expect(calls.every((c) => c.host === "sender.test")).toBe(true);
  const fills = calls.filter((c) => c.path === "/fill-out-form").map((c) => JSON.parse(c.body));
  expect(fills.map((f) => f.submission_id)).toEqual([id, id, id]);
  expect(fills.map((f) => f.fields.$TOPIC)).toEqual([undefined, "Education", "Education"]);
  expect(await db.prepare("SELECT count(*) AS n FROM held_letters").first("n")).toBe(0);
});

it.each([unconfirmed, "captcha_required"])("ends a held resend on %s without releasing other letters or assuming a handoff", async (error) => {
  const office = "B001243"; // On Phantom's reCAPTCHA list.
  let reply = fillError;
  const { deps, calls } = services((_, path) => path === "/retrieve-form-elements" ? Response.json({ [office]: entry }) : failure(reply), { ...relay, ownOffices: new Set([office]) });
  for (let i = 0; i < 2; i++) expect((await sendMessages(request(office), deps))[0].status).toBe("held");
  const mail: OutgoingEmail[] = [];
  const queue: QueuedResend[] = [];
  const held = {
    ...deps, secret, topicFor: heldDeps()!.topicFor, send: async (m: OutgoingEmail) => void mail.push(m),
    office: async () => ({ name: "Sen. Member", phone: "202-555-0123", website: null, contactUrl: null }),
    queue: { send: async (job: QueuedResend) => void queue.push(job) },
  };
  held.relay = { ...relay, ownOffices: new Set() };
  await runHeldLetters(held);
  expect(await retryOfficeNow(held, office)).toBe("queued");
  reply = error;
  const job = queue[0];
  await processResend(held, job);
  await processResend(held, job);
  await runHeldLetters(held);
  expect(calls.map((c) => c.host)).toEqual(["sender.test", "sender.test", "sender.test", "sender.test"]);
  expect(calls[2].path).toBe("/retrieve-form-elements");
  expect(JSON.parse(calls[3].body)).toMatchObject({ submission_id: job.submissionId, fields: { $TOPIC: "Education" } });
  expect(await outcome(job.submissionId)).toEqual({ delivery_status: "error", delivery_error: error === unconfirmed ? error : "captcha_after_retry" });
  expect(queue).toHaveLength(1);
  expect((await db.prepare("SELECT submission_id, state FROM held_letters").all()).results).toEqual([{ submission_id: expect.not.stringMatching(job.submissionId), state: "waiting" }]);
  expect(mail).toHaveLength(1);
  expect(mail[0].text).toContain("202-555-0123");
  if (error === unconfirmed) {
    expect(mail[0].text).toContain("the office's form wasn't working");
    expect(mail[0].text).toContain("We saved your message and tried again.");
    expect(mail[0].text).toContain("We tried to send it, but the office's website didn't confirm it arrived");
    expect(mail[0].text).toContain("We've deleted the contact details we kept to send it.");
    expect(mail[0].subject + mail[0].text).not.toMatch(/delivered|couldn't deliver|form yourself/i);
  } else expect(mail[0].text).toContain("prove they're a person");
});

it("reports sender downtime without failing the site's health check", async () => {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(String(url));
    return String(url).startsWith("https://sender.test/") ? busy() : ok();
  });
  try {
    const r = await health();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: "ok", database: "ok", relay: "ok", sender: "down" });
    expect(urls.sort()).toEqual(["https://relay.test/health", "https://sender.test/health"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps existing holds and extends the previous notify CHECK", async () => {
  const migrate = async (name: string) => {
    const sql = readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), "utf8");
    await db.batch(statements(sql).map((s) => db.prepare(s)));
  };
  // Recreate the previous schema in this isolated database.
  const previous = readFileSync(new URL("../migrations/0014_held_letters_queued_an.sql", import.meta.url), "utf8");
  await db.batch([db.prepare("DROP TABLE held_letters"), db.prepare(statements(previous)[0].replace("held_letters_new", "held_letters"))]);
  const columns = "submission_id, bioguide_id, payload, state, claim, attempts, next_try_at, queued_at, started_at, last_tried_at, notify, outcome_at, created_at, expires_at";
  await db.prepare(`INSERT INTO held_letters (${columns}) VALUES ('old', ?, 'sealed', 'notifying', 'claim', 4, 'a', 'b', 'c', 'd', 'queued_an', 'e', 'f', 'g')`).bind(theirs).run();
  const change = () => db.prepare("UPDATE held_letters SET notify = 'submitted_unconfirmed' WHERE submission_id = 'old'").run();
  await expect(change()).rejects.toThrow(/CHECK/);
  await migrate("0016_held_letters_unconfirmed");
  expect(await db.prepare(`SELECT ${columns}, via FROM held_letters WHERE submission_id = 'old'`).first()).toEqual({
    submission_id: "old", bioguide_id: theirs, payload: "sealed", state: "notifying", claim: "claim", attempts: 4,
    next_try_at: "a", queued_at: "b", started_at: "c", last_tried_at: "d", notify: "queued_an", outcome_at: "e",
    created_at: "f", expires_at: "g", via: null,
  });
  await db.prepare(`INSERT INTO held_letters (submission_id, bioguide_id, payload, state, attempts, next_try_at, created_at, expires_at)
    SELECT 'previous-worker', ?, 'sealed', 'waiting', 0, 'a', 'b', 'c'`).bind(theirs).run();
  expect(await db.prepare("SELECT state, via FROM held_letters WHERE submission_id = 'previous-worker'").first()).toEqual({ state: "waiting", via: null });
  await expect(db.prepare("UPDATE held_letters SET via = 'other'").run()).rejects.toThrow(/CHECK/);
  expect((await change()).meta.changes).toBe(1);
  await db.prepare("UPDATE held_letters SET via = 'sender' WHERE submission_id = 'old'").run();
  await migrate("0019_batch_letters");
  expect(await db.prepare(`SELECT ${columns}, via FROM held_letters WHERE submission_id = 'old'`).first()).toEqual({
    submission_id: "old", bioguide_id: theirs, payload: "sealed", state: "notifying", claim: "claim", attempts: 4,
    next_try_at: "a", queued_at: "b", started_at: "c", last_tried_at: "d", notify: "submitted_unconfirmed", outcome_at: "e",
    created_at: "f", expires_at: "g", via: "sender",
  });
  expect(await db.prepare("SELECT state, via FROM held_letters WHERE submission_id = 'previous-worker'").first()).toEqual({ state: "waiting", via: null });
  await db.prepare("INSERT INTO held_letters (submission_id, bioguide_id, payload, next_try_at, created_at, expires_at) VALUES ('rolling', ?, 'sealed', 'a', 'b', 'c')").bind(theirs).run();
  expect(await db.prepare("SELECT state, resent FROM held_letters WHERE submission_id = 'rolling'").first()).toEqual({ state: "waiting", resent: 0 });
});

function render(page: React.ReactNode) {
  const router = createMemoryRouter([{ path: "/", element: page }]);
  return renderToStaticMarkup(<RouterProvider router={router} />).replaceAll("&#x27;", "'");
}

async function receiptPage(token: string) {
  const loaderData = await sentLoader({ request: new Request("https://site.test/sent?r=" + token) } as never);
  return render(<Sent {...({ loaderData } as ComponentProps<typeof Sent>)} />);
}

async function copyPage(ids: string[]) {
  const token = await signValue(secret, { kind: "copy", ids });
  const loaderData = await copyLoader({ request: new Request("https://site.test/copy?t=" + token) } as never);
  return render(<Copy {...({ loaderData } as ComponentProps<typeof Copy>)} />);
}

it.each([
  ["Sender unreachable: TypeError", true], ["Sender returned 500", true], ["Sender returned 502", true],
  ["Sender returned 503", false], ["Sender returned 401", false], ["Sender is not configured.", false],
])("shows the final outcome for %s without losing the admin error", async (error, uncertain) => {
  const { deps, jobs } = services(busy);
  const results = await sendMessages({ ...request(ours), userId: "u1" }, deps);
  const receipt = await newReceipt(results, null, true);
  const last = services(() => {
    if (error.includes("unreachable")) throw new TypeError();
    return new Response(null, { status: Number(error.slice(-3)) });
  }, error.includes("configured") ? { ...relay, sender: undefined } : relay);
  await processQueuedDelivery(last.deps, jobs[0], 8);
  expect(await outcome(results[0].submissionId)).toEqual({ delivery_status: "error", delivery_error: error });
  const history = (await messageHistory(db, "u1")).results[0].recipients;
  expect(history).toBe(uncertain ? "Sen. Member (the office didn't confirm it arrived)" : "Sen. Member (didn't go through)");
  expect(await receiptPage(receipt)).toContain(uncertain ? "Delivery is unconfirmed." : "Your message didn't go through.");
});

it("links the switchboard for an unconfirmed office without a phone", async () => {
  const { deps } = services(() => failure(unconfirmed), { ...relay, ownOffices: new Set([theirs]) });
  const results = await sendMessages(request(theirs), deps);
  for (const html of [await receiptPage(await newReceipt(results, null, false)), await copyPage([results[0].submissionId])]) {
    expect(html).toContain("call the Capitol switchboard at");
    expect(html).toMatch(/href="tel:[^"]*224-?3121">\(202\) 224-3121<\/a>/);
  }
});

it.each([unconfirmed, "bot_wall"])("points to each status when one office is held and another reports %s", async (error) => {
  const { deps } = services((host) => failure(host === "sender.test" ? error : fillError));
  const results = await sendMessages(request(theirs, ours), deps);
  const html = await receiptPage(await newReceipt(results, null, false));
  expect(html).toMatch(/we've saved your message\.[^<]* See each office's status below\.<\/p>/);
});

it.each([
  ["bot_wall", "The office's website blocks automated visits, so we couldn't send your message.", "blocks automated visits"],
  ["over_limit ($MESSAGE)", "Your message is too long for this office's form. Shorten it and send it again", "message is too long"],
  ["over_limit ($SUBJECT)", "Your subject is too long for this office's form. Shorten it and send it again", "subject is too long"],
  ["captcha_required", captchaNote, captchaNote],
])("explains %s in receipts, copies and history", async (error, reason, history) => {
  const { deps } = services(() => failure(error));
  const results = await sendMessages({ ...request(ours), userId: "u1" }, deps);
  const token = await newReceipt(results, null, true);
  expect((await readReceipt(token))?.outcomes[0].status).not.toBe("error");
  const first = await insertSubmission(db, { recipient_name: "Sen. First" });
  const copy = await copyPage([first, results[0].submissionId]);
  expect(copy).not.toContain("gets the same letter");
  expect(copy).toMatch(/Not sent<\/span><p class="[^"]*\bw-full\b/);
  for (const html of [await receiptPage(token), copy]) {
    expect(html).toContain("Not sent");
    expect(html).toContain(reason);
    expect(html).toContain('href="https://office.test/contact"');
    expect(html).toContain('href="tel:202-555-0100"');
    expect(html).not.toMatch(/temporarily broken|didn't accept it|See each office/);
  }
  expect((await messageHistory(db, "u1")).results[0].recipients).toContain(history);
});

it("lists only the other delivered or pending offices in a mixed copy", async () => {
  const ids: string[] = [];
  for (const [name, status, error] of [
    ["First", "success", null], ["Second", "error", "captcha_required"], ["Third", "error", unconfirmed],
    ["Fourth", "queued", null], ["Fifth", "success", null], ["Sixth", "error", "no_form_definition"], ["Seventh", "error", "Sender returned 503"],
  ] as const) ids.push(await insertSubmission(db, { recipient_name: name, delivery_status: status, delivery_error: error }));
  expect(await copyPage(ids)).toContain("Fourth and Fifth get the same letter");
});

it("doesn't list a cancelled office as getting the same letter", async () => {
  const first = await insertSubmission(db);
  const second = await insertSubmission(db, { recipient_name: theirs, delivery_status: "error", delivery_error: "cancelled_by_sender: Relay returned 503" });
  const copy = await copyPage([first, second]);
  expect(copy.includes("you cancelled it")).toBe(true);
  expect(copy.includes("gets the same letter")).toBe(false);
});

it("does not say an office got the same letter after a delivery outage", async () => {
  const first = await insertSubmission(db, { recipient_name: "First" });
  const second = await insertSubmission(db, { recipient_name: "Second", delivery_status: "error", delivery_error: "Relay returned 503" });
  const copy = await copyPage([first, second]);
  expect(copy).not.toContain("gets the same letter");
  expect(copy).toContain("The delivery service was down");
});

it.each([false, true])("shows an unconfirmed submit on the receipt and copy (queued = %s)", async (queued) => {
  let waiting = queued;
  const { deps, jobs } = services(() => waiting ? busy() : failure(unconfirmed));
  const results = await sendMessages(request(ours), deps);
  const token = await newReceipt(results, null, false);
  if (queued) {
    expect(await receiptPage(token)).toContain("we'll keep trying");
    waiting = false;
    await processQueuedDelivery(deps, jobs[0], 1);
  } else {
    expect((await readReceipt(token))?.outcomes[0].status).toBe(unconfirmed);
  }
  const copyHtml = await copyPage([results[0].submissionId]);
  expect(copyHtml).toMatch(/Delivery unconfirmed<\/span><p class="[^"]*\bw-full\b/);
  for (const html of [await receiptPage(token), copyHtml]) {
    expect(html).toContain("We tried to send it, but the office's website didn't confirm it arrived.");
    expect(html).toContain("We won't try again, so you don't write twice. To check, call the office at");
    expect(html).toContain('href="tel:202-555-0100"');
    expect(html).not.toContain("See each office's status below.");
    expect(html).not.toMatch(/didn't accept|didn't go through|Delivered|we'll keep trying|own contact form|won't send your message/i);
  }
});

async function signedInCopy(ids: string[], answer: (host: string) => Response) {
  const { address, sender, subject, message } = request(...ids);
  const session = (await consumeSignInToken(db, await createSignInToken(db, sender.email, null)))!;
  const cookie = (await sessionCookie.serialize(session.sessionToken)).split(";")[0];
  const form = new FormData();
  for (const [key, value] of Object.entries({ a: await signValue(secret, address), ...sender, subject, message, copy: "on" })) form.set(key, value);
  for (const id of ids) form.append("to", id);
  const req = new Request("https://site.test/write", { method: "POST", body: form, headers: { cookie } });
  OWN_SENDER_OFFICES.push(ours);
  outbox.messages = [];
  vi.stubGlobal("fetch", services((host, path) => path === "/retrieve-form-elements"
    ? Response.json({ [ours]: entry, [theirs]: entry, X000001: entry }) : answer(host)).deps.fetchImpl);
  try {
    const response = await write({ request: req } as never).catch((e) => e);
    expect(response.status).toBe(302);
    return outbox.messages;
  } finally {
    vi.unstubAllGlobals();
    outbox.messages = null;
    OWN_SENDER_OFFICES.pop();
  }
}

it.each([unconfirmed, "bot_wall", "over_limit ($SUBJECT)", "captcha_required"])("keeps only the right offices in a signed-in copy after %s", async (error) => {
  const [mail] = await signedInCopy(["X000001", ours, theirs], (host) => host === "sender.test" ? failure(error) : ok());
  expect(mail.text).toContain("Dear Representative First,");
  expect(mail.text).toContain("Senator Other gets the same letter");
  if (error === unconfirmed) {
    expect(mail.text).toContain("Sen. A Member — We tried to send it");
    expect(mail.html).not.toContain("tel:");
  } else {
    expect(mail.text).toContain("Sen. A Member — Not sent.");
    expect(mail.text).toContain("https://office.test/contact");
    expect(mail.text).toContain("202-555-0100");
    expect(mail.html).not.toMatch(/href=|tel:/);
  }
});

it("gives a signed-in sender their text when no office got it", async () => {
  const [mail] = await signedInCopy([ours], () => failure("captcha_required"));
  expect(mail.text).toContain("Please support our public schools.");
  expect(mail.text).toContain(`Sen. A Member — Not sent. ${captchaNote}`);
  expect(mail.text).not.toMatch(/gets the same letter|delivered|on its way|we sent/i);
});

it("sends no copy for a plain Phantom error", async () => {
  expect(await signedInCopy([theirs], () => failure("error"))).toHaveLength(0);
});

it("tells the sender when Congress's system refused their letter", async () => {
  const { deps } = services(() => Response.json({ status: "error" }));
  const results = await sendMessages({ ...request(theirs), userId: "u1" }, deps);
  const receipt = await receiptPage(await newReceipt(results, null, true));
  for (const html of [receipt, await copyPage([results[0].submissionId])]) {
    expect(html).toContain("Not sent");
    expect(html).toContain("message system refused it");
    expect(html).not.toMatch(/temporarily broken|didn't accept it|on its way/i);
  }
  expect((await messageHistory(db, "u1")).results[0].recipients).toContain("message system refused it");
});

it.each([
  [unconfirmed, unconfirmed, "didn't confirm it arrived"],
  ["captcha_required", "captcha_required", captchaNote],
  ["bot_wall", "bot_wall", "The office's website blocks automated visits"],
  ["over_limit ($MESSAGE)", "over_limit", "Your message is too long"],
  ["over_limit ($SUBJECT)", "subject_over_limit", "Your subject is too long"],
])("keeps a guest's copy when the only result is %s", async (error, status, note) => {
  const { deps, calls } = services((_, path) => path === "/retrieve-form-elements" ? Response.json({ [ours]: entry }) : failure(error));
  const { address, sender, subject, message } = request(ours);
  const form = new FormData();
  for (const [key, value] of Object.entries({ a: await signValue(secret, address), to: ours, ...sender, subject, message, copy: "on" })) form.set(key, value);
  const req = new Request("https://site.test/write", { method: "POST", body: form });
  OWN_SENDER_OFFICES.push(ours);
  outbox.messages = [];
  vi.stubGlobal("fetch", deps.fetchImpl);
  try {
    const response = await write({ request: req } as never).catch((e) => e);
    expect(response.status).toBe(302);
    expect(calls.map((c) => [c.host, c.path])).toEqual([["sender.test", "/retrieve-form-elements"], ["sender.test", "/fill-out-form"]]);
    expect(outbox.messages).toHaveLength(1);
    const { text, html, subject: title } = outbox.messages[0];
    expect(text).toContain(note);
    if (error !== unconfirmed) expect(text).toContain("Sen. A Member — Not sent.");
    expect(text).toContain("202-555-0100");
    expect(text).not.toMatch(/gets the same letter|delivered|on its way/i);
    expect(text.match(/https:\/\//g)).toHaveLength(1);
    for (const typed of [message, subject, sender.lastName]) expect(text + html + title).not.toContain(typed);
    const url = new URL(text.match(/https:\/\/[^/]+\/copy\?t=\S+/)![0]);
    const { copy } = await copyLoader({ request: new Request(url) } as never);
    expect(copy?.offices).toMatchObject([{ status }]);
    expect(copy?.body).toContain(message);
  } finally {
    vi.unstubAllGlobals();
    outbox.messages = null;
    OWN_SENDER_OFFICES.pop();
  }
});

it.each([200, 502, 503])("stops when the connection drops while reading a %i from Phantom", async status => {
  const { deps, jobs } = services(() => new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError()); },
  }), { status }));
  const [result] = await sendMessages(request(theirs), deps);
  expect(await outcome(result.submissionId)).toEqual({ delivery_status: "error", delivery_error: unconfirmed });
  expect(jobs).toHaveLength(0);
});

it.each([
  "TIMEOUT", "ECONNRESET", "UND_ERR_SOCKET", "UND_ERR_BODY_TIMEOUT", "UNKNOWN", "504", "524", "TimeoutError", "AbortError", "body timeout",
])("stops a Phantom fill on %s but can still retry a lookup or our sender", async code => {
  const lostReply = () => {
    if (code === "504" || code === "524") return new Response("", { status: Number(code) });
    if (code === "body timeout") return new Response(new ReadableStream({
      start(controller) { controller.error(new DOMException("", "TimeoutError")); },
    }));
    if (code === "TimeoutError" || code === "AbortError") throw new DOMException("", code);
    return Response.json({ error: "upstream_unreachable", code }, { status: 502 });
  };
  const { deps, jobs, lookup } = services(lostReply);
  const forms = await lookup(theirs);
  expect(forms.failed).toEqual([theirs]);
  expect(forms.retryable).toBe(true);
  const [result] = await sendMessages(request(theirs), deps);
  expect(await outcome(result.submissionId)).toEqual({ delivery_status: "error", delivery_error: unconfirmed });
  expect(jobs).toHaveLength(0);
  expect(await receiptPage(await newReceipt([result], null, false))).toContain("Delivery is unconfirmed.");
  const first = services(busy);
  const [queued] = await sendMessages(request(theirs), first.deps);
  expect(await processQueuedDelivery(deps, first.jobs[0], 1)).toBe("done");
  expect((await outcome(queued.submissionId))?.delivery_error).toBe(unconfirmed);
  const [own] = await sendMessages(request(ours), deps);
  expect(own.status).toBe("queued");
  expect(await processQueuedDelivery(deps, jobs[0], 1)).toBe("retry");
  await processQueuedDelivery(deps, jobs[0], 8);
  expect(await db.prepare("SELECT count(*) FROM held_letters").first("count(*)")).toBe(0);
});

it("explains an outage on the original receipt, guest copy and account, even with a CAPTCHA pending", async () => {
  const { deps, jobs } = services(busy);
  const results = await sendMessages({ ...request(theirs), userId: "u1" }, deps);
  const id = results[0].submissionId;
  const receipt = await newReceipt(results, null, true);
  await processQueuedDelivery(deps, jobs[0], 8);
  const captcha = await sendMessages(request("X000001"), services(() => Response.json({ status: "captcha_needed" })).deps);
  const mixed = await newReceipt([...results, ...captcha], null, true);
  for (const html of [await receiptPage(receipt), await receiptPage(mixed)]) {
    expect(html).toContain("cancel-held");
    expect(html).toContain("14 days");
    expect(html).toContain("email");
  }
  for (const view of [await receiptPage(receipt), await receiptPage(mixed), await copyPage([id]), (await messageHistory(db, "u1")).results[0].recipients]) {
    expect(view.toLowerCase().includes("delivery service was down")).toBe(true);
    expect(/form fix|broken|didn't accept|form is fixed/i.test(view)).toBe(false);
  }
});

it("explains a delayed delivery in the signed-in copy without promising it reached the office", async () => {
  const jobs: QueuedDelivery[] = [];
  const original = env.DELIVERY_QUEUE;
  env.DELIVERY_QUEUE = { send: async (job: QueuedDelivery) => void jobs.push(job) } as never;
  try {
    const [mail] = await signedInCopy([ours, theirs], host => host === "relay.test" ? busy() : ok());
    expect(jobs).toHaveLength(1);
    expect(mail.text.toLowerCase().includes("delivery service was down")).toBe(true);
    expect(mail.text.includes("gets the same letter")).toBe(false);
  } finally {
    env.DELIVERY_QUEUE = original;
  }
});

it("discloses the encrypted outage hold and drops the copy when the email retry period ends", async () => {
  const { deps, jobs } = services(busy);
  const input = request(theirs);
  const [result] = await sendMessages(input, deps);
  await processQueuedDelivery(deps, jobs[0], 8);
  const payload = () => db.prepare("SELECT payload FROM held_letters WHERE submission_id = ?").bind(result.submissionId).first<string>("payload");
  const sealed = await payload();
  expect(sealed?.startsWith("v1.")).toBe(true);
  expect(sealed?.includes(input.message)).toBe(false);
  expect(sealed?.includes(input.sender.email)).toBe(false);
  let now = Date.now() + 14 * 86400_000;
  const held = { db, relay, secret, now: () => now, send: async () => { throw new Error(); } };
  await runHeldLetters(held);
  expect(await payload() !== null).toBe(true);
  now += 3 * 86400_000;
  await runHeldLetters(held);
  expect(await payload()).toBeNull();
  const policy = render(<Privacy />).replace(/\s+/g, " ");
  expect(policy).toMatch(/delivery service is down.*14 days.*encrypt.*about three more days/i);
  expect(policy).toMatch(/cancel.*page.*right after sending.*few hours/i);
});
