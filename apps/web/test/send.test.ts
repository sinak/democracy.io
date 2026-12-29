import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// A made-up office on the no-contact-form list, independent of the real list.
vi.mock("@dio/core", async (orig) => {
  const core = await orig<typeof import("@dio/core")>();
  return { ...core, noFormOffice: (id: string) => (id === "Z000001" ? { bioguide: "Z000001", name: "Sen. Test", reason: "no_form" as const, since: "2026-12-12" } : undefined) };
});
import { verifyRelayRequest } from "@dio/core";
import { processQueuedDelivery, sendMessages, solveCaptcha, validateSend, formatPhone, type QueuedDelivery, type SendRequest } from "../app/lib/send.server";
import { freshDb } from "./helpers/d1";

const SECRET = "x".repeat(40);
// Phantom hands this office's letters to Action Network's batches.
const HANDOFF = "B001243";
let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(() => dispose());

// A fake relay that checks signatures like the real one and answers per office.
function fakeRelay(answers: Record<string, () => Response | Promise<Response>>, seen: Array<{ path: string; body: any }> = []) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = String(init?.body);
    const h = init?.headers as Record<string, string>;
    const ok = await verifyRelayRequest(SECRET, "POST", url.pathname, body, h["x-dio-timestamp"], h["x-dio-signature"]);
    if (!ok.ok) return new Response("{}", { status: 401 });
    const parsed = JSON.parse(body);
    seen.push({ path: url.pathname, body: parsed });
    const key = url.pathname === "/fill-out-captcha" ? `captcha:${parsed.answer}` : parsed.bio_id;
    return answers[key]();
  }) as typeof fetch;
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

const base: SendRequest = {
  address: {
    address: "1 Main St, Laguna Hills CA 92653",
    district: "40",
    state: "CA",
    county: "Orange",
    components: { primaryNumber: "1", streetName: "Main", streetSuffix: "St", cityName: "Laguna Hills", stateAbbreviation: "CA", zipcode: "92653" },
  },
  sender: { namePrefix: "Ms.", firstName: "Jo", lastName: "Rivera", email: "jo@example.com", ...formatPhone("949 555 0100") },
  subject: "Fund school counselors",
  message: "Our schools need more counselors. Please support the bill.",
  recipients: [
    { bioguideId: "S001150", chamber: "senate" as const, recipientName: "Sen. Adam Schiff", greeting: "Dear Senator Schiff,", topic: "Education" },
    { bioguideId: "K000397", chamber: "house" as const, recipientName: "Rep. Young Kim", greeting: "Dear Representative Kim," },
    { bioguideId: "P000145", chamber: "senate" as const, recipientName: "Sen. Alex Padilla", greeting: "Dear Senator Padilla," },
  ],
  endpoint: "/write",
};

describe("sendMessages", () => {
  it("delivers, asks for CAPTCHAs, queues when the relay is down, and records each office", async ({ onTestFinished }) => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2027-01-02T10:00:00Z") });
    onTestFinished(() => { vi.useRealTimers(); });
    const successAt = (at: string) => () => {
      vi.setSystemTime(Date.parse(at));
      return json({ status: "success" });
    };
    const deliveredAt = (id: string) => db.prepare("SELECT delivered_at FROM message_submissions WHERE id = ?").bind(id).first("delivered_at");
    const queued: QueuedDelivery[] = [];
    const seen: Array<{ path: string; body: any }> = [];
    const fetchImpl = fakeRelay(
      {
        S001150: successAt("2027-01-02T10:00:05Z"),
        K000397: () => json({ status: "captcha_needed", url: "https://captcha/img.png", uid: "uid-1" }),
        P000145: () => new Response("bad gateway", { status: 502 }),
      },
      seen,
    );
    const out = await sendMessages(base, {
      db,
      relay: { url: "http://relay.test", secret: SECRET },
      queue: { send: async (b) => void queued.push(b) },
      defaultCampaignTag: "democracy.io",
      fetchImpl,
    });
    expect(out.map((o) => [o.bioguideId, o.status])).toEqual([
      ["S001150", "success"],
      ["K000397", "captcha_needed"],
      ["P000145", "queued"],
    ]);
    const schiff = seen.find((s) => s.body.bio_id === "S001150")!.body;
    expect(schiff.fields.$MESSAGE).toBe("Dear Senator Schiff,\n\nOur schools need more counselors. Please support the bill.\n\nSincerely,\nJo Rivera\nLaguna Hills, CA");
    // We keep the letter without the signature: no full name or city in what's stored.
    const stored = await db.prepare("SELECT message_body FROM message_submissions WHERE bioguide_id = 'S001150'").first<{ message_body: string }>();
    expect(stored?.message_body).toBe("Dear Senator Schiff,\n\nOur schools need more counselors. Please support the bill.");
    expect(schiff.fields.$TOPIC).toBe("Education");
    expect(schiff.fields.$PHONE).toBe("949-555-0100");
    expect(schiff.campaign_tag).toMatch(/^democracy\.io-[0-9a-f]{32}$/);
    expect(queued).toHaveLength(1);

    const rows = await db.prepare("SELECT bioguide_id, delivery_status, is_public, public_signature FROM message_submissions ORDER BY bioguide_id").all();
    expect(rows.results.map((r: any) => [r.bioguide_id, r.delivery_status, r.is_public, r.public_signature])).toEqual([
      ["K000397", "captcha_needed", 0, null],
      ["P000145", "queued", 0, null],
      ["S001150", "success", 0, null],
    ]);

    expect(await deliveredAt(out[0].submissionId)).toBe("2027-01-02T10:00:05.000Z");
    expect(await deliveredAt(out[1].submissionId)).toBeNull();
    expect(await deliveredAt(out[2].submissionId)).toBeNull();

    // Solving the CAPTCHA: a wrong answer gets a new image, a right one delivers.
    const captchaFetch = fakeRelay({
      "captcha:wrong": () => json({ status: "captcha_needed", url: "https://captcha/2.png", uid: "uid-2" }),
      "captcha:right": successAt("2027-01-02T10:01:00Z"),
    });
    const kim = out[1].submissionId;
    expect((await solveCaptcha({ db, relay: { url: "http://relay.test", secret: SECRET }, fetchImpl: captchaFetch }, kim, "wrong")).status).toBe("captcha_needed");
    expect((await solveCaptcha({ db, relay: { url: "http://relay.test", secret: SECRET }, fetchImpl: captchaFetch }, kim, "right")).status).toBe("success");
    expect((await solveCaptcha({ db, relay: { url: "http://relay.test", secret: SECRET }, fetchImpl: captchaFetch }, kim, "right")).status).toBe("error");

    expect(await deliveredAt(out[1].submissionId)).toBe("2027-01-02T10:01:00.000Z");

    // The queue retries while the relay is down, then records the outcome.
    const down = fakeRelay({ P000145: () => new Response("", { status: 503 }) });
    const up = fakeRelay({ P000145: successAt("2027-01-02T10:02:00Z") });
    const relay = { url: "http://relay.test", secret: SECRET };
    expect(await processQueuedDelivery({ db, relay, fetchImpl: down }, queued[0], 1)).toBe("retry");
    expect(await processQueuedDelivery({ db, relay, fetchImpl: up }, queued[0], 2)).toBe("done");
    const p = await db.prepare("SELECT delivery_status FROM message_submissions WHERE id = ?").bind(queued[0].submissionId).first<{ delivery_status: string }>();
    expect(p?.delivery_status).toBe("success");
    expect(await deliveredAt(queued[0].submissionId)).toBe("2027-01-02T10:02:00.000Z");
    // Queue messages can arrive twice; a delivered message is never sent again.
    const mustNotCall = (() => {
      throw new Error("relay called twice");
    }) as unknown as typeof fetch;
    expect(await processQueuedDelivery({ db, relay, fetchImpl: mustNotCall }, queued[0], 3)).toBe("done");
  });

  it("gives up after the last queue attempt and records an error", async () => {
    const job: QueuedDelivery = { kind: "deliver", submissionId: crypto.randomUUID(), potc: { bio_id: "X", fields: {}, campaign_tag: "t" } };
    await db
      .prepare("INSERT INTO message_submissions (id, batch_id, endpoint, bioguide_id, subject, message_body, subject_length, message_length, delivery_status) VALUES (?, 'b', 'e', 'X', 's', 'm', 1, 1, 'queued')")
      .bind(job.submissionId)
      .run();
    const down = fakeRelay({ X: () => new Response("", { status: 503 }) });
    expect(await processQueuedDelivery({ db, relay: { url: "http://relay.test", secret: SECRET }, fetchImpl: down }, job, 8)).toBe("done");
    const row = await db.prepare("SELECT delivery_status, delivered_at FROM message_submissions WHERE id = ?").bind(job.submissionId).first();
    expect(row).toEqual({ delivery_status: "error", delivered_at: null });
  });

  it("never hands a queued message to Phantom once the office has no contact form", async () => {
    const job: QueuedDelivery = { kind: "deliver", submissionId: crypto.randomUUID(), potc: { bio_id: "Z000001", fields: {}, campaign_tag: "t" } };
    await db
      .prepare("INSERT INTO message_submissions (id, batch_id, endpoint, bioguide_id, subject, message_body, subject_length, message_length, delivery_status) VALUES (?, 'b', 'e', 'Z000001', 's', 'm', 1, 1, 'queued')")
      .bind(job.submissionId)
      .run();
    const mustNotCall = (async () => {
      throw new Error("relay called");
    }) as unknown as typeof fetch;
    expect(await processQueuedDelivery({ db, relay: { url: "http://relay.test", secret: SECRET }, fetchImpl: mustNotCall }, job, 1)).toBe("done");
    const row = await db.prepare("SELECT delivery_status, delivery_error FROM message_submissions WHERE id = ?").bind(job.submissionId).first();
    expect(row).toEqual({ delivery_status: "error", delivery_error: "no_contact_form" });
  });

  it("ends a CAPTCHA for an office that lost its contact form, without asking Phantom", async () => {
    const id = crypto.randomUUID();
    await db
      .prepare("INSERT INTO message_submissions (id, batch_id, endpoint, bioguide_id, subject, message_body, subject_length, message_length, delivery_status, delivery_uid) VALUES (?, 'b', 'e', 'Z000001', 's', 'm', 1, 1, 'captcha_needed', 'uid-1')")
      .bind(id)
      .run();
    const mustNotCall = (async () => {
      throw new Error("relay called");
    }) as unknown as typeof fetch;
    const res = await solveCaptcha({ db, relay: { url: "http://relay.test", secret: SECRET }, fetchImpl: mustNotCall }, id, "abc");
    expect(res.status).toBe("error");
    expect(res.transient).toBeUndefined();
    const row = await db.prepare("SELECT delivery_status, delivery_error FROM message_submissions WHERE id = ?").bind(id).first();
    expect(row).toEqual({ delivery_status: "error", delivery_error: "no_contact_form" });
  });

  it("stores a public signature only when the letter is public", async () => {
    const fetchImpl = fakeRelay({ S001150: () => json({ status: "success" }) });
    const [o] = await sendMessages(
      { ...base, recipients: [base.recipients[0]], isPublic: true, publicSignature: "Jo, California" },
      { db, relay: { url: "http://relay.test", secret: SECRET }, defaultCampaignTag: "d", fetchImpl },
    );
    const row = await db.prepare("SELECT is_public, public_signature, moderation_status FROM message_submissions WHERE id = ?").bind(o.submissionId).first();
    expect(row).toEqual({ is_public: 1, public_signature: "Jo, California", moderation_status: "pending" });
  });

  it("lengthens a very short subject for the House, which rejects it, and keeps the person's own words", async () => {
    const queued: QueuedDelivery[] = [];
    const seen: Array<{ path: string; body: any }> = [];
    const relay = { url: "http://relay.test", secret: SECRET };
    // The House's answer to a short subject is a bare "error"; a fake that behaves the same way.
    const house = (body: any) => ([...String(body.fields.$SUBJECT)].length < 6 ? json({ status: "error", message: "error" }) : json({ status: "success" }));
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return fakeRelay({ S001150: () => json({ status: "success" }), K000397: () => house(body), P000145: () => new Response("", { status: 502 }) }, seen)(input, init);
    }) as typeof fetch;
    const out = await sendMessages(
      { ...base, subject: " ICE ", recipients: [base.recipients[0], base.recipients[1], { ...base.recipients[2], chamber: "house" }] },
      { db, relay, queue: { send: async (b) => void queued.push(b) }, defaultCampaignTag: "d", fetchImpl },
    );
    expect(out.map((o) => o.status)).toEqual(["success", "success", "queued"]);
    const sent = (id: string) => seen.find((s) => s.body.bio_id === id)!.body.fields.$SUBJECT;
    expect(sent("S001150")).toBe("ICE");
    expect(sent("K000397")).toBe("Regarding ICE");
    // A delivery that waits in the queue carries the lengthened subject too.
    expect(queued[0].potc.fields.$SUBJECT).toBe("Regarding ICE");
    const rows = await db
      .prepare(`SELECT subject, subject_length FROM message_submissions WHERE id IN (${out.map(() => "?").join(",")})`)
      .bind(...out.map((o) => o.submissionId))
      .all();
    expect(rows.results).toEqual([1, 2, 3].map(() => ({ subject: "ICE", subject_length: 3 })));

    // Six characters is enough: sent as written.
    seen.length = 0;
    await sendMessages({ ...base, subject: "Tariff", recipients: [base.recipients[1]] }, { db, relay, defaultCampaignTag: "d", fetchImpl });
    expect(sent("K000397")).toBe("Tariff");
  });
});

describe("failures during a send", () => {
  const relay = { url: "http://relay.test", secret: SECRET };

  it("retries two failed writes without contacting the office again", async () => {
    // SQLite counts the trigger's insert in total_changes() even after ABORT rolls it back.
    await db.prepare("CREATE TABLE attempts (id TEXT)").run();
    const before = await db.prepare("SELECT total_changes() AS n").first<number>("n");
    await db.prepare(`CREATE TRIGGER reject_twice BEFORE INSERT ON message_submissions WHEN total_changes() < ${before! + 2}
      BEGIN INSERT INTO attempts VALUES (NEW.id); SELECT RAISE(ABORT, 'temporary failure'); END`).run();
    const seen: Array<{ path: string; body: unknown }> = [];
    try {
      const [out] = await sendMessages({ ...base, recipients: [base.recipients[0]] }, {
        db, relay, defaultCampaignTag: "d", fetchImpl: fakeRelay({ S001150: () => json({ status: "success" }) }, seen),
      });
      expect(seen).toHaveLength(1);
      expect(out.status).toBe("success");
      expect(out.unsaved).toBeUndefined();
      expect(await db.prepare("SELECT delivery_status FROM message_submissions WHERE id = ?").bind(out.submissionId).first())
        .toEqual({ delivery_status: "success" });
    } finally {
      await db.prepare("DROP TRIGGER reject_twice").run();
      await db.prepare("DROP TABLE attempts").run();
    }
  });

  it("keeps a CAPTCHA usable if the submission ID was already saved", async () => {
    // Put the row in place just before the insert, as if the first write's reply was lost.
    await db.prepare(`CREATE TRIGGER already_saved BEFORE INSERT ON message_submissions WHEN NEW.endpoint = '/write'
      BEGIN
        INSERT INTO message_submissions (id, batch_id, endpoint, bioguide_id, subject, message_body, subject_length,
          message_length, delivery_status, delivery_uid)
        VALUES (NEW.id, NEW.batch_id, 'prior', NEW.bioguide_id, NEW.subject, NEW.message_body, NEW.subject_length,
          NEW.message_length, NEW.delivery_status, NEW.delivery_uid);
      END`).run();
    try {
      const fetchImpl = fakeRelay({
        S001150: () => json({ status: "captcha_needed", url: "https://captcha/image", uid: "abc" }),
        "captcha:right": () => json({ status: "success" }),
      });
      const [out] = await sendMessages({ ...base, recipients: [base.recipients[0]] }, { db, relay, defaultCampaignTag: "d", fetchImpl });
      expect(out.status).toBe("captcha_needed");
      expect((await solveCaptcha({ db, relay, fetchImpl }, out.submissionId, "right")).status).toBe("success");
    } finally {
      await db.prepare("DROP TRIGGER already_saved").run();
    }
  });

  it.each([
    ["success", () => json({ status: "success" }), "success"],
    ["queued_an", () => json({ status: "error", message: "An error has occurred while filling out the remote form" }), "queued_an"],
    ["queued", () => json({}, 503), "error"],
    ["held", () => json({ status: "error", message: "An error has occurred while filling out the remote form" }), "error"],
    ["captcha_needed", () => json({ status: "captcha_needed", url: "https://captcha/image", uid: "abc" }), "error"],
  ] as const)("returns the usable outcome when the %s write fails", async (status, reply, expected) => {
    await db.prepare(`CREATE TRIGGER reject_submission BEFORE INSERT ON message_submissions
      BEGIN SELECT RAISE(ABORT, 'private SQL detail'); END`).run();
    const seen: Array<{ path: string; body: unknown }> = [];
    const queued: QueuedDelivery[] = [];
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const bioguideId = status === "queued_an" ? HANDOFF : "S001150";
      const [out] = await sendMessages({ ...base, recipients: [{ ...base.recipients[0], bioguideId }] }, {
        db, relay, defaultCampaignTag: "d", hold: { secret: SECRET },
        queue: { send: async (job) => void queued.push(job) },
        fetchImpl: fakeRelay({ [bioguideId]: reply }, seen),
      });
      expect(seen).toHaveLength(1);
      expect(out.status).toBe(expected);
      expect(out.captchaUrl).toBeUndefined();
      expect(out.unsaved).toBe(true);
      // An untracked job could send twice, or fail without anyone hearing about it.
      expect(queued).toEqual([]);
      expect(await db.prepare("SELECT id FROM message_submissions WHERE id = ?").bind(out.submissionId).first()).toBeNull();
      expect(await db.prepare("SELECT submission_id FROM held_letters WHERE submission_id = ?").bind(out.submissionId).first()).toBeNull();
      expect(log.mock.calls).toEqual([[expect.any(String), bioguideId, "Error"]]);
      expect(JSON.stringify(log.mock.calls)).not.toContain("private SQL detail");
    } finally {
      log.mockRestore();
      await db.prepare("DROP TRIGGER reject_submission").run();
    }
  });

  it("saves a letter before queueing it, so a repeated job can't send it twice", async () => {
    let saved: unknown;
    const jobs: QueuedDelivery[] = [];
    const [out] = await sendMessages({ ...base, recipients: [base.recipients[0]] }, {
      db, relay, defaultCampaignTag: "d", fetchImpl: fakeRelay({ S001150: () => json({}, 503) }),
      queue: { send: async (job) => {
        saved = await db.prepare("SELECT delivery_status FROM message_submissions WHERE id = ?").bind(job.submissionId).first("delivery_status");
        jobs.push(job);
      } },
    });
    expect(out.status).toBe("queued");
    expect(saved).toBe("queued");
    const seen: Array<{ path: string; body: unknown }> = [];
    const deps = { db, relay, fetchImpl: fakeRelay({ S001150: () => json({ status: "success" }) }, seen) };
    await processQueuedDelivery(deps, jobs[0], 1);
    await processQueuedDelivery(deps, jobs[0], 2);
    expect(seen).toHaveLength(1);
    // A job whose record is missing can't be told apart from one that already went.
    await processQueuedDelivery(deps, { ...jobs[0], submissionId: crypto.randomUUID() }, 1);
    expect(seen).toHaveLength(1);
  });

  it("shows the CAPTCHA answer's result when it can't be saved", async () => {
    const send = async () => (await sendMessages({ ...base, recipients: [base.recipients[0]] }, {
      db, relay, defaultCampaignTag: "d", fetchImpl: fakeRelay({ S001150: () => json({ status: "captcha_needed", url: "https://captcha/1", uid: "one" }) }),
    }))[0].submissionId;
    const fetchImpl = fakeRelay({
      "captcha:right": () => json({ status: "success" }),
      "captcha:wrong": () => json({ status: "captcha_needed", url: "https://captcha/2", uid: "two" }),
    });
    const [first, second] = [await send(), await send()];
    await db.prepare("CREATE TRIGGER reject_update BEFORE UPDATE ON message_submissions BEGIN SELECT RAISE(ABORT, 'write failed'); END").run();
    try {
      expect((await solveCaptcha({ db, relay, fetchImpl }, first, "right")).status).toBe("success");
      // The new image can't be answered without its saved ID.
      expect((await solveCaptcha({ db, relay, fetchImpl }, second, "wrong")).status).toBe("error");
    } finally {
      await db.prepare("DROP TRIGGER reject_update").run();
    }
  });

  it("doesn't let a second CAPTCHA press overwrite a delivery", async () => {
    const [out] = await sendMessages({ ...base, recipients: [base.recipients[0]] }, {
      db, relay, defaultCampaignTag: "d", fetchImpl: fakeRelay({ S001150: () => json({ status: "captcha_needed", url: "https://captcha/1", uid: "one" }) }),
    });
    const fetchImpl = fakeRelay({
      "captcha:first": () => json({ status: "success" }),
      // Phantom has dropped the session by the time the second press reaches it.
      "captcha:second": async () => {
        await solveCaptcha({ db, relay, fetchImpl }, out.submissionId, "first");
        return json({ status: "error", message: "Unable to find the session" });
      },
    });
    await solveCaptcha({ db, relay, fetchImpl }, out.submissionId, "second");
    expect(await db.prepare("SELECT delivery_status FROM message_submissions WHERE id = ?").bind(out.submissionId).first("delivery_status")).toBe("success");
  });

  it("reads an office's malformed answer as an error with text", async () => {
    const [out] = await sendMessages({ ...base, recipients: [base.recipients[0]] }, {
      db, relay, defaultCampaignTag: "d", fetchImpl: fakeRelay({ S001150: () => json({ status: "error", message: { reason: "invalid" } }) }),
    });
    expect(out).toMatchObject({ status: "error", error: "error" });
  });

  it("says Congress's system refused a letter only when Phantom gives no message at all", async () => {
    const answers = [{ status: "error" }, { status: "error", message: "error" }, { status: "error", message: "Congress member with provided bio id not found" }];
    const stored = [];
    for (const answer of answers) {
      const queued: QueuedDelivery[] = [];
      const [out] = await sendMessages({ ...base, recipients: [base.recipients[1]] }, {
        db, relay, defaultCampaignTag: "d", hold: { secret: SECRET }, queue: { send: async (b) => void queued.push(b) },
        fetchImpl: fakeRelay({ K000397: () => json(answer) }),
      });
      expect(queued).toHaveLength(0);
      stored.push(await db.prepare("SELECT delivery_error FROM message_submissions WHERE id = ?").bind(out.submissionId).first("delivery_error"));
    }
    expect(stored).toEqual(["cwc_refused", "error", "Congress member with provided bio id not found"]);
    expect(await db.prepare("SELECT count(*) AS n FROM held_letters WHERE bioguide_id = 'K000397'").first("n")).toBe(0);
  });

  it("keeps all three outcomes when only one office's write fails", async () => {
    await db.prepare(`CREATE TRIGGER reject_one BEFORE INSERT ON message_submissions
      WHEN NEW.bioguide_id = 'K000397' BEGIN SELECT RAISE(ABORT, 'write failed'); END`).run();
    const seen: Array<{ path: string; body: any }> = [];
    try {
      const out = await sendMessages(base, {
        db, relay, defaultCampaignTag: "d",
        fetchImpl: fakeRelay({
          S001150: () => json({ status: "success" }),
          K000397: () => json({ status: "success" }),
          P000145: () => json({ status: "captcha_needed", url: "https://captcha/image", uid: "abc" }),
        }, seen),
      });
      expect(out.map((o) => [o.bioguideId, o.status])).toEqual([
        ["S001150", "success"], ["K000397", "success"], ["P000145", "captcha_needed"],
      ]);
      expect(seen.map((s) => s.body.bio_id).sort()).toEqual(["K000397", "P000145", "S001150"]);
      const rows = await db.prepare("SELECT bioguide_id FROM message_submissions WHERE id IN (?, ?, ?) ORDER BY bioguide_id")
        .bind(...out.map((o) => o.submissionId)).all();
      expect(rows.results).toEqual([{ bioguide_id: "P000145" }, { bioguide_id: "S001150" }]);
    } finally {
      await db.prepare("DROP TRIGGER reject_one").run();
    }
  });

  it("keeps other deliveries when one office's letter cannot be prepared", async () => {
    const broken = { ...base.recipients[1], get fields(): never { throw new Error("Missing office fields"); } };
    const seen: Array<{ path: string; body: any }> = [];
    const out = await sendMessages({ ...base, recipients: [base.recipients[0], broken, base.recipients[2]] }, {
      db, relay, defaultCampaignTag: "d",
      fetchImpl: fakeRelay({ S001150: () => json({ status: "success" }), P000145: () => json({ status: "success" }) }, seen),
    });
    expect(out.map((o) => [o.bioguideId, o.status])).toEqual([
      ["S001150", "success"], ["K000397", "error"], ["P000145", "success"],
    ]);
    expect(seen.map((s) => s.body.bio_id).sort()).toEqual(["P000145", "S001150"]);
  });
});

describe("validateSend", () => {
  it("rejects a subject or name that cleaning leaves blank", () => {
    const blank = "\u0000\u0085";
    expect.soft(validateSend({ ...base, subject: blank })).toEqual(["Add a subject."]);
    for (const field of ["firstName", "lastName"]) {
      const sender = { ...base.sender, [field]: blank };
      expect.soft(validateSend({ ...base, sender }), field).toEqual(["Add your first and last name."]);
    }
  });

  it("rejects an email that cleaning would change even if the result is valid", () => {
    const sender = { ...base.sender, email: base.sender.email.replace("@", "\u0000@") };
    expect(validateSend({ ...base, sender })).toEqual(["Add a valid email address."]);
  });

  it("counts only the message that reaches the office", () => {
    const message = "1".repeat(9) + "\u0000";
    expect(validateSend({ ...base, message })).toEqual(["Write a message (at least a sentence)."]);
    expect(validateSend({ ...base, message: message + "2" })).toEqual([]);
  });

  it("explains what's missing in plain words", () => {
    expect(validateSend({ subject: "", message: "hi", recipients: [], sender: { firstName: "", lastName: "", email: "nope" } })).toEqual([
      "Choose at least one legislator.",
      "Add a subject.",
      "Write a message (at least a sentence).",
      "Add your first and last name.",
      "Add a valid email address.",
    ]);
  });
});
