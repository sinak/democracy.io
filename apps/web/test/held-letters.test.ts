// Letters an office's broken form rejected are kept, sent again once it works, and
// their senders emailed (Sina, 2026-12-13). Real local D1; only the relay is faked.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@dio/core", async (orig) => {
  const core = await orig<typeof import("@dio/core")>();
  return { ...core, noFormOffice: (id: string) => (id === "Z000001" ? { bioguide: "Z000001", name: "Sen. Test", reason: "no_form" as const, since: "2026-12-12" } : undefined) };
});
import { verifyRelayRequest } from "@dio/core";
import { formatPhone, processQueuedDelivery, sendMessages, type QueuedDelivery, type SendRequest } from "../app/lib/send.server";
import {
  cancelHeld,
  deliveredEmail,
  gaveUpEmail,
  heldIds,
  holdable,
  processResend,
  retryOfficeNow,
  runHeldLetters,
  type HeldDeps,
  type OutgoingEmail,
  type QueuedResend,
} from "../app/lib/held-letters.server";
import { messageHistory } from "../app/lib/account.server";
import { openValue, sealValue } from "../app/lib/crypto.server";
import { freshDb } from "./helpers/d1";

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
const schatz = { bioguideId: "S001194", recipientName: "Sen. Brian Schatz", greeting: "Dear Senator Schatz,", topic: "Environment" };
const hirono = { bioguideId: "H001042", recipientName: "Sen. Mazie Hirono", greeting: "Dear Senator Hirono,", topic: "Environment" };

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
    office: async () => ({ name: "Sen. Brian Schatz", phone: "202-224-3934", contactUrl: "https://www.schatz.senate.gov/contact" }),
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

describe("holding letters a broken form rejected", () => {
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
    expect(await heldIds(db, [s.submissionId, out[1].submissionId])).toEqual(new Set([s.submissionId]));
  });

  it("doesn't hold without a secret, for offices with no form, or for CAPTCHAs nobody can solve", async () => {
    const out = await sendMessages(req([schatz]), { db, relay, defaultCampaignTag: "d", fetchImpl: fakeRelay(() => json({ status: "error", message: FORM_ERROR })) });
    expect(out[0].status).toBe("error");
    expect(await heldRow(out[0].submissionId)).toBeNull();
    expect(holdable("Z000001", FORM_ERROR)).toBe(false);
    expect(holdable("S001194", "captcha_after_retry")).toBe(false);
    expect(holdable("S001194", "no_contact_form")).toBe(false);
    expect(holdable("S001194", FORM_ERROR)).toBe(true);
    expect(holdable("S001194", "Relay returned 502")).toBe(true);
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
  it("waits until a try is due, then queues one letter per office", async () => {
    const a = await holdOne("a@example.com");
    const b = await holdOne("b@example.com");
    const { d, queued } = deps();
    expect((await runHeldLetters(d)).probed).toEqual([]);
    const later = Date.now() + 7 * 3600_000;
    const r = await runHeldLetters({ ...d, now: () => later });
    expect(r.probed).toEqual(["S001194"]);
    expect(queued.map((q) => q.body.submissionId)).toEqual([a.submissionId]);
    expect(await heldRow(a.submissionId)).toMatchObject({ state: "sending" });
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
    await retryOfficeNow(d, "S001194");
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
    // The rest of the office's letters are queued right away.
    expect(queued.map((q) => q.body.submissionId)).toEqual([a.submissionId, b.submissionId]);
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
    expect(Date.parse(row.next_try_at) - Date.now()).toBeGreaterThan(11 * 3600_000);
    expect(sent).toHaveLength(0);
    expect((await status(a.submissionId))!.delivery_status).toBe("error");

    const down = deps({ answer: () => new Response("bad gateway", { status: 502 }) });
    await retryOfficeNow(down.d, "S001194");
    await processResend(down.d, down.queued[0].body);
    row = await heldRow(a.submissionId);
    expect(row.attempts).toBe(1);
    expect(Date.parse(row.next_try_at) - Date.now()).toBeLessThan(3600_000 + 60_000);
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

  it("lets the sender cancel a waiting letter", async () => {
    const a = await holdOne();
    expect(await cancelHeld(db, a.submissionId)).toBe(true);
    expect(await heldRow(a.submissionId)).toBeNull();
    expect(await cancelHeld(db, a.submissionId)).toBe(false);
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
    const e = deliveredEmail("a@example.com", "Sen. Brian Schatz", "2026-12-13T06:00:00Z");
    expect(e.text).toContain("December 13");
    expect(e.html).toContain("Sen. Brian Schatz");
    expect(gaveUpEmail("a@example.com", "Sen. X", "2026-12-13T06:00:00Z", null, "expired").text).toContain("(202) 224-3121");
  });

  it("seals values so only the same secret, purpose and binding open them", async () => {
    const s = await sealValue("k".repeat(32), "p", { a: 1 }, "id1");
    expect(await openValue(s.length ? "k".repeat(32) : "", "p", s, "id1")).toEqual({ a: 1 });
    expect(await openValue("k".repeat(32), "q", s, "id1")).toBeNull();
    expect(await openValue("k".repeat(32), "p", `${s.slice(0, -2)}AA`, "id1")).toBeNull();
  });
});
