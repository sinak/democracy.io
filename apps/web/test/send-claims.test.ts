import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { LegislatorIndex } from "@dio/core";
import { messageHistory } from "../app/lib/account.server";
import { env } from "../app/lib/config.server";
import { sha256Hex } from "../app/lib/crypto.server";
import { deliver } from "../app/lib/deliver.server";
import { cancelHeld } from "../app/lib/held-letters.server";
import { setLegislatorDataForTest } from "../app/lib/legislators.server";
import { newReceipt, readReceipt } from "../app/lib/receipts.server";
import { runScheduledJobs } from "../app/lib/scheduled.server";
import { refreshRecentCounts } from "../app/lib/send-counts.server";
import { processQueuedDelivery, sendMessages, solveCaptcha, type QueuedDelivery, type SendDeps, type SendRequest } from "../app/lib/send.server";
import { action as sentAction, loader as sentLoader } from "../app/routes/sent";
import { freshDb } from "./helpers/d1";

vi.mock("cloudflare:workers", () => ({
  env: { SESSION_SECRET: "s".repeat(40), RELAY_URL: "https://relay.test", RELAY_SECRET: "r".repeat(40) },
  waitUntil: (promise: Promise<unknown>) => void kept.push(promise),
}));
const kept = vi.hoisted((): Promise<unknown>[] => []);

const index = LegislatorIndex.fromRaw([{
  id: { bioguide: "Z000003" }, name: { first: "A", last: "Three" },
  terms: [{ type: "sen", state: "IL", start: "2020-01-01", end: "2099-01-01" }],
}]);

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => {
  ({ db, dispose } = await freshDb());
  env.DB = db;
  setLegislatorDataForTest(index);
});
afterAll(() => dispose());

const secret = "s".repeat(40);
const offices = [
  { bioguideId: "Z000001", chamber: "senate", recipientName: "Sen. One", greeting: "Dear Senator One," },
  { bioguideId: "Z000002", chamber: "house", recipientName: "Rep. Two", greeting: "Dear Representative Two," },
] as const;

function letter(message: string): SendRequest {
  return {
    address: {
      address: "1 Main St, City IL 60601", district: "4", state: "IL",
      components: { primaryNumber: "1", streetName: "Main", streetSuffix: "St", cityName: "City", stateAbbreviation: "IL", zipcode: "60601" },
    },
    sender: { firstName: "Jo", lastName: "Smith", email: "jo@example.test" },
    subject: "Fund schools", message, recipients: [offices[0]], endpoint: "/write",
  };
}

const failure = (message = "rejected") => Response.json({ status: "error", message });
const broken = () => failure("An error has occurred while filling out the remote form");
const captcha = () => Response.json({ status: "captcha_needed", url: "https://captcha.test/image", uid: "challenge" });
const busy = () => new Response(null, { status: 503 });
const success = () => Response.json({ status: "success" });
function service(reply: (office: string) => Response | Promise<Response> = success) {
  const calls: string[] = [];
  const deps: SendDeps = {
    db, defaultCampaignTag: "test", guard: { secret },
    relay: { url: "https://relay.test", secret, ownOffices: new Set() },
    fetchImpl: async (url, init) => {
      const { bio_id } = JSON.parse(String(init?.body));
      calls.push(new URL(String(url)).pathname + "/" + bio_id);
      return reply(bio_id);
    },
  };
  return { deps, calls };
}

it("returns the original delivery after a lost reply", async () => {
  const req = letter("Please support the education bill.");
  const { deps, calls } = service();
  const first = await sendMessages(req, deps);
  expect(first[0].status).toBe("success");
  const second = await sendMessages(req, deps);
  expect(calls).toEqual(["/fill-out-form/Z000001"]);
  expect(second).toMatchObject(first);
});

// Hold the relay's reply until the second request sees the in-flight claim.
// Let the first request finish (including any release) before the next poll.
async function overlapping(req: SendRequest, reply: () => Response, now = Date.now) {
  const contacted = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  const { calls, deps } = service(async () => {
    if (calls.length === req.recipients.length) contacted.resolve();
    await waiting.promise;
    return reply();
  });
  const first = sendMessages(req, { ...deps, guard: { secret, now } });
  await contacted.promise;
  const second = sendMessages(req, {
    ...deps, guard: { secret, now, sleep: async () => { waiting.resolve(); await first; } },
  });
  return { first: await first, second: await second, calls };
}

it("shares in-flight sends to both offices, even after the reply was delayed", async () => {
  const req = { ...letter("Please fund the school lunch program."), recipients: [...offices] };
  const { first, second, calls } = await overlapping(req, success);
  expect(calls.sort()).toEqual(["/fill-out-form/Z000001", "/fill-out-form/Z000002"]);
  expect(first.map(o => o.status)).toEqual(["success", "success"]);
  expect(second).toMatchObject(first);
  const rows = await db.prepare("SELECT bioguide_id FROM message_submissions WHERE instr(message_body, ?) ORDER BY bioguide_id").bind(req.message).all();
  expect(rows.results).toEqual([{ bioguide_id: "Z000001" }, { bioguide_id: "Z000002" }]);
});

it("shares a failure with its waiter, then allows exactly one of two fresh retries", async () => {
  const req = letter("Please fund after-school activities.");
  const failed = await overlapping(req, failure);
  expect(failed.first[0]).toMatchObject({ status: "error", error: "rejected" });
  expect(failed.second).toMatchObject(failed.first);
  expect(failed.calls).toHaveLength(1);
  expect(await claimFor(failed.first[0].submissionId)).toBeNull();

  const retry = await overlapping(req, success);
  expect(retry.calls).toHaveLength(1);
  expect(retry.first[0].status).toBe("success");
  expect(retry.first[0].submissionId).not.toBe(failed.first[0].submissionId);
  expect(retry.second).toMatchObject(retry.first);
  expect(await claimFor(retry.first[0].submissionId)).not.toBeNull();
});

it("matches the signed letter, office, sender and street independently of optional details", async () => {
  const req = letter("Please support school arts programs.");
  const { deps, calls } = service();
  const first = await sendMessages(req, deps);
  const address = (changes: Partial<SendRequest["address"]["components"]>) =>
    ({ ...req.address, components: { ...req.address.components, ...changes } });
  for (const change of [
    { address: address({ secondaryText: "Apt 4", secondaryNumber: "4", secondaryDesignator: "Apt", plus4Code: "1111" }) },
    { recipients: [{ ...offices[0], topic: "Arts" }] },
    { sender: { ...req.sender, namePrefix: "Dr." } },
    { sender: { ...req.sender, email: " Jo@EXAMPLE.test ", firstName: " Jo ", lastName: " Smith ", phone: "312-555-0101" } },
    { endpoint: "/confirm", message: "Dear Senator,\n\n" + req.message },
  ]) expect(await sendMessages({ ...req, ...change }, deps)).toMatchObject(first);
  expect(calls).toHaveLength(1);

  const ids = new Set([first[0].submissionId]);
  for (const change of [
    { message: "Please support school sports programs." },
    { subject: "School arts" },
    { sender: { ...req.sender, email: "other@example.test" } },
    { sender: { ...req.sender, firstName: "Sam" } },
    { sender: { ...req.sender, lastName: "Jones" } },
    { address: address({ primaryNumber: "2" }) },
    { address: address({ streetName: "Park" }) },
    { address: address({ zipcode: "60602" }) },
    { recipients: [{ ...offices[0], bioguideId: "Z000002" }] },
  ]) {
    const [result] = await sendMessages({ ...req, ...change }, deps);
    expect(result.status).toBe("success");
    expect(ids.has(result.submissionId)).toBe(false);
    ids.add(result.submissionId);
  }
  expect(calls).toHaveLength(10);
});

it("reuses a claim when only hidden characters in the sender details differ", async () => {
  const req = letter(crypto.randomUUID());
  const { deps, calls } = service();
  const [first] = await sendMessages(req, deps);
  expect(first.status).toBe("success");
  for (const field of ["firstName", "lastName", "email"] as const) {
    const sender = { ...req.sender, [field]: "\u0000" + req.sender[field] };
    const [retry] = await sendMessages({ ...req, sender }, deps);
    expect.soft(retry.submissionId === first.submissionId, field).toBe(true);
  }
  expect(calls).toHaveLength(1);
});

it("keeps existing claims and reuses them when cleaning gives the same letter", async () => {
  const req = { ...letter("1".repeat(10) + "\n2"), subject: "123 456" };
  const { deps, calls } = service();
  const [first] = await sendMessages(req, deps);
  expect(first.status).toBe("success");
  const claim = await claimFor(first.submissionId);
  // Pin the old fingerprint without putting a claim key in the test.
  expect(await sha256Hex(claim!.key)).toBe("c2e7ff9be4b2fadeddae009e290a0544a805e3ca24bfa073d059fd555dcbf34d");
  const [retry] = await sendMessages({ ...req, subject: "123\u2028456", message: req.message.replace("\n", "\u0085\ufeff") }, deps);
  expect(retry.submissionId).toBe(first.submissionId);
  expect(calls).toHaveLength(1);
});

it("matches the subject the House receives after lengthening it", async () => {
  const req = { ...letter("Please review the new legislation."), recipients: [offices[1]], subject: "HR 1" };
  const { deps, calls } = service();
  const first = await sendMessages(req, deps);
  expect(await sendMessages({ ...req, subject: "Regarding HR 1" }, deps)).toMatchObject(first);
  expect(calls).toHaveLength(1);
});

it("resends only to the office that failed", async () => {
  const req = { ...letter("Please add more school buses."), recipients: [...offices] };
  const { deps } = service(id => id === "Z000001" ? failure() : success());
  const [failed, delivered] = await sendMessages(req, deps);
  expect([failed.status, delivered.status]).toEqual(["error", "success"]);
  const retry = service();
  const [again, reused] = await sendMessages(req, retry.deps);
  expect(retry.calls).toEqual(["/fill-out-form/Z000001"]);
  expect(again.status).toBe("success");
  expect(again.submissionId).not.toBe(failed.submissionId);
  expect(reused).toMatchObject(delivered);
});

function claimFor(id: string) {
  return db.prepare("SELECT * FROM send_claims WHERE submission_id = ?").bind(id)
    .first<{ key: string; submission_id: string; expires_at: string }>();
}

it("replaces an expired claim atomically at the hour, without extending it on a resend", async () => {
  const req = letter("Please improve access to textbooks.");
  const { deps, calls } = service();
  let time = Date.parse("2026-12-23T12:00:00Z");
  const now = () => time;
  deps.guard = { secret, now };
  const first = await sendMessages(req, deps);
  time += 3_599_999;
  expect(await sendMessages(req, deps)).toMatchObject(first);
  expect(calls).toHaveLength(1);
  time++;
  const retry = await overlapping(req, success, now);
  expect(retry.calls).toHaveLength(1);
  expect(retry.first[0].submissionId).not.toBe(first[0].submissionId);
  expect(retry.second).toMatchObject(retry.first);
  expect(await claimFor(first[0].submissionId)).toBeNull();
  expect((await claimFor(retry.first[0].submissionId))?.expires_at).toBe("2026-12-23T14:00:00.000Z");
});

it("stores only a secret-dependent fingerprint, random id and expiry", async () => {
  const req = letter("Please fund school nurses.");
  const { deps, calls } = service();
  const [original] = await sendMessages(req, deps);
  const [rotated] = await sendMessages(req, { ...deps, guard: { secret: "x".repeat(40) } });
  expect(calls).toHaveLength(2);
  const row = await claimFor(original.submissionId);
  expect(row).toEqual({ key: expect.stringMatching(/^[0-9a-f]{64}$/), submission_id: original.submissionId, expires_at: expect.any(String) });
  const other = await claimFor(rotated.submissionId);
  expect(other?.key).toMatch(/^[0-9a-f]{64}$/);
  expect(other?.key).not.toBe(row?.key);
});

it("says a guest's letter is in nobody's account, and never changes whose letter it is", async () => {
  const { deps, calls } = service();
  const req = letter("Please increase school library budgets.");
  const [guest] = await sendMessages(req, deps);
  expect(await sendMessages({ ...req, userId: "one" }, deps)).toEqual([{ ...guest, reused: "unowned" }]);
  expect((await messageHistory(db, "one")).results).toEqual([]);
  const owned = { ...letter("Please increase school art budgets."), userId: "one" };
  const first = await sendMessages(owned, deps);
  expect(await sendMessages(owned, deps)).toEqual(first);
  for (const userId of ["two", null]) expect(await sendMessages({ ...owned, userId }, deps)).toEqual([{ ...first[0], reused: "owned" }]);
  expect(calls).toHaveLength(2);
  expect((await messageHistory(db, "one")).results).toHaveLength(1);
  expect((await messageHistory(db, "two")).results).toEqual([]);
});

it("still retries a failed letter when its claim can't be taken over", async () => {
  const req = letter("Please extend the school day.");
  const { deps } = service(broken);
  deps.hold = { secret };
  const [held] = await sendMessages(req, deps);
  await cancelHeld(db, held.submissionId);
  await db.prepare("CREATE TRIGGER reject_takeover BEFORE UPDATE ON send_claims BEGIN SELECT RAISE(ABORT, 'write failed'); END").run();
  try {
    const retry = service();
    expect((await sendMessages(req, retry.deps))[0].status).toBe("success");
    expect(retry.calls).toHaveLength(1);
  } finally {
    await db.prepare("DROP TRIGGER reject_takeover").run();
  }
});

async function receiptFor(outcomes: Awaited<ReturnType<typeof sendMessages>>) {
  const r = await newReceipt(outcomes, null, false);
  return (await sentLoader({ request: new Request("https://democracy.io/sent?r=" + encodeURIComponent(r)) } as never)).result.outcomes;
}

it("never tells a repeat its letter is queued when the queue then refuses it", async () => {
  const req = letter("Please fund the school orchestra.");
  const { deps, calls } = service(busy);
  const saved = Promise.withResolvers<void>();
  const refuse = Promise.withResolvers<void>();
  deps.queue = { send: async () => { saved.resolve(); await refuse.promise; throw new Error("queue offline"); } };
  const first = sendMessages(req, deps);
  await saved.promise;
  const second = sendMessages(req, { ...deps, guard: { secret, sleep: async () => { refuse.resolve(); await first; } } });
  expect(await second).toMatchObject([{ status: "error", error: "queue_failed: queue offline" }]);
  expect(await second).toMatchObject(await first);
  expect(calls).toHaveLength(1);
});

it.each(["url", "uid", "office"])("starts again when a CAPTCHA can't be answered (%s)", async (gone) => {
  const req = letter("Please fund the chess club. " + gone);
  const { deps } = service(() => Response.json({
    status: "captcha_needed", url: gone === "url" ? undefined : "https://captcha.test/image", uid: gone === "uid" ? undefined : "challenge",
  }));
  const [stuck] = await sendMessages(req, deps);
  expect(stuck.status).toBe("captcha_needed");
  const retry = service();
  // The office has since moved to our own sender, which can't take Phantom's CAPTCHA.
  if (gone === "office") retry.deps.relay = { ownOffices: new Set(["Z000001"]), sender: { url: "https://sender.test", secret } };
  const [sent] = await sendMessages(req, retry.deps);
  expect(sent.status).toBe("success");
  expect(sent.submissionId).not.toBe(stuck.submissionId);
  expect(retry.calls).toHaveLength(1);
});

/** A database whose nth matching call fails once. */
function flaky(method: "prepare" | "batch", fails: (arg: unknown) => boolean) {
  let failed = false;
  return new Proxy(db, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (name === method && !failed && fails(args[0])) { failed = true; throw new Error("D1 hiccup"); }
        return value.apply(target, args);
      };
    },
  });
}

it("retries a letter that failed earlier, even if the first look at it fails", async () => {
  const req = letter("Please extend the swim season.");
  const { deps } = service(broken);
  deps.hold = { secret };
  const [held] = await sendMessages(req, deps);
  await cancelHeld(db, held.submissionId);
  const retry = service();
  retry.deps.db = flaky("prepare", (sql) => String(sql).includes("c.submission_id AS owner"));
  retry.deps.guard = { secret, sleep: async () => {} };
  expect((await sendMessages(req, retry.deps))[0].status).toBe("success");
  expect(retry.calls).toHaveLength(1);
});

it("still finds the first send when one write to the claims table fails", async () => {
  const req = letter("Please repair the gym roof.");
  const { deps, calls } = service();
  const first = await sendMessages(req, deps);
  expect(await sendMessages(req, { ...deps, db: flaky("batch", () => true) })).toMatchObject(first);
  expect(calls).toHaveLength(1);
});

it("shows the newest CAPTCHA image on every receipt for the letter", async () => {
  const req = letter("Please fund the debate team.");
  const { deps } = service(captcha);
  const old = await newReceipt(await sendMessages(req, deps), null, false);
  const [again] = await sendMessages(req, deps);
  await solveCaptcha({ ...deps, fetchImpl: async () => Response.json({ status: "captcha_needed", url: "https://captcha.test/newer", uid: "next" }) }, again.submissionId, "wrong");
  const { result } = await sentLoader({ request: new Request("https://democracy.io/sent?r=" + encodeURIComponent(old)) } as never);
  expect(result.outcomes[0]).toMatchObject({ status: "captcha_needed", captchaUrl: "https://captcha.test/newer" });
});

it("keeps a hold until cancelled, then lets a fresh send take it over", async () => {
  const req = letter("Please expand summer learning programs.");
  const { deps, calls } = service(broken);
  deps.hold = { secret };
  const [held] = await sendMessages(req, deps);
  expect(held.status).toBe("held");
  expect(await sendMessages(req, deps)).toMatchObject([{ status: "held", submissionId: held.submissionId }]);
  expect(calls).toHaveLength(1);
  expect(await cancelHeld(db, held.submissionId)).toBe("cancelled");
  const retry = await overlapping(req, success);
  expect(retry.calls).toHaveLength(1);
  expect(retry.first[0].status).toBe("success");
  expect(retry.first[0].submissionId).not.toBe(held.submissionId);
  expect(retry.second).toMatchObject(retry.first);
});

it("reuses the queued job until the consumer records a definite failure", async () => {
  const req = letter("Please support music education.");
  const { deps, calls } = service(busy);
  const jobs: QueuedDelivery[] = [];
  deps.queue = { send: async job => { jobs.push(job); } };
  const queued = await sendMessages(req, deps);
  expect(queued[0].status).toBe("queued");
  expect(await sendMessages(req, deps)).toMatchObject(queued);
  expect(calls).toHaveLength(1);
  expect(jobs).toHaveLength(1);
  expect(await processQueuedDelivery(service(() => failure()).deps, jobs[0], 1)).toBe("done");
  const retry = service();
  const [[delivered], [other]] = await Promise.all([sendMessages(req, retry.deps), sendMessages(req, retry.deps)]);
  expect(delivered.status).toBe("success");
  expect(delivered.submissionId).not.toBe(queued[0].submissionId);
  // Either one can win; the other gets its result.
  expect(other).toMatchObject({ status: "success", submissionId: delivered.submissionId });
  expect(retry.calls).toHaveLength(1);
});

it("keeps Action Network handoffs even without a delivery confirmation", async () => {
  const req = letter("Please support early childhood education.");
  req.recipients = [{ ...offices[0], bioguideId: "B001243" }];
  const { deps, calls } = service(broken);
  const handoff = await sendMessages(req, deps);
  expect(handoff[0].status).toBe("queued_an");
  expect(await sendMessages(req, deps)).toMatchObject(handoff);
  expect(calls).toHaveLength(1);
});

it("reuses the live CAPTCHA and shows success once solved", async () => {
  const req = letter("Please extend tutoring hours.");
  const { deps, calls } = service(captcha);
  const [first] = await sendMessages(req, deps);
  const [second] = await sendMessages(req, deps);
  expect(second).toMatchObject({ status: "captcha_needed", submissionId: first.submissionId, captchaUrl: "https://captcha.test/image" });
  const result = await solveCaptcha({
    ...deps,
    fetchImpl: async (url, init) => {
      const { uid, answer } = JSON.parse(String(init?.body));
      return String(url).endsWith("/fill-out-captcha") && uid === "challenge" && answer === "done" ? success() : failure();
    },
  }, second.submissionId, "done");
  expect(result.status).toBe("success");
  expect(await sendMessages(req, deps)).toMatchObject([{ status: "success", submissionId: first.submissionId }]);
  expect(calls).toHaveLength(1);
});

it.each(["submitted_unconfirmed", "Sender returned 502"])("doesn't repeat an uncertain sender result (%s)", async error => {
  const req = letter("Please support science teachers. " + error);
  const { deps, calls } = service(() => error === "submitted_unconfirmed" ? failure(error) : new Response(null, { status: 502 }));
  deps.relay = { ownOffices: new Set(["Z000001"]), sender: { url: "https://sender.test", secret } };
  const first = await sendMessages(req, deps);
  expect(first[0]).toMatchObject({ status: "error", error });
  const retry = await sendMessages(req, deps);
  expect(retry).toMatchObject(first);
  expect(calls).toHaveLength(1);
  const receipt = await readReceipt(await newReceipt(retry, null, false));
  expect(receipt?.outcomes[0].status).toBe("submitted_unconfirmed");
});

it("waits for a vanished attempt only up to the earlier deadline and never repeats it", async () => {
  const req = letter("Please fund classroom supplies.");
  const { deps, calls } = service();
  const start = Date.parse("2026-12-23T10:00:00Z");
  let time = start;
  const delays: number[] = [];
  deps.guard = { secret, now: () => time, sleep: async ms => { time += ms; delays.push(ms); } };
  const [first] = await sendMessages(req, deps);
  await db.prepare("DELETE FROM message_submissions WHERE id = ?").bind(first.submissionId).run();
  const expected = [{ submissionId: first.submissionId, status: "error", error: "submitted_unconfirmed", unsaved: true, pendingUntil: start + 220_000 }];
  expect(await sendMessages(req, deps)).toMatchObject(expected);
  expect(delays.slice(0, 4)).toEqual([500, 1000, 2000, 2000]);
  expect(time - start).toBe(95_000);
  time = start + 218_000;
  expect(await sendMessages(req, deps)).toMatchObject(expected);
  expect(time - start).toBe(220_000);
  time += 1;
  expect(await sendMessages(req, deps)).toMatchObject(expected);
  expect(time - start).toBe(220_001);
  expect(calls).toHaveLength(1);
});

it("rechecks the claim when a missing attempt is replaced during polling", async () => {
  const req = letter("Please fund school gardens.");
  const { deps, calls } = service();
  const [first] = await sendMessages(req, deps);
  const [replacement] = await sendMessages({ ...req, message: "Please build new schools." }, deps);
  await db.prepare("DELETE FROM message_submissions WHERE id = ?").bind(first.submissionId).run();
  let time = Date.now();
  deps.guard = {
    secret, now: () => time,
    sleep: async ms => {
      time += ms;
      await db.prepare("UPDATE send_claims SET submission_id = ? WHERE submission_id = ?")
        .bind(replacement.submissionId, first.submissionId).run();
    },
  };
  expect(await sendMessages(req, deps)).toMatchObject([replacement]);
  expect(calls).toHaveLength(2);
});

it("a failed read after acquiring someone else's claim never triggers a send", async () => {
  const req = letter("Please protect rural schools.");
  const { deps, calls } = service();
  const first = await sendMessages(req, deps);
  await db.prepare("ALTER TABLE message_submissions RENAME TO unavailable_submissions").run();
  try {
    let time = Date.now();
    deps.guard = {
      secret, now: () => time,
      sleep: async ms => {
        time += ms;
        await db.prepare("ALTER TABLE unavailable_submissions RENAME TO message_submissions").run();
      },
    };
    expect(await sendMessages(req, deps)).toMatchObject(first);
    expect(calls).toHaveLength(1);
  } finally {
    if (await db.prepare("SELECT 1 FROM sqlite_master WHERE name='unavailable_submissions'").first()) {
      await db.prepare("ALTER TABLE unavailable_submissions RENAME TO message_submissions").run();
    }
  }
});

async function rejectWrite(operation: string, run: () => Promise<void>) {
  await db.prepare(`CREATE TRIGGER reject_write BEFORE ${operation} ON message_submissions BEGIN SELECT RAISE(ABORT, 'write failed'); END`).run();
  try {
    await run();
  } finally {
    await db.prepare("DROP TRIGGER reject_write").run();
  }
}

it("acknowledges the queue after a successful submit even if D1 rejects the result", async () => {
  const { deps } = service(busy);
  const jobs: QueuedDelivery[] = [];
  deps.queue = { send: async job => void jobs.push(job) };
  await sendMessages(letter(crypto.randomUUID()), deps);
  const retry = service();
  await rejectWrite("UPDATE", async () => {
    expect(await processQueuedDelivery(retry.deps, jobs[0], 1)).toBe("done");
  });
  expect(retry.calls).toHaveLength(1);
});

it.each(["failure", "hold", "captcha"])("releases an unsaved %s for a fresh attempt", async kind => {
  const req = letter("Please support smaller classes. " + kind);
  const { deps } = service(kind === "hold" ? broken : kind === "captcha" ? captcha : () => failure());
  deps.hold = { secret };
  await rejectWrite("INSERT", async () => {
    const [failed] = await sendMessages(req, deps);
    expect(failed).toMatchObject({ status: "error", unsaved: true });
    expect(await claimFor(failed.submissionId)).toBeNull();
  });
  const retry = service();
  expect((await sendMessages(req, retry.deps))[0].status).toBe("success");
  expect(retry.calls).toHaveLength(1);
});

it.each(["success", "queued_an", "submitted_unconfirmed"])("keeps the claim for an unsaved %s", async kind => {
  const req = letter("Please fund school repairs. " + kind);
  if (kind === "queued_an") req.recipients = [{ ...offices[0], bioguideId: "B001243" }];
  const { deps, calls } = service(kind === "success" ? success : kind === "queued_an" ? broken : () => failure(kind));
  let time = Date.now();
  deps.guard = { secret, now: () => time };
  await rejectWrite("INSERT", async () => {
    const [first] = await sendMessages(req, deps);
    expect(first.unsaved).toBe(true);
    time += 221_000;
    expect(await sendMessages(req, deps)).toMatchObject([{
      submissionId: first.submissionId, status: "error", error: "submitted_unconfirmed", unsaved: true,
    }]);
    expect(calls).toHaveLength(1);
  });
});

it("allows a retry if enqueueing and the write to correct the queued row both fail", async () => {
  const req = letter("Please support student mental health.");
  const { deps } = service(busy);
  deps.queue = { send: async () => { throw new Error("queue offline"); } };
  await rejectWrite("UPDATE OF delivery_status", async () => {
    const [failed] = await sendMessages(req, deps);
    expect(failed).toMatchObject({ status: "error", error: "queue_failed: queue offline" });
    expect(await db.prepare("SELECT delivery_status FROM message_submissions WHERE id = ?").bind(failed.submissionId).first("delivery_status")).toBe("queued");
    expect((await receiptFor([failed]))[0].status).toBe("error");
  });
  const retry = service();
  expect((await sendMessages(req, retry.deps))[0].status).toBe("success");
  expect(retry.calls).toHaveLength(1);
});

it("continues sending and cleaning up other tables before the claims migration is applied", async () => {
  const local = await freshDb();
  try {
    await local.db.prepare("DROP TABLE send_claims").run();
    const req = letter("Please restore funding for field trips.");
    const { deps, calls } = service();
    deps.db = local.db;
    const [first] = await sendMessages(req, deps);
    const [second] = await sendMessages(req, deps);
    expect([first.status, second.status]).toEqual(["success", "success"]);
    expect(second.submissionId).not.toBe(first.submissionId);
    expect(calls).toHaveLength(2);
    await local.db.prepare(`INSERT INTO pending_sends (id, token_hash, email_hash, payload, source, expires_at)
                            VALUES ('expired', 'a', 'b', '{}', 'mcp', '2000-01-01T00:00:00.000Z')`).run();
    await runScheduledJobs({ DB: local.db }, "0 * * * *");
    expect(await local.db.prepare("SELECT id FROM pending_sends").first()).toBeNull();
  } finally {
    await local.dispose();
  }
});

it("hourly cleanup removes only expired claims", async () => {
  await db.prepare(`INSERT INTO send_claims VALUES ('old', 'expired', '2000-01-01T00:00:00.000Z'),
                                                 ('current', 'active', '2099-01-01T00:00:00.000Z')`).run();
  await runScheduledJobs({ DB: db }, "0 * * * *");
  expect(await claimFor("expired")).toBeNull();
  expect(await claimFor("active")).not.toBeNull();
});

it("deliver uses SESSION_SECRET so repeating a send changes neither submissions nor send counts", async () => {
  const req = letter("Please keep our school open.");
  const picked = index.all;
  const input = { ...req, picked, joined: null, userId: null, ipHash: null };
  const fills: string[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname === "/retrieve-form-elements") {
      return Response.json({ Z000003: { required_actions: [{ value: "$MESSAGE", maxlength: 2000 }] } });
    }
    if (url.pathname !== "/fill-out-form") throw new Error("Unexpected service");
    fills.push(JSON.parse(String(init.body)).bio_id);
    return success();
  });
  try {
    // A disconnected browser's send has to outlive its request, until its result is saved.
    kept.length = 0;
    const sending = deliver(input);
    await vi.waitUntil(() => kept.length > 0);
    await kept[0];
    expect(await db.prepare("SELECT delivery_status FROM message_submissions WHERE bioguide_id = 'Z000003'").first("delivery_status")).toBe("success");
    const first = await sending;
    expect(first).toMatchObject([{ status: "success", bioguideId: "Z000003" }]);
    expect(await deliver(input)).toMatchObject(first);
    expect(fills).toEqual(["Z000003"]);
    expect(await db.prepare("SELECT count(*) AS n FROM message_submissions WHERE bioguide_id = 'Z000003'").first("n")).toBe(1);
    await refreshRecentCounts(db);
    expect(await db.prepare("SELECT sum(people) AS n FROM send_counts WHERE scope = 'rep' AND key = 'Z000003'").first("n")).toBe(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("a timed-out receipt can show and solve a CAPTCHA that arrived after the wait", async () => {
  const req = letter("Please keep our classrooms accessible.");
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const { deps, calls } = service(async () => {
    started.resolve();
    await gate.promise;
    return captcha();
  });
  let time = Date.now();
  deps.guard = { secret, now: () => time, sleep: async ms => { time += ms; } };
  const sending = sendMessages(req, deps);
  await started.promise;
  time += 219_000;
  const retry = await sendMessages(req, deps);
  const r = await newReceipt(retry, null, false);
  const url = "https://democracy.io/sent?r=" + encodeURIComponent(r);
  const load = async () => (await sentLoader({ request: new Request(url) } as never)).result.outcomes[0];
  expect(await load()).toMatchObject({ status: "submitted_unconfirmed", awaitingResult: true });
  gate.resolve();
  const [first] = await sending;
  expect(retry[0]).toMatchObject({ submissionId: first.submissionId, error: "submitted_unconfirmed", unsaved: true });
  expect(calls).toHaveLength(1);
  expect(await load()).toMatchObject({ status: "captcha_needed", captchaUrl: "https://captcha.test/image" });
  vi.stubGlobal("fetch", async (url: URL) => url.pathname === "/fill-out-captcha" ? success() : failure());
  try {
    const request = new Request(url, { method: "POST", body: new URLSearchParams({ r, id: first.submissionId, answer: "done" }) });
    await expect(sentAction({ request } as never)).rejects.toMatchObject({ status: 302 });
    expect(await load()).toMatchObject({ status: "success" });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("contacts another office while waiting and counts a reused result as started", async () => {
  const req = letter("Please fund more accessible playgrounds.");
  const { deps, calls } = service();
  let time = Date.now();
  deps.guard = { secret, now: () => time };
  const [first] = await sendMessages(req, deps);
  await db.prepare("DELETE FROM message_submissions WHERE id = ?").bind(first.submissionId).run();
  time += 219_000;
  const contacted = Promise.withResolvers<void>();
  const retry = service(() => { contacted.resolve(); return success(); });
  retry.deps.guard = {
    secret, now: () => time,
    sleep: async ms => { await contacted.promise; time += ms; },
  };
  const [waiting, other] = await sendMessages({ ...req, recipients: [...offices] }, retry.deps);
  expect(waiting).toMatchObject({ submissionId: first.submissionId, error: "submitted_unconfirmed" });
  expect(other.status).toBe("success");
  expect(retry.calls).toEqual(["/fill-out-form/Z000002"]);

  // /confirm must not reopen the link after finding a prior delivery, even if preparation fails elsewhere.
  const invalid = { ...offices[0], get greeting(): string { throw new Error("cannot prepare"); } };
  const outcomes = await sendMessages({ ...req, recipients: [invalid, offices[1]] }, deps);
  expect(outcomes[0].status).toBe("error");
  expect(outcomes[1]).toMatchObject(other);
  expect(calls).toHaveLength(1);
  await expect(sendMessages({ ...req, recipients: [invalid] }, deps)).rejects.toThrow("cannot prepare");
});

it.each(["cleanup", "send"])("expires a lost queue job after 24 hours on %s", async path => {
  const req = letter(crypto.randomUUID());
  const { deps } = service(busy);
  deps.guard = { secret, now: () => Date.now() - 26 * 3600_000 };
  deps.queue = { send: async () => {} };
  const [first] = await sendMessages(req, deps);
  const age = (hours: number) => db.prepare("UPDATE message_submissions SET submitted_at = ? WHERE id = ?")
    .bind(new Date(Date.now() - hours * 3600_000).toISOString(), first.submissionId).run();
  await age(23);
  const retry = service();
  expect((await sendMessages(req, retry.deps))[0].submissionId).toBe(first.submissionId);
  await age(24);
  if (path === "cleanup") {
    await runScheduledJobs({ DB: db }, "0 * * * *");
    expect(await claimFor(first.submissionId) === null).toBe(true);
  }
  expect((await sendMessages(req, retry.deps))[0].status).toBe("success");
  expect(retry.calls).toHaveLength(1);
});

it("keeps the same claim through queue retries, an outage hold and cleanup until cancellation on /sent", async () => {
  const req = letter(crypto.randomUUID());
  const { deps, calls } = service(busy);
  const jobs: QueuedDelivery[] = [];
  deps.hold = { secret };
  deps.queue = { send: async job => void jobs.push(job) };
  deps.guard = { secret, now: () => Date.now() - 3 * 3600_000 };
  const [first] = await sendMessages(req, deps);
  deps.guard = { secret };
  await runScheduledJobs({ DB: db }, "0 * * * *");
  expect(await sendMessages(req, deps)).toMatchObject([{ status: "queued", submissionId: first.submissionId }]);
  await processQueuedDelivery(deps, jobs[0], 8);
  await runScheduledJobs({ DB: db }, "0 * * * *");
  expect(await sendMessages(req, deps)).toMatchObject([{ status: "held", submissionId: first.submissionId }]);
  expect(calls).toHaveLength(2);
  const r = await newReceipt([first], null, false);
  const request = new Request("https://site.test/sent", { method: "POST", body: new URLSearchParams({ r, id: first.submissionId, intent: "cancel-held" }) });
  await expect(sentAction({ request } as never)).rejects.toMatchObject({ status: 302 });
  expect((await receiptFor([first]))[0].status).toBe("cancelled");
  const [next] = await sendMessages(req, service().deps);
  expect(next.status).toBe("success");
  expect(next.submissionId).not.toBe(first.submissionId);
});
