// Letters an office's broken form rejected are kept, sent again once it works, and
// their senders emailed (Sina, 2026-12-13). Real local D1; only the relay is faked.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise the real office lookup with one no-form office also on the batch list.
vi.mock("../../../packages/core/src/no-form-offices.json", () => ({
  default: ["Z000001", "L000577"].map((bioguide) => ({ bioguide, name: "Sen. Test", reason: "no_form", since: "2026-12-12" })),
}));
import { makePOTCMessage, RECAPTCHA_OFFICES, verifyRelayRequest, type POTCMessage } from "@dio/core";
import { MAX_QUEUE_ATTEMPTS, formatPhone, processQueuedDelivery, sendMessages, solveCaptcha, type QueuedDelivery, type SendRequest } from "../app/lib/send.server";
import {
  cancelHeld,
  deliveredEmail,
  gaveUpEmail,
  heldSummary,
  holdable,
  holdStatement,
  processResend,
  retryOfficeNow,
  runHeldLetters,
  type HeldDeps,
  type OutgoingEmail,
  type QueuedResend,
} from "../app/lib/held-letters.server";
import { messageHistory } from "../app/lib/account.server";
import { deleteAccount } from "../app/lib/auth.server";
import { openValue, sealValue } from "../app/lib/crypto.server";
import { freshDb, insertSubmission } from "./helpers/d1";

const SECRET = "x".repeat(40);
const HOLD_SECRET = "s".repeat(40);
const FORM_ERROR = "An error has occurred while filling out the remote form.";
const relay = { url: "http://relay.test", secret: SECRET };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(() => dispose());
beforeEach(async () => {
  await db.batch([db.prepare("DELETE FROM held_letters"), db.prepare("DELETE FROM message_submissions")]);
});

/** A relay that checks signatures and answers per office; `seen` records each fill. */
function fakeRelay(answer: (bioId: string, body: any) => Response | Promise<Response>, seen: any[] = []) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = String(init?.body);
    const h = init?.headers as Record<string, string>;
    const ok = await verifyRelayRequest(SECRET, "POST", url.pathname, body, h["x-dio-timestamp"], h["x-dio-signature"]);
    if (!ok.ok) return new Response("{}", { status: 401 });
    const parsed = JSON.parse(body);
    seen.push(parsed);
    return answer(parsed.bio_id, parsed);
  }) as typeof fetch;
}

const req = (recipients: SendRequest["recipients"], email = "jo@example.com"): SendRequest => ({
  address: {
    address: "1 Main St, Honolulu HI 96813",
    district: "1",
    state: "HI",
    county: "Honolulu",
    components: { primaryNumber: "1", streetName: "Main", streetSuffix: "St", cityName: "Honolulu", stateAbbreviation: "HI", zipcode: "96813" },
  },
  sender: { namePrefix: "Ms.", firstName: "Jo", lastName: "Rivera", email, ...formatPhone("808 555 0100") },
  subject: "Protect the reef",
  message: "Please fund coral reef protection this year.",
  recipients,
  endpoint: "/write",
});
const schatz = { bioguideId: "S001194", chamber: "senate" as const, recipientName: "Sen. Brian Schatz", greeting: "Dear Senator Schatz,", topic: "Environment" };
const hirono = { bioguideId: "H001042", chamber: "senate" as const, recipientName: "Sen. Mazie Hirono", greeting: "Dear Senator Hirono,", topic: "Environment" };

async function heldRow(id: string) {
  return db.prepare("SELECT * FROM held_letters WHERE submission_id = ?").bind(id).first<any>();
}
async function status(id: string) {
  return db.prepare("SELECT delivery_status, delivery_error FROM message_submissions WHERE id = ?").bind(id).first<{ delivery_status: string; delivery_error: string | null }>();
}

function deps(over: Partial<HeldDeps> & { answer?: (bioId: string) => Response | Promise<Response> } = {}) {
  const queued: Array<{ body: QueuedResend; opts?: { delaySeconds?: number } }> = [];
  const sent: OutgoingEmail[] = [];
  const seen: any[] = [];
  const d: HeldDeps = {
    db,
    relay,
    secret: HOLD_SECRET,
    fetchImpl: fakeRelay(over.answer ?? (() => json({ status: "error", message: FORM_ERROR })), seen),
    queue: { send: async (body, opts) => void queued.push({ body, opts }) },
    send: async (m) => void sent.push(m),
    office: async () => ({ name: "Sen. Brian Schatz", phone: "202-224-3934", contactUrl: "https://www.schatz.senate.gov/contact", website: null }),
    ...over,
  };
  return { d, queued, sent, seen };
}

async function holdOne(email = "jo@example.com", r = schatz) {
  const out = await sendMessages(req([r], email), {
    db,
    relay,
    defaultCampaignTag: "democracy.io",
    hold: { secret: HOLD_SECRET },
    fetchImpl: fakeRelay(() => json({ status: "error", message: FORM_ERROR })),
  });
  return out[0];
}

describe("Action Network reCAPTCHA queue", () => {
  const office = { ...hirono, bioguideId: "B001243" };
  const failure = () => json({ status: "error", message: FORM_ERROR });

  it("leaves only the matching form error with Action Network, with no retry or outcome email", async () => {
    const { d, queued, sent, seen } = deps({ now: () => Date.now() + 15 * 86400_000 });
    const jobs: QueuedDelivery[] = [];
    const [out] = await sendMessages(req([office]), {
      db, relay, defaultCampaignTag: "d", hold: { secret: HOLD_SECRET }, fetchImpl: d.fetchImpl,
      queue: { send: async (job) => void jobs.push(job) },
    });
    expect(out.status).toBe("queued_an");
    expect(out.error).toBeUndefined();
    expect(await status(out.submissionId)).toEqual({ delivery_status: "queued_an", delivery_error: `an_assumed: ${FORM_ERROR}` });
    expect(await heldRow(out.submissionId)).toMatchObject({ state: "watching" });
    await runHeldLetters(d);
    expect([seen.length, jobs.length, queued.length, sent.length]).toEqual([1, 0, 0, 0]);
    const [other] = await sendMessages(req([office]), {
      db, relay, defaultCampaignTag: "d", hold: { secret: HOLD_SECRET },
      fetchImpl: fakeRelay(() => json({ status: "error", message: "Missing parameters ($PHONE)" })),
    });
    expect(other.status).toBe("error");
  });

  it("stops a repeated delivery job and a CAPTCHA follow-up once Phantom queues the letter", async () => {
    const jobs: QueuedDelivery[] = [];
    const [out] = await sendMessages(req([office]), {
      db, relay, defaultCampaignTag: "d", fetchImpl: fakeRelay(() => json({}, 502)),
      queue: { send: async (job) => void jobs.push(job) },
    });
    const seen: unknown[] = [];
    const consumer = { db, relay, hold: { secret: HOLD_SECRET }, fetchImpl: fakeRelay(failure, seen) };
    expect(await processQueuedDelivery(consumer, jobs[0], 1)).toBe("done");
    await processQueuedDelivery(consumer, jobs[0], 2);
    expect(await status(out.submissionId)).toEqual({ delivery_status: "queued_an", delivery_error: `an_assumed: ${FORM_ERROR}` });
    expect(await heldRow(out.submissionId)).toMatchObject({ state: "watching" });
    const id = await insertSubmission(db, { bioguide_id: "B001243", delivery_status: "captcha_needed", delivery_uid: "uid" });
    expect((await solveCaptcha(consumer, id, "answer")).status).toBe("queued_an");
    await solveCaptcha(consumer, id, "again");
    expect(await status(id)).toEqual({ delivery_status: "queued_an", delivery_error: `an_assumed: ${FORM_ERROR}` });
    expect(seen).toHaveLength(2);
  });

  async function oldHold(ageDays: number, bioguide = "B001243") {
    const { sender, subject, message, address } = req([]);
    const id = await insertSubmission(db, {
      bioguide_id: bioguide, delivery_status: "error", delivery_error: FORM_ERROR,
      recipient_name: "Sen. Test", submitted_at: "2026-12-13T18:00:00Z", subject, message_body: message,
    });
    const potc = makePOTCMessage({ bioguideId: bioguide, sender, subject, message, canonicalAddress: address }, null, "d");
    await (await holdStatement(db, HOLD_SECRET, id, potc, Date.now() - ageDays * 86400_000)).run();
    return id;
  }

  it("never looks up a legacy tag after handoff", async () => {
    const id = await oldHold(1);
    await db.prepare("UPDATE message_submissions SET campaign_tag = 'old-campaign' WHERE id = ?").bind(id).run();
    const { d, seen, sent } = deps();
    await runHeldLetters(d);
    await runHeldLetters({ ...d, now: () => Date.now() + 25 * 3600_000 });
    expect(seen).toHaveLength(0);
    expect(sent.map(m => m.subject)).toEqual(["Your message to Sen. Test is on its way"]);
    expect((await heldRow(id)).state).toBe("watching");
    await runHeldLetters({ ...d, now: () => Date.now() + 73 * 3600_000 });
    expect(await heldRow(id)).toBeNull();
    expect((await status(id))?.delivery_status).toBe("queued_an");
  });

  it("tells a held letter's sender it was delivered if the batch already sent it", async () => {
    const id = await oldHold(5);
    const tag = `democracy.io-${"a".repeat(32)}`;
    await db.prepare("UPDATE message_submissions SET campaign_tag = ? WHERE id = ?").bind(tag, id).run();
    const row = await db.prepare("SELECT payload FROM held_letters WHERE submission_id = ?").bind(id).first<{ payload: string }>();
    const { potc } = (await openValue<{ potc: POTCMessage }>(HOLD_SECRET, "held-letter", row!.payload, id))!;
    await db.prepare("UPDATE held_letters SET payload = ? WHERE submission_id = ?")
      .bind(await sealValue(HOLD_SECRET, "held-letter", { potc: { ...potc, campaign_tag: tag } }, id), id).run();
    const { d, sent } = deps();
    const fetchImpl: typeof fetch = async () => json({ successes: { [potc.bio_id]: 1 } });
    await runHeldLetters({ ...d, fetchImpl });
    await runHeldLetters({ ...d, fetchImpl });
    expect(sent.map(m => m.subject)).toEqual(["Your message to Sen. Test was delivered"]);
    expect((await status(id))?.delivery_status).toBe("success");
    expect(await heldRow(id)).toBeNull();
  });

  it("replaces an old hold's invalid tag before its next send", async () => {
    const id = await oldHold(1, schatz.bioguideId);
    let stored;
    const { d, queued, seen } = deps({ answer: async () => {
      stored = await db.prepare("SELECT campaign_tag FROM message_submissions WHERE id = ?").bind(id).first("campaign_tag");
      return failure();
    } });
    await retryOfficeNow(d, schatz.bioguideId);
    await processResend(d, queued[0].body);
    expect(stored).toMatch(/^[a-z0-9.-]{1,40}-[a-f0-9]{32}$/);
    expect(seen[0].campaign_tag).toBe(stored);
    const opened = await openValue<{ potc: POTCMessage }>(HOLD_SECRET, "held-letter", (await heldRow(id)).payload, id);
    expect(opened?.potc.campaign_tag).toBe(stored);
  });

  it("emails the sender once about the handoff without including their words or details", async () => {
    const id = await oldHold(1);
    const { d, sent } = deps();
    await Promise.all([runHeldLetters(d), runHeldLetters(d)]);
    expect(await status(id)).toEqual({ delivery_status: "queued_an", delivery_error: `an_assumed: ${FORM_ERROR}` });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("jo@example.com");
    expect(sent[0].subject).toBe("Your message to Sen. Test is on its way");
    for (const body of [sent[0].text, sent[0].html]) {
      expect(body).toContain("Sen. Test");
      expect(body).toContain("December 13");
      expect(body).toContain("Action Network");
      expect(body).toContain("6 hours");
      expect(body).toContain("email you if your message doesn’t seem to have arrived");
      expect(body).not.toContain("deleted the contact details");
      expect(body).not.toMatch(/reef|coral|\bJo\b|Rivera|Main St|Honolulu|jo@example|https?:|href=/i);
    }
    expect(await heldRow(id)).toMatchObject({ state: "watching" });
    await runHeldLetters(d);
    expect(sent).toHaveLength(1);
  });

  it("keeps a failed handoff notice for the next hour without allowing cancellation", async () => {
    const id = await oldHold(1);
    await db.prepare("UPDATE message_submissions SET user_id = 'u1' WHERE id = ?").bind(id).run();
    const now = Date.now();
    const { d, sent } = deps();
    await runHeldLetters({ ...d, now: () => now, send: async () => { throw new Error("email down"); } });
    expect(await heldRow(id)).toMatchObject({
      state: "watching", notify: "queued_an", claim: null,
      next_try_at: new Date(now + 3600_000).toISOString(),
    });
    expect(await status(id)).toEqual({ delivery_status: "queued_an", delivery_error: `an_assumed: ${FORM_ERROR}` });
    expect(await heldSummary(db)).toEqual([]);
    expect((await messageHistory(db, "u1")).results[0].recipients).toBe("Sen. Test (On its way via Action Network)");
    await runHeldLetters({ ...d, now: () => now + 3600_000 - 1 });
    expect(sent).toHaveLength(0);
    await runHeldLetters({ ...d, now: () => now + 3600_000 });
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain("is on its way");
    expect(await heldRow(id)).toMatchObject({ state: "watching", notify: null });
    expect(await cancelHeld(db, id)).toBe("queued_an");
    expect(await heldRow(id)).toBeNull();
  });

  it("drops a persistently failing notice three days after the handoff", async () => {
    const id = await oldHold(15);
    const now = Date.now();
    const { d } = deps({ send: async () => { throw new Error("email down"); } });
    await runHeldLetters({ ...d, now: () => now });
    await runHeldLetters({ ...d, now: () => now + 71 * 3600_000 });
    expect(await heldRow(id)).toMatchObject({ notify: "queued_an" });
    await runHeldLetters({ ...d, now: () => now + 72 * 3600_000 });
    expect(await heldRow(id)).toBeNull();
  });

  it("keeps B001267 form failures held without recent batch successes", async () => {
    const out = await holdOne(undefined, { ...office, bioguideId: "B001267" });
    await runHeldLetters(deps().d);
    expect(out.status).toBe("held");
    expect(await heldRow(out.submissionId)).toMatchObject({ state: "waiting" });
    expect(await status(out.submissionId)).toEqual({ delivery_status: "error", delivery_error: FORM_ERROR });
  });

  it.each(["expired", "delivered"])("preserves a pending %s email and its recorded outcome", async (notice) => {
    const id = await oldHold(1);
    const next = Date.now() + 3600_000;
    await db.prepare("UPDATE held_letters SET state = 'notifying', notify = ?, outcome_at = ?, next_try_at = ? WHERE submission_id = ?")
      .bind(notice, new Date().toISOString(), new Date(next).toISOString(), id).run();
    if (notice === "delivered") {
      await db.prepare("UPDATE message_submissions SET delivery_status = 'success', delivery_error = NULL WHERE id = ?").bind(id).run();
    }
    const { d, sent } = deps();
    await runHeldLetters(d);
    expect(await heldRow(id)).toMatchObject({ state: "notifying", notify: notice });
    expect(await status(id)).toEqual(notice === "delivered"
      ? { delivery_status: "success", delivery_error: null }
      : { delivery_status: "error", delivery_error: FORM_ERROR });
    expect(sent).toHaveLength(0);
    await runHeldLetters({ ...d, now: () => next });
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain(notice === "delivered" ? "was delivered" : "couldn't deliver");
    expect(await heldRow(id)).toBeNull();
  });

  it.each(["hourly", "resend"])("honours a no-form listing before conversion during %s processing", async (path) => {
    const id = await oldHold(1, "L000577");
    const { d, seen, sent } = deps();
    if (path === "hourly") {
      await runHeldLetters(d);
    } else {
      await db.prepare("UPDATE held_letters SET state = 'queued', claim = 'old' WHERE submission_id = ?").bind(id).run();
      await processResend(d, { kind: "resend", submissionId: id, claim: "old" });
    }
    expect(await status(id)).toEqual({ delivery_status: "error", delivery_error: "no_contact_form" });
    expect(await heldRow(id)).toBeNull();
    expect(seen).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("no longer has a contact form");
  });

  it("emails about the handoff before probing or giving up, even on expiry", async () => {
    const due = await oldHold(1);
    const expired = await oldHold(15);
    const pending = await oldHold(1);
    await db.prepare("UPDATE held_letters SET state = 'queued', claim = 'old' WHERE submission_id = ?").bind(pending).run();
    const { d, queued, sent } = deps();
    expect((await runHeldLetters(d)).gaveUp).toBe(0);
    expect(queued).toHaveLength(0);
    expect(sent).toHaveLength(3);
    for (const email of sent) expect(email.subject).toContain("is on its way");
    for (const id of [due, expired, pending]) {
      expect(await status(id)).toEqual({ delivery_status: "queued_an", delivery_error: `an_assumed: ${FORM_ERROR}` });
      expect(await heldRow(id)).toMatchObject({ state: "watching" });
    }
  });

  it("blocks manual probes and consumes a probe queued before deploy without contacting Phantom", async () => {
    const id = await oldHold(1);
    const { d, queued, seen, sent } = deps();
    expect(await retryOfficeNow(d, "B001243")).toBe("none");
    expect(queued).toHaveLength(0);
    await db.prepare("UPDATE held_letters SET state = 'queued', claim = 'old' WHERE submission_id = ?").bind(id).run();
    await processResend(d, { kind: "resend", submissionId: id, probe: true, claim: "old" });
    expect(seen).toHaveLength(0);
    expect(sent).toHaveLength(0);
    expect((await status(id))?.delivery_status).toBe("queued_an");
    expect(await heldRow(id)).toMatchObject({ state: "watching", notify: "queued_an", claim: null });
    await runHeldLetters(d);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain("is on its way");
    expect(await heldRow(id)).toMatchObject({ state: "watching" });
  });

  it.each(["success", "captcha_needed"])("ignores a late Phantom %s after retirement took the sending claim", async (statusCode) => {
    const { submissionId } = await holdOne();
    const { d, sent, queued } = deps();
    await retryOfficeNow(d, schatz.bioguideId);
    const now = Date.now();
    // A newer cron knows about the batch office while the old consumer is inside Phantom.
    const fetchImpl = fakeRelay(async () => {
      RECAPTCHA_OFFICES.push(schatz.bioguideId);
      try {
        await runHeldLetters({ ...d, now: () => now, send: async () => { throw new Error("email down"); } });
      } finally {
        RECAPTCHA_OFFICES.pop();
      }
      return json({ status: statusCode });
    });
    await processResend({ ...d, fetchImpl }, queued[0].body);
    expect(await heldRow(submissionId)).toMatchObject({ state: "watching", claim: null, notify: "queued_an" });
    expect(await status(submissionId)).toEqual({ delivery_status: "queued_an", delivery_error: `an_assumed: ${FORM_ERROR}` });
    expect(sent).toHaveLength(0);
    await runHeldLetters({ ...d, now: () => now + 3600_000 });
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain("is on its way");
    expect(await heldRow(submissionId)).toMatchObject({ state: "watching" });
  });
});

describe("holding letters a broken form rejected", () => {
  it("cleans only the relay copy on the first try, queue retry and held resend", async () => {
    const topic = "1\ufeff2";
    const letter = req([{ ...schatz, topic }]);
    const message = letter.message + "1\u20282\ufeff3";
    const subject = letter.subject + "4\u20295";
    const jobs: QueuedDelivery[] = [];
    const { d, queued, seen } = deps();
    const hold = { secret: HOLD_SECRET };
    const [out] = await sendMessages({ ...letter, message, subject }, {
      db, relay, hold, defaultCampaignTag: "d",
      queue: { send: async (job) => void jobs.push(job) },
      fetchImpl: fakeRelay(() => json({}, 502), seen),
    });
    expect(out.status).toBe("queued");
    const original = jobs[0].potc.fields.$MESSAGE;
    expect(original.includes(message)).toBe(true);

    await processQueuedDelivery({ db, relay, hold, fetchImpl: d.fetchImpl }, jobs[0], 1);
    expect(jobs[0].potc.fields.$MESSAGE === original).toBe(true);
    expect(jobs[0].potc.fields.$SUBJECT === subject).toBe(true);
    const { payload } = await heldRow(out.submissionId);
    await retryOfficeNow(d, schatz.bioguideId);
    await processResend(d, queued[0].body);

    expect(seen).toHaveLength(3);
    for (const [i, { fields }] of seen.entries()) {
      expect.soft(fields.$MESSAGE.includes(letter.message + "1\n23"), "message on try " + (i + 1)).toBe(true);
      expect.soft(fields.$SUBJECT === letter.subject + "4 5", "subject on try " + (i + 1)).toBe(true);
      expect(fields.$TOPIC).toBe(topic);
    }
    const row = await db.prepare("SELECT message_body, subject FROM message_submissions WHERE id = ?")
      .bind(out.submissionId).first<{ message_body: string; subject: string }>();
    expect(row?.message_body === schatz.greeting + "\n\n" + message).toBe(true);
    expect(row?.subject === subject).toBe(true);
    expect((await heldRow(out.submissionId)).payload === payload).toBe(true);
    const opened = await openValue<{ potc: POTCMessage }>(HOLD_SECRET, "held-letter", payload, out.submissionId);
    expect(opened?.potc.fields.$MESSAGE.includes(message)).toBe(true);
    expect(opened?.potc.fields.$SUBJECT === subject).toBe(true);
  });

  it("keeps the letter, encrypted, while the record still says it wasn't delivered", async () => {
    const out = await sendMessages(req([schatz, hirono]), {
      db,
      relay,
      defaultCampaignTag: "democracy.io",
      hold: { secret: HOLD_SECRET },
      fetchImpl: fakeRelay((id) => (id === "S001194" ? json({ status: "error", message: FORM_ERROR }) : json({ status: "success" }))),
    });
    expect(out.map((o) => [o.bioguideId, o.status])).toEqual([
      ["S001194", "held"],
      ["H001042", "success"],
    ]);
    const s = out[0];
    expect(await status(s.submissionId)).toEqual({ delivery_status: "error", delivery_error: FORM_ERROR });
    const row = await heldRow(s.submissionId);
    expect(row).toMatchObject({ bioguide_id: "S001194", state: "waiting", attempts: 0 });
    // Nothing personal in the clear.
    expect(row.payload).not.toMatch(/jo@example|Rivera|Main|coral/);
    const opened = await openValue<any>(HOLD_SECRET, "held-letter", row.payload, s.submissionId);
    expect(opened.potc.fields.$EMAIL).toBe("jo@example.com");
    expect(opened.potc.fields.$MESSAGE).toContain("coral reef");
    // Bound to its row and secret.
    expect(await openValue(HOLD_SECRET, "held-letter", row.payload, "another-id")).toBeNull();
    expect(await openValue("t".repeat(40), "held-letter", row.payload, s.submissionId)).toBeNull();
    // First retry in 6 hours, given up after 14 days.
    expect(Date.parse(row.next_try_at) - Date.parse(row.created_at)).toBe(6 * 3600_000);
    expect(Date.parse(row.expires_at) - Date.parse(row.created_at)).toBe(14 * 86400_000);
  });

  it("holds only a broken form's answer, never without a secret, for no-form offices, or for TEST sends", async () => {
    const out = await sendMessages(req([schatz]), { db, relay, defaultCampaignTag: "d", fetchImpl: fakeRelay(() => json({ status: "error", message: FORM_ERROR })) });
    expect(out[0].status).toBe("error");
    expect(await heldRow(out[0].submissionId)).toBeNull();
    expect(holdable("Z000001", FORM_ERROR)).toBe(false);
    expect(holdable("S001194", "captcha_after_retry")).toBe(false);
    expect(holdable("S001194", "no_contact_form")).toBe(false);
    expect(holdable("S001194", FORM_ERROR)).toBe(true);
    expect(holdable("S001194", FORM_ERROR, "TEST - please ignore")).toBe(false);
    // Our relay, a missing field, a House CWC error: a form fix won't change these.
    expect(holdable("S001194", "Relay returned 502")).toBe(false);
    expect(holdable("S001194", "HTTP 401")).toBe(false);
    expect(holdable("S001194", "Missing parameters ($PHONE). See /cwc/HWA07/fields")).toBe(false);
    const t = await sendMessages({ ...req([schatz]), subject: "TEST - please ignore" }, { db, relay, defaultCampaignTag: "d", hold: { secret: HOLD_SECRET }, fetchImpl: fakeRelay(() => json({ status: "error", message: FORM_ERROR })) });
    expect(t[0].status).toBe("error");
  });

  it("holds a queued delivery that ends in a form error", async () => {
    const queued: QueuedDelivery[] = [];
    const [o] = await sendMessages(req([schatz]), {
      db,
      relay,
      defaultCampaignTag: "d",
      hold: { secret: HOLD_SECRET },
      queue: { send: async (b) => void queued.push(b) },
      fetchImpl: fakeRelay(() => new Response("down", { status: 502 })),
    });
    expect(o.status).toBe("queued");
    const r = await processQueuedDelivery({ db, relay, hold: { secret: HOLD_SECRET }, fetchImpl: fakeRelay(() => json({ status: "error", message: FORM_ERROR })) }, queued[0], 1);
    expect(r).toBe("done");
    expect((await status(o.submissionId))!.delivery_status).toBe("error");
    expect(await heldRow(o.submissionId)).toMatchObject({ state: "waiting" });
  });
});

describe("sending held letters again", () => {
  it("dates delivery when the resend succeeds, even if the answer takes time", async ({ onTestFinished }) => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2027-01-02T10:00:00Z") });
    onTestFinished(() => { vi.useRealTimers(); });
    const { submissionId, bioguideId } = await holdOne();
    const { d, queued } = deps({ answer: () => {
      vi.setSystemTime(Date.parse("2027-01-02T10:00:05Z"));
      return json({ status: "success" });
    } });
    await retryOfficeNow(d, bioguideId);
    await processResend(d, queued[0].body);
    const row = await db.prepare("SELECT delivery_status, delivered_at FROM message_submissions WHERE id = ?").bind(submissionId).first();
    expect(row).toEqual({ delivery_status: "success", delivered_at: "2027-01-02T10:00:05.000Z" });
  });

  it("waits until a try is due, then queues one letter per office", async () => {
    const a = await holdOne("a@example.com");
    const b = await holdOne("b@example.com");
    const { d, queued } = deps();
    expect((await runHeldLetters(d)).probed).toEqual([]);
    const later = Date.now() + 7 * 3600_000;
    const r = await runHeldLetters({ ...d, now: () => later });
    expect(r.probed).toEqual(["S001194"]);
    expect(queued.map((q) => q.body.submissionId)).toEqual([a.submissionId]);
    expect(await heldRow(a.submissionId)).toMatchObject({ state: "queued" });
    expect(await heldRow(b.submissionId)).toMatchObject({ state: "waiting" });
    // A second run while that one is out doesn't send another.
    expect((await runHeldLetters({ ...d, now: () => later })).probed).toEqual([]);
  });

  it("tries sooner when someone else's message to that office got through", async () => {
    const a = await holdOne();
    const { d, queued } = deps();
    await new Promise((r) => setTimeout(r, 5));
    await sendMessages(req([schatz], "c@example.com"), { db, relay, defaultCampaignTag: "d", hold: { secret: HOLD_SECRET }, fetchImpl: fakeRelay(() => json({ status: "success" })) });
    expect((await runHeldLetters(d)).probed).toEqual(["S001194"]);
    expect(queued[0].body.submissionId).toBe(a.submissionId);
  });

  it("delivers, emails the sender without their words, and sends the office's other letters", async () => {
    const a = await holdOne("a@example.com");
    const b = await holdOne("b@example.com");
    const { d, queued, sent, seen } = deps({ answer: () => json({ status: "success" }) });
    expect(await retryOfficeNow(d, "S001194")).toBe("queued");
    // A second click while that one is out queues nothing more.
    expect(await retryOfficeNow(d, "S001194")).toBe("busy");
    expect(queued).toHaveLength(1);
    await processResend(d, queued[0].body);
    expect(seen[0].fields.$EMAIL).toBe("a@example.com");
    expect(seen[0].fields.$MESSAGE).toContain("Dear Senator Schatz,");
    expect(await status(a.submissionId)).toEqual({ delivery_status: "success", delivery_error: null });
    expect(await heldRow(a.submissionId)).toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("a@example.com");
    expect(sent[0].subject).toBe("Your message to Sen. Brian Schatz was delivered");
    expect(sent[0].text).not.toMatch(/reef|coral|Rivera/i);
    // The rest of the office's letters are queued right away, not as probes.
    expect(queued.map((q) => [q.body.submissionId, q.body.probe])).toEqual([
      [a.submissionId, true],
      [b.submissionId, false],
    ]);
    // A repeated queue message for the delivered letter does nothing.
    await processResend(d, queued[0].body);
    expect(seen).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it("backs off while the form is still broken, without counting relay outages", async () => {
    const a = await holdOne();
    const { d, queued, sent } = deps();
    await retryOfficeNow(d, "S001194");
    await processResend(d, queued[0].body);
    let row = await heldRow(a.submissionId);
    expect(row).toMatchObject({ state: "waiting", attempts: 1, claim: null });
    expect(row.last_tried_at).not.toBeNull();
    expect(Date.parse(row.next_try_at) - Date.now()).toBeGreaterThan(11 * 3600_000);
    expect(sent).toHaveLength(0);
    expect((await status(a.submissionId))!.delivery_status).toBe("error");

    const down = deps({ answer: () => unreachable("ECONNREFUSED") });
    await retryOfficeNow(down.d, "S001194");
    await processResend(down.d, down.queued[0].body);
    row = await heldRow(a.submissionId);
    expect(row.attempts).toBe(1);
    expect(Date.parse(row.next_try_at) - Date.now()).toBeLessThan(3600_000 + 60_000);
  });

  it("pushes back the whole office after a failed probe, so its other letters don't get tried hourly", async () => {
    const a = await holdOne("a@example.com");
    const b = await holdOne("b@example.com");
    const { d, queued, seen } = deps();
    const t0 = Date.now() + 7 * 3600_000;
    await runHeldLetters({ ...d, now: () => t0 });
    await processResend({ ...d, now: () => t0 }, queued[0].body);
    expect(seen).toHaveLength(1);
    for (const id of [a.submissionId, b.submissionId]) expect(Date.parse((await heldRow(id)).next_try_at) - t0).toBe(12 * 3600_000);
    // An hour later nothing is due.
    expect((await runHeldLetters({ ...d, now: () => t0 + 3600_000 })).probed).toEqual([]);
    expect((await runHeldLetters({ ...d, now: () => t0 + 13 * 3600_000 })).probed).toEqual(["S001194"]);
  });

  it("rotates probes, so one letter that can never go doesn't keep the others from being tried", async () => {
    const a = await holdOne("a@example.com");
    const b = await holdOne("b@example.com");
    const tried: string[] = [];
    const { d, queued } = deps({ answer: (_id) => json({ status: "error", message: FORM_ERROR }) });
    let t = Date.now() + 7 * 3600_000;
    for (let i = 0; i < 4; i++) {
      await runHeldLetters({ ...d, now: () => t });
      const job = queued.at(-1)!.body;
      tried.push(job.submissionId);
      await processResend({ ...d, now: () => t }, job);
      t += 25 * 3600_000;
    }
    expect(tried).toEqual([a.submissionId, b.submissionId, a.submissionId, b.submissionId]);
  });

  it("starts a new letter no sooner than its office's backoff", async () => {
    await holdOne("a@example.com");
    const { d, queued } = deps();
    const t0 = Date.now() + 7 * 3600_000;
    await runHeldLetters({ ...d, now: () => t0 });
    await processResend({ ...d, now: () => t0 }, queued[0].body);
    const b = await holdOne("b@example.com");
    // The office waits 12 hours from t0; the new letter doesn't get its own 6-hour try.
    expect(Date.parse((await heldRow(b.submissionId)).next_try_at) - t0).toBeGreaterThanOrEqual(12 * 3600_000 - 1000);
  });

  it("can't be held again by a repeated queue delivery after the sender cancelled", async () => {
    const queuedJobs: QueuedDelivery[] = [];
    const [o] = await sendMessages(req([schatz]), {
      db,
      relay,
      defaultCampaignTag: "d",
      hold: { secret: HOLD_SECRET },
      queue: { send: async (b) => void queuedJobs.push(b) },
      fetchImpl: fakeRelay(() => new Response("down", { status: 502 })),
    });
    const consumer = { db, relay, hold: { secret: HOLD_SECRET }, fetchImpl: fakeRelay(() => json({ status: "error", message: FORM_ERROR })) };
    // The queue delivers the same message twice (at-least-once). The second has read 'queued' and is
    // filling the form while the first records the failure and the sender cancels.
    const second = {
      ...consumer,
      fetchImpl: fakeRelay(async () => {
        await processQueuedDelivery(consumer, queuedJobs[0], 1);
        expect(await cancelHeld(db, o.submissionId)).toBe("cancelled");
        return json({ status: "error", message: FORM_ERROR });
      }),
    };
    await processQueuedDelivery(second, queuedJobs[0], 1);
    expect(await heldRow(o.submissionId)).toBeNull();
    const m = await db.prepare("SELECT delivery_error FROM message_submissions WHERE id = ?").bind(o.submissionId).first<any>();
    expect(m.delivery_error).toMatch(/^cancelled_by_sender/);
  });

  it("never sends one letter twice, even when the queue repeats or a run recovered it", async () => {
    const a = await holdOne();
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const { d, queued, seen } = deps({ answer: async () => (await slow, json({ status: "success" })) });
    await retryOfficeNow(d, "S001194");
    const job = queued[0].body;
    // The same message twice at once: only one takes the claim.
    const both = Promise.all([processResend(d, job), processResend(d, job)]);
    await new Promise((r) => setTimeout(r, 20));
    release();
    await both;
    expect(seen).toHaveLength(1);
    expect((await status(a.submissionId))!.delivery_status).toBe("success");

    // A resend lost in the queue: the hourly run puts it back, and the old message, if it ever arrives, does nothing.
    const c = await holdOne("c@example.com");
    const x = deps({ answer: () => json({ status: "success" }) });
    await retryOfficeNow(x.d, "S001194");
    const stale = x.queued[0].body;
    await runHeldLetters({ ...x.d, now: () => Date.now() + 4 * 3600_000 });
    expect(await heldRow(c.submissionId)).toMatchObject({ state: "waiting", claim: null });
    await processResend(x.d, stale);
    expect(x.seen).toHaveLength(0);
  });

  it("doesn't send anything once a letter is past its 14 days", async () => {
    const a = await holdOne();
    const { d, queued, seen, sent } = deps({ answer: () => json({ status: "success" }) });
    await retryOfficeNow(d, "S001194");
    await processResend({ ...d, now: () => Date.now() + 15 * 86400_000 }, queued[0].body);
    expect(seen).toHaveLength(0);
    expect(await heldRow(a.submissionId)).toBeNull();
    expect(sent[0].subject).toBe("We couldn't deliver your message to Sen. Brian Schatz");
    // And "Try again now" won't pick an expired letter.
    await holdOne("b@example.com");
    expect(await retryOfficeNow({ ...d, now: () => Date.now() + 15 * 86400_000 }, "S001194")).toBe("none");
  });

  it("sends a topic the fixed form still offers", async () => {
    await holdOne();
    const { d, queued, seen } = deps({ answer: () => json({ status: "success" }), topicFor: async (_id, current) => (current === "Environment" ? "Energy & Environment" : current) });
    await retryOfficeNow(d, "S001194");
    await processResend(d, queued[0].body);
    expect(seen[0].fields.$TOPIC).toBe("Energy & Environment");
  });

  it("gives up at once if the fixed form now has a CAPTCHA", async () => {
    const a = await holdOne();
    const { d, queued, sent } = deps({ answer: () => json({ status: "captcha_needed", url: "https://x/c.png", uid: "u" }) });
    await retryOfficeNow(d, "S001194");
    await processResend(d, queued[0].body);
    expect(await heldRow(a.submissionId)).toBeNull();
    expect(sent[0].text).toContain("prove they're a person");
  });

  it("keeps the outcome and tries the email again if sending it fails", async () => {
    const a = await holdOne();
    let fail = true;
    const sent: OutgoingEmail[] = [];
    const { d, queued } = deps({ answer: () => json({ status: "success" }), send: async (m) => {
      if (fail) throw new Error("email down");
      sent.push(m);
    } });
    await retryOfficeNow(d, "S001194");
    await processResend(d, queued[0].body);
    expect((await status(a.submissionId))!.delivery_status).toBe("success");
    expect(await heldRow(a.submissionId)).toMatchObject({ state: "notifying", notify: "delivered" });
    fail = false;
    // Not picked up again while the first email may still be going out.
    await runHeldLetters({ ...d, now: () => Date.now() + 60_000 });
    expect(sent).toHaveLength(0);
    await runHeldLetters({ ...d, now: () => Date.now() + 2 * 3600_000 });
    expect(sent[0].subject).toBe("Your message to Sen. Brian Schatz was delivered");
    expect(await heldRow(a.submissionId)).toBeNull();
  });

  it("ignores a resend whose claim is stale", async () => {
    const a = await holdOne();
    const { d, seen } = deps({ answer: () => json({ status: "success" }) });
    await processResend(d, { kind: "resend", submissionId: a.submissionId, claim: "not-the-claim" });
    expect(seen).toHaveLength(0);
    expect(await heldRow(a.submissionId)).toMatchObject({ state: "waiting" });
  });

  it("gives up after 14 days: emails how to reach the office and deletes the details", async () => {
    const a = await holdOne();
    const { d, sent } = deps();
    const r = await runHeldLetters({ ...d, now: () => Date.now() + 15 * 86400_000 });
    expect(r.gaveUp).toBe(1);
    expect(await heldRow(a.submissionId)).toBeNull();
    expect((await status(a.submissionId))!.delivery_status).toBe("error");
    expect(sent[0].subject).toBe("We couldn't deliver your message to Sen. Brian Schatz");
    expect(sent[0].text).toContain("202-224-3934");
    expect(sent[0].text).toContain("https://www.schatz.senate.gov/contact");
  });

  it("gives up at once if the office loses its contact form", async () => {
    const out = await sendMessages(req([{ ...schatz, bioguideId: "Z000002" }]), {
      db,
      relay,
      defaultCampaignTag: "d",
      hold: { secret: HOLD_SECRET },
      fetchImpl: fakeRelay(() => json({ status: "error", message: FORM_ERROR })),
    });
    await db.prepare("UPDATE held_letters SET bioguide_id = 'Z000001' WHERE submission_id = ?").bind(out[0].submissionId).run();
    const { d, sent, queued } = deps();
    const r = await runHeldLetters(d);
    expect(r.gaveUp).toBe(1);
    expect(queued).toHaveLength(0);
    expect(sent[0].text).toContain("no longer has a contact form");
  });

  it("lets the sender cancel a waiting letter, and marks it cancelled and private", async () => {
    const a = await holdOne();
    await db.prepare("UPDATE message_submissions SET is_public = 1, public_signature = 'Jo, HI', moderation_status = 'pending', user_id = 'u2' WHERE id = ?").bind(a.submissionId).run();
    expect(await cancelHeld(db, a.submissionId)).toBe("cancelled");
    expect(await heldRow(a.submissionId)).toBeNull();
    const m = await db.prepare("SELECT is_public, public_signature, delivery_error FROM message_submissions WHERE id = ?").bind(a.submissionId).first<any>();
    expect(m).toMatchObject({ is_public: 0, public_signature: null });
    expect(m.delivery_error).toMatch(/^cancelled_by_sender: An error/);
    expect(await cancelHeld(db, a.submissionId)).toBe("gone");
    expect((await messageHistory(db, "u2")).results[0].recipients).toBe("Sen. Brian Schatz (not sent: you cancelled it)");
    // One queued but not started yet can still be stopped, and its queue message then does nothing.
    const b = await holdOne("b@example.com");
    const { d, queued, seen } = deps();
    await retryOfficeNow(d, "S001194");
    expect(await cancelHeld(db, b.submissionId)).toBe("cancelled");
    await processResend(d, queued[0].body);
    expect(seen).toHaveLength(0);
    // One being sent right now can't.
    const c = await holdOne("c@example.com");
    await db.prepare("UPDATE held_letters SET state = 'sending', claim = 'x' WHERE submission_id = ?").bind(c.submissionId).run();
    expect(await cancelHeld(db, c.submissionId)).toBe("sending");
  });

  it("shows a held letter as waiting in the account history", async () => {
    const a = await holdOne();
    await db.prepare("UPDATE message_submissions SET user_id = 'u1' WHERE id = ?").bind(a.submissionId).run();
    const h = await messageHistory(db, "u1");
    expect(h.results[0].recipients).toBe("Sen. Brian Schatz (waiting for a form fix)");
  });
});

describe("emails", () => {
  it("say when it was written, and give a fallback when we don't know the office", () => {
    const e = deliveredEmail("a@example.com", "Sen. Brian Schatz", "2026-12-13T18:00:00Z");
    expect(e.text).toContain("December 13");
    expect(e.html).toContain("Sen. Brian Schatz");
    expect(gaveUpEmail("a@example.com", "Sen. X", "2026-12-13T06:00:00Z", null, "expired").text).toContain("(202) 224-3121");
    const site = gaveUpEmail("a@example.com", "Sen. X", "2026-12-13T06:00:00Z", { name: "Sen. X", phone: null, contactUrl: null, website: "https://x.senate.gov" }, "expired");
    // A homepage isn't called a contact form.
    expect(site.text).toContain("website, https://x.senate.gov");
    expect(site.text).not.toContain("contact form yourself");
  });

  it("seals values so only the same secret, purpose and binding open them", async () => {
    const s = await sealValue("k".repeat(32), "p", { a: 1 }, "id1");
    expect(await openValue(s.length ? "k".repeat(32) : "", "p", s, "id1")).toEqual({ a: 1 });
    expect(await openValue("k".repeat(32), "q", s, "id1")).toBeNull();
    expect(await openValue("k".repeat(32), "p", `${s.slice(0, -2)}AA`, "id1")).toBeNull();
  });
});

const unreachable = (code: string) => json({ error: "upstream_unreachable", code }, 502);
const down = () => json({}, 500);

async function queueLetter(office = hirono, answer = down, test = false) {
  const jobs: QueuedDelivery[] = [];
  const input = req([office]);
  if (test) input.subject = "TEST - please ignore";
  const consumer = { db, relay, hold: { secret: HOLD_SECRET }, fetchImpl: fakeRelay(answer) };
  const [out] = await sendMessages(input, {
    ...consumer, defaultCampaignTag: "d", queue: { send: async job => void jobs.push(job) },
  });
  expect(out.status).toBe("queued");
  return { consumer, job: jobs[0], id: out.submissionId };
}

describe("delivery outages", () => {
  it.each([
    ["success", null, { status: "success" }],
    ["queued_an", `an_assumed: ${FORM_ERROR}`, { status: "error", message: FORM_ERROR }],
    ["error", "submitted_unconfirmed", { status: "error", message: "submitted_unconfirmed" }],
  ] as const)("stops a hold when an overlapping delivery reports %s (%s)", async (delivery_status, delivery_error, answer) => {
    const office = delivery_status === "queued_an" ? { ...hirono, bioguideId: "B001243" } : hirono;
    const { consumer, job, id } = await queueLetter(office);
    let held;
    const fetchImpl = fakeRelay(async () => {
      await processQueuedDelivery(consumer, job, MAX_QUEUE_ATTEMPTS);
      held = (await heldRow(id))?.state;
      return json(answer);
    });
    await processQueuedDelivery({ ...consumer, fetchImpl }, job, 1);
    expect(held).toBe("waiting");
    expect(await status(id)).toEqual({ delivery_status, delivery_error });
    expect(await retryOfficeNow(deps().d, office.bioguideId)).toBe("none");
    if (delivery_status === "queued_an") expect(await heldRow(id)).toMatchObject({ state: "watching" });
    else expect(await heldRow(id)).toBeNull();
  });

  it("doesn't restore a hold deleted with the account when both deliveries fail alike", async () => {
    const { consumer, job, id } = await queueLetter();
    await db.prepare("UPDATE message_submissions SET user_id = ? WHERE id = ?").bind(id, id).run();
    let held;
    const fetchImpl = fakeRelay(async () => {
      await processQueuedDelivery(consumer, job, MAX_QUEUE_ATTEMPTS);
      held = (await heldRow(id))?.state;
      await deleteAccount(db, id);
      return down();
    });
    await processQueuedDelivery({ ...consumer, fetchImpl }, job, MAX_QUEUE_ATTEMPTS);
    expect(held).toBe("waiting");
    expect((await status(id))?.delivery_error).toBe("Relay returned 500");
    expect((await heldRow(id))?.state).toBeUndefined();
  });

  it("doesn't send or hold a letter still in the queue when the account is deleted", async () => {
    const { consumer, job, id } = await queueLetter();
    await db.prepare("UPDATE message_submissions SET user_id = ? WHERE id = ?").bind(id, id).run();
    await deleteAccount(db, id);
    let calls = 0;
    const fetchImpl = fakeRelay(() => (calls++, down()));
    expect(await processQueuedDelivery({ ...consumer, fetchImpl }, job, MAX_QUEUE_ATTEMPTS)).toBe("done");
    expect(calls).toBe(0);
    expect(await heldRow(id)).toBeNull();
  });

  it("records a letter that went out while its account was being deleted", async () => {
    const { consumer, job, id } = await queueLetter();
    await db.prepare("UPDATE message_submissions SET user_id = ? WHERE id = ?").bind(id, id).run();
    const fetchImpl = fakeRelay(async () => {
      await deleteAccount(db, id);
      return json({ status: "success" });
    });
    await processQueuedDelivery({ ...consumer, fetchImpl }, job, 1);
    expect(await status(id)).toEqual({ delivery_status: "success", delivery_error: null });
  });

  it("doesn't run the job again after an answer we can't read, even if it couldn't be recorded", async () => {
    const { consumer, job } = await queueLetter();
    const broken = new Proxy(db, {
      get: (d, k) => k === "prepare" ? (sql: string) => {
        if (sql.trim().startsWith("UPDATE")) throw new Error("D1 down");
        return d.prepare(sql);
      } : (d as any)[k].bind(d),
    });
    const fetchImpl = fakeRelay(() => new Response('{"status":"success"'));
    expect(await processQueuedDelivery({ ...consumer, db: broken, fetchImpl }, job, 1)).toBe("done");
  });

  it("runs the job again after a CAPTCHA that couldn't be recorded", async () => {
    const { consumer, job } = await queueLetter();
    const broken = new Proxy(db, {
      get: (d, k) => k === "prepare" ? (sql: string) => {
        if (sql.trim().startsWith("UPDATE")) throw new Error("D1 down");
        return d.prepare(sql);
      } : (d as any)[k].bind(d),
    });
    const fetchImpl = fakeRelay(() => json({ status: "captcha_needed", url: "https://captcha/image", uid: "abc" }));
    await expect(processQueuedDelivery({ ...consumer, db: broken, fetchImpl }, job, 1)).rejects.toThrow();
  });

  it("never resends a held letter after an answer we can't read", async () => {
    const { consumer, job, id } = await queueLetter();
    await processQueuedDelivery(consumer, job, MAX_QUEUE_ATTEMPTS);
    const { d, queued, seen } = deps({ answer: () => new Response('{"status":"success"') });
    await retryOfficeNow(d, job.potc.bio_id);
    await processResend(d, queued[0].body);
    expect(seen).toHaveLength(1);
    expect(await status(id)).toEqual({ delivery_status: "error", delivery_error: "submitted_unconfirmed" });
    expect(await heldRow(id)).toBeNull();
  });

  it("runs the job again when a failed letter couldn't be put on hold", async () => {
    const { consumer, job, id } = await queueLetter();
    const broken = new Proxy(db, {
      get: (d, k) => k === "batch" ? async () => { throw new Error("D1 down"); } : (d as any)[k].bind(d),
    });
    await expect(processQueuedDelivery({ ...consumer, db: broken }, job, MAX_QUEUE_ATTEMPTS)).rejects.toThrow();
    expect((await status(id))?.delivery_status).toBe("queued");
    await processQueuedDelivery(consumer, job, MAX_QUEUE_ATTEMPTS + 1);
    expect((await heldRow(id))?.state).toBe("waiting");
  });

  it("releases the rest of a reCAPTCHA office's letters after one is handed over", async () => {
    const office = { ...hirono, bioguideId: "B001243" };
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const { consumer, job, id } = await queueLetter(office);
      await processQueuedDelivery(consumer, job, MAX_QUEUE_ATTEMPTS);
      ids.push(id);
    }
    const { d, queued } = deps({ answer: () => json({ status: "error", message: FORM_ERROR }) });
    expect(await retryOfficeNow(d, office.bioguideId)).toBe("queued");
    await processResend(d, queued[0].body);
    expect(queued.map(q => q.body.submissionId).sort()).toEqual(ids.sort());
  });

  it("keeps the letter after the last 500, then releases the office only on success", async () => {
    const { job, consumer, id } = await queueLetter();
    expect(await processQueuedDelivery(consumer, job, 1)).toBe("retry");
    expect(await heldRow(id)).toBeNull();
    expect(await processQueuedDelivery(consumer, job, MAX_QUEUE_ATTEMPTS)).toBe("done");
    expect(await status(id)).toEqual({ delivery_status: "error", delivery_error: "Relay returned 500" });
    const row = await heldRow(id);
    expect(row?.state).toBe("waiting");
    const start = Date.parse(row.created_at);
    expect(Date.parse(row.expires_at) - start).toBe(14 * 86400_000);
    expect(Date.parse(row.next_try_at) - start).toBe(6 * 3600_000);
    const other = await queueLetter();
    await processQueuedDelivery(consumer, other.job, MAX_QUEUE_ATTEMPTS);
    const { d, queued, seen, sent } = deps({ answer: () => json({ status: "success" }), now: () => start + 7 * 3600_000 });
    await runHeldLetters(d);
    expect(queued.map(q => q.body.submissionId)).toEqual([id]);
    await processResend({ ...d, send: async () => { throw new Error(); } }, queued[0].body);
    expect(queued.map(q => q.body.submissionId)).toEqual([id, other.id]);
    expect((await status(id))?.delivery_status).toBe("success");
    await runHeldLetters({ ...d, now: () => start + 9 * 3600_000 });
    expect(seen).toHaveLength(1);
    expect(sent[0].text).toMatch(/delivery service was down/i);
    expect(sent[0].html).not.toMatch(/contact form|works again/);
    expect(await heldRow(id)).toBeNull();
  });

  it.each([500, 502, 503])("counts a %i on a held resend and backs off for the office", async code => {
    const { submissionId } = await holdOne();
    await holdOne();
    const { d, queued } = deps({ answer: () => new Response(null, { status: code }) });
    let now = Date.now() + 7 * 3600_000;
    for (const hours of [12, 24]) {
      await runHeldLetters({ ...d, now: () => now });
      await processResend({ ...d, now: () => now }, queued.shift()!.body);
      const rows = (await db.prepare("SELECT next_try_at FROM held_letters").all()).results;
      expect(rows.map(r => Date.parse(String(r.next_try_at)) - now)).toEqual([hours * 3600_000, hours * 3600_000]);
      now += hours * 3600_000;
    }
    expect((await heldRow(submissionId)).attempts).toBe(1);
  });

  it.each(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "530"])("retries hourly when Phantom wasn't reached (%s)", async code => {
    const answer = () => code === "530" ? json({}, 530) : unreachable(code);
    const { consumer, job, id } = await queueLetter(hirono, answer);
    await processQueuedDelivery(consumer, job, MAX_QUEUE_ATTEMPTS);
    const now = Date.now() + 7 * 3600_000;
    const { d, queued } = deps({ answer, now: () => now });
    await runHeldLetters(d);
    expect(queued).toHaveLength(1);
    await processResend(d, queued[0].body);
    expect(await heldRow(id)).toMatchObject({ state: "waiting", attempts: 0, next_try_at: new Date(now + 3600_000).toISOString() });
  });

  it("retires an outage hold if the form fails before the office joins the reCAPTCHA list", async () => {
    const { consumer, job, id } = await queueLetter();
    await processQueuedDelivery(consumer, job, MAX_QUEUE_ATTEMPTS);
    const { d, queued, sent, seen } = deps({ answer: () => json({ status: "error", message: FORM_ERROR + " extra" }) });
    await retryOfficeNow(d, hirono.bioguideId);
    await processResend(d, queued[0].body);
    expect((await status(id))?.delivery_error).toBe(FORM_ERROR);
    RECAPTCHA_OFFICES.push(hirono.bioguideId);
    try {
      await runHeldLetters(d);
    } finally {
      RECAPTCHA_OFFICES.pop();
    }
    expect((await status(id))?.delivery_status).toBe("queued_an");
    expect(await heldRow(id)).toMatchObject({ state: "watching" });
    expect(seen.filter(x => x.bio_id)).toHaveLength(1);
    expect(sent[0].text).toMatch(/delivery service was down/i);
    expect(sent[0].text).toContain("Action Network");
  });

  it("sends a reCAPTCHA office's outage hold and stops only after Phantom's handoff", async () => {
    const office = { ...hirono, bioguideId: "B001243" };
    const { consumer, job, id } = await queueLetter(office);
    await processQueuedDelivery(consumer, job, MAX_QUEUE_ATTEMPTS);
    const { d, seen, queued, sent } = deps({ answer: () => json({ status: "error", message: FORM_ERROR + " extra" }) });
    await runHeldLetters(d);
    expect(sent).toHaveLength(0);
    expect(await retryOfficeNow(d, office.bioguideId)).toBe("queued");
    await runHeldLetters(d);
    await processResend(d, queued[0].body);
    await processResend(d, queued[0].body);
    expect(seen).toHaveLength(1);
    expect(await status(id)).toEqual({ delivery_status: "queued_an", delivery_error: `an_assumed: ${FORM_ERROR}` });
    expect(await heldRow(id)).toMatchObject({ state: "watching" });
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toMatch(/delivery service was down/i);
    expect(sent[0].text).toContain("Action Network");
    expect(sent[0].text).not.toMatch(/contact form|was delivered/);
  });

  it("emails other ways to reach the office after 14 days without blaming the form", async () => {
    const { consumer, job, id } = await queueLetter();
    await processQueuedDelivery(consumer, job, MAX_QUEUE_ATTEMPTS);
    const { d, sent } = deps({ now: () => Date.now() + 14 * 86400_000 });
    expect((await runHeldLetters(d)).gaveUp).toBe(1);
    expect(sent[0].text).toMatch(/delivery service was down/i);
    expect(sent[0].text).toMatch(/14 days/);
    expect(sent[0].text).not.toMatch(/through the office's contact form/);
    expect(await heldRow(id)).toBeNull();
  });

  it("ends a timed-out resend without releasing another letter", async () => {
    const { consumer, job, id } = await queueLetter();
    await processQueuedDelivery(consumer, job, MAX_QUEUE_ATTEMPTS);
    const other = await queueLetter();
    await processQueuedDelivery(consumer, other.job, MAX_QUEUE_ATTEMPTS);
    const { d, queued, sent } = deps({ answer: () => unreachable("TIMEOUT") });
    await retryOfficeNow(d, hirono.bioguideId);
    await processResend(d, queued[0].body);
    expect((await status(id))?.delivery_error).toBe("submitted_unconfirmed");
    expect(await heldRow(id)).toBeNull();
    expect(queued).toHaveLength(1);
    expect(sent[0].text).toMatch(/delivery service was down/i);
    expect(sent[0].text).not.toContain("form wasn't working");
    expect(sent[0].text).toContain("We won't try again");
  });

  it("doesn't hold a late 500 after another copy of the job recorded a final rejection", async () => {
    const { consumer, job, id } = await queueLetter();
    const fetchImpl = fakeRelay(async () => {
      await processQueuedDelivery({ ...consumer, fetchImpl: fakeRelay(() => json({}, 400)) }, job, MAX_QUEUE_ATTEMPTS);
      return down();
    });
    await processQueuedDelivery({ ...consumer, fetchImpl }, job, MAX_QUEUE_ATTEMPTS);
    expect((await status(id))?.delivery_error).toBe("HTTP 400");
    expect((await heldRow(id))?.state).toBeUndefined();
  });

  it("excludes tests, no-form offices, bad requests and configuration errors", async () => {
    const { consumer, job } = await queueLetter(hirono, down, true);
    await processQueuedDelivery(consumer, job, MAX_QUEUE_ATTEMPTS);
    const listed = await queueLetter({ ...hirono, bioguideId: "Z000001" });
    await processQueuedDelivery(consumer, listed.job, MAX_QUEUE_ATTEMPTS);
    expect((await status(listed.id))?.delivery_error).toBe("no_contact_form");
    for (const last of [{ relay: {} }, { fetchImpl: fakeRelay(() => json({ message: "Relay returned 500" }, 401)) }]) {
      const next = await queueLetter();
      expect(await processQueuedDelivery({ ...consumer, ...last }, next.job, MAX_QUEUE_ATTEMPTS)).toBe("done");
    }
    expect(await db.prepare("SELECT count(*) FROM held_letters").first("count(*)")).toBe(0);
  });
});
