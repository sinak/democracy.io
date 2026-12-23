import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { LegislatorIndex, OWN_SENDER_OFFICES, verifyRelayRequest } from "@dio/core";
import { freshDb, insertSubmission, statements } from "./helpers/d1";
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
import Copy, { loader as copyLoader } from "../app/routes/copy";
import { loader as health } from "../app/routes/health";

vi.mock("cloudflare:workers", () => ({ env: { SESSION_SECRET: "s".repeat(40), RELAY_URL: "https://relay.test", SENDER_URL: "https://sender.test", SENDER_SECRET: "y".repeat(40) } }));

const ours = "M001153";
const theirs = "S001195";
const sender = { url: "https://sender.test", secret: "y".repeat(40) };
const relay = { url: "https://relay.test", secret: "r".repeat(40), sender, ownOffices: new Set([ours]) };
const secret = "s".repeat(40);
const fillError = "An error has occurred while filling out the remote form";
const unconfirmed = "submitted_unconfirmed";
const failure = (message: string) => Response.json({ status: "error", message });
const busy = () => Response.json({ error: "busy" }, { status: 503 });
const ok = () => Response.json({ status: "success" });
const entry = { required_actions: [{ value: "$TOPIC", options_hash: ["Education", "Health"] }] };

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => {
  ({ db, dispose } = await freshDb());
  env.DB = db;
  setLegislatorDataForTest(LegislatorIndex.fromRaw([{
    id: { bioguide: ours }, name: { first: "A", last: "Member" },
    terms: [{ type: "sen", state: "WA", start: "2020-01-01", end: "2099-01-01", phone: "202-555-0100" }],
  }]));
});
afterAll(() => dispose());
beforeEach(async () => {
  await db.batch(["held_letters", "message_submissions", "office_forms"].map((table) => db.prepare(`DELETE FROM ${table}`)));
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
  const results = await sendMessages(request(ours, theirs), deps);
  expect(results.map((o) => o.status)).toEqual(["success", "success"]);
  expect(calls).toHaveLength(2);
  for (const { host, path, body } of calls) {
    expect(path).toBe("/fill-out-form");
    const data = JSON.parse(body);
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
  expect(result.error).toContain("can't solve");
  expect(await outcome(id)).toEqual({ delivery_status: "error", delivery_error: "captcha_required" });
  const token = await newReceipt([{ submissionId: id, bioguideId: ours, recipientName: "Sen. Member", status: "captcha_needed" }], null, false);
  expect(await receiptPage(token)).toContain("can't solve");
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
    expect(await outcome(result.submissionId)).toEqual({ delivery_status: "error", delivery_error: answer === busy ? `${name} returned 503` : `${name} unreachable: TypeError` });
    expect(calls.map((c) => c.host)).toEqual([host, host, host]);
  }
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
    expect(mail[0].text).toContain("We sent it, but the office's website didn't confirm it arrived");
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
  await migrate("0014_held_letters_queued_an");
  await db.prepare("INSERT INTO held_letters (submission_id, bioguide_id, payload, state, notify, next_try_at, created_at, expires_at) VALUES ('old', ?, 'sealed', 'notifying', 'queued_an', 'a', 'b', 'c')").bind(theirs).run();
  const change = () => db.prepare("UPDATE held_letters SET notify = 'submitted_unconfirmed' WHERE submission_id = 'old'").run();
  await expect(change()).rejects.toThrow(/CHECK/);
  await migrate("0016_held_letters_unconfirmed");
  expect(await db.prepare("SELECT payload, state, notify FROM held_letters WHERE submission_id = 'old'").first()).toEqual({ payload: "sealed", state: "notifying", notify: "queued_an" });
  expect((await change()).meta.changes).toBe(1);
});

function render(page: React.ReactNode) {
  const router = createMemoryRouter([{ path: "/", element: page }]);
  return renderToStaticMarkup(<RouterProvider router={router} />).replaceAll("&#x27;", "'");
}

async function receiptPage(token: string) {
  const loaderData = await sentLoader({ request: new Request("https://site.test/sent?r=" + token) } as never);
  return render(<Sent {...({ loaderData } as ComponentProps<typeof Sent>)} />);
}

it.each([false, true])("shows an unconfirmed submit on the receipt and copy (queued = %s)", async (queued) => {
  let waiting = queued;
  const { deps, jobs } = services(() => waiting ? busy() : failure(unconfirmed));
  const results = await sendMessages(request(ours), deps);
  const token = await newReceipt(results, null, false);
  const copy = await signValue(secret, { kind: "copy", ids: [results[0].submissionId] });
  if (queued) {
    expect(await receiptPage(token)).toContain("we'll keep trying");
    waiting = false;
    await processQueuedDelivery(deps, jobs[0], 1);
  } else {
    expect((await readReceipt(token))?.outcomes[0].status).toBe(unconfirmed);
  }
  const loaderData = await copyLoader({ request: new Request("https://site.test/copy?t=" + copy) } as never);
  const copyHtml = render(<Copy {...({ loaderData } as ComponentProps<typeof Copy>)} />);
  for (const html of [await receiptPage(token), copyHtml]) {
    expect(html).toContain("We sent it, but the office's website didn't confirm it arrived.");
    expect(html).toContain("202-555-0100");
    expect(html).not.toMatch(/didn't accept|didn't go through|Delivered|we'll keep trying|own contact form|won't send your message/i);
  }
});

it("routes a write through the default list and keeps the requested copy when confirmation is missing", async () => {
  const { deps, calls } = services((_, path) => path === "/retrieve-form-elements" ? Response.json({ [ours]: entry }) : failure(unconfirmed));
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
    const text = outbox.messages[0].text;
    expect(text).toContain("didn't confirm it arrived");
    expect(text).toContain("202-555-0100");
    expect(text).not.toContain(message);
    const url = new URL(text.match(/https:\/\/\S+/)![0]);
    const { copy } = await copyLoader({ request: new Request(url) } as never);
    expect(copy?.offices).toMatchObject([{ status: "submitted_unconfirmed" }]);
  } finally {
    vi.unstubAllGlobals();
    outbox.messages = null;
    OWN_SENDER_OFFICES.pop();
  }
});
