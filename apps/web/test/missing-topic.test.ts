// Sends that reached an office with no topic (Murray, Jayapal, Baldwin, Fitzgerald on
// 2026-12-11/12): the form lookup failed at send time, so no topic was picked, and
// Phantom answered "Missing parameters ($TOPIC)".
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { d1FormCache, getFormsResilient, RelayUnavailableError, validFormEntry, validFormsEnvelope, topicOptions, type FormCache, type LegislatorForm } from "../app/lib/potc.server";
import { missingTopic, processQueuedDelivery, sendMessages, type QueuedDelivery, type SendRequest } from "../app/lib/send.server";
import { chooseTopic, topicAfterMissing, topicFromForm } from "../app/lib/topics.server";
import { freshDb } from "./helpers/d1";

const SECRET = "x".repeat(40);
const relay = { url: "http://relay.test", secret: SECRET };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(() => dispose());

const murrayEntry = {
  required_actions: [
    { value: "$NAME_FIRST", maxlength: null },
    { value: "$TOPIC", maxlength: null, options_hash: ["Health care", "Immigration", "Other"] },
  ],
};

function memoryCache(seed: Record<string, LegislatorForm> = {}): FormCache & { store: Record<string, LegislatorForm> } {
  const store = { ...seed };
  return {
    store,
    get: async (id) => store[id] ?? null,
    put: async (f) => void (store[f.bioguideId] = f),
  };
}

describe("missingTopic", () => {
  it("recognizes Phantom's missing-topic answers only", () => {
    expect(missingTopic("Missing parameters ($TOPIC). See /senate/SWA03/fields for required parameters.")).toBe(true);
    expect(missingTopic("Missing parameters ($PHONE, $TOPIC). See /cwc/HWA07/fields for required parameters.")).toBe(true);
    expect(missingTopic("Missing parameters ($PHONE). See /cwc/HWA07/fields for required parameters.")).toBe(false);
    expect(missingTopic("An error has occurred while filling out the remote form.")).toBe(false);
    expect(missingTopic(undefined)).toBe(false);
  });
});

describe("getFormsResilient", () => {
  it("tries the lookup a second time before giving up", async () => {
    let calls = 0;
    const fetchImpl = (async () => (++calls === 1 ? new Response("", { status: 502 }) : json({ M001111: murrayEntry }))) as unknown as typeof fetch;
    const cache = memoryCache();
    const out = await getFormsResilient(relay, ["M001111"], { cache, fetchImpl, log: () => {} });
    expect(calls).toBe(2);
    expect(out.failed).toEqual([]);
    expect(out.forms[0].elements.map((e) => e.value)).toContain("$TOPIC");
    // A good lookup is kept for next time.
    expect(cache.store.M001111.elements).toHaveLength(2);
  });

  it("treats a 200 with an error body as a failed lookup", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return json({ error: "upstream timeout" });
    }) as unknown as typeof fetch;
    const out = await getFormsResilient(relay, ["M001111"], { cache: memoryCache(), fetchImpl, log: () => {} });
    expect(calls).toBe(2);
    expect(out.failed).toEqual(["M001111"]);
  });

  it("doesn't try again after a 4xx", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return json({}, 401);
    }) as unknown as typeof fetch;
    const out = await getFormsResilient(relay, ["M001111"], { fetchImpl, log: () => {} });
    expect(calls).toBe(1);
    expect(out.failed).toEqual(["M001111"]);
  });

  it("falls back to each office's last good form, and lists the offices it has none for", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("network down");
    }) as unknown as typeof fetch;
    const cached: LegislatorForm = { bioguideId: "M001111", supported: true, defunct: false, elements: [{ value: "$TOPIC", maxLength: null, optionsHash: ["Health care"] }] };
    const logs: unknown[] = [];
    const out = await getFormsResilient(relay, ["M001111", "J000298"], { cache: memoryCache({ M001111: cached }), fetchImpl, log: (...a) => logs.push(a) });
    expect(out.forms[0]).toEqual(cached);
    expect(out.forms[1]).toEqual({ bioguideId: "J000298", supported: true, defunct: false, elements: [] });
    expect(out.failed).toEqual(["J000298"]);
    expect(logs).toHaveLength(1);
  });

  it("remembers that an office has no form, so an outage can't bring it back", async () => {
    const old: LegislatorForm = { bioguideId: "X000001", supported: true, defunct: false, elements: [{ value: "$TOPIC", maxLength: null, optionsHash: ["A"] }] };
    const cache = memoryCache({ X000001: old });
    await getFormsResilient(relay, ["X000001"], { cache, fetchImpl: (async () => json({ X000001: { defunct: true } })) as unknown as typeof fetch, log: () => {} });
    const down = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    const out = await getFormsResilient(relay, ["X000001"], { cache, fetchImpl: down, log: () => {} });
    expect(out.forms[0].supported).toBe(false);
    expect(out.cached).toEqual(["X000001"]);
  });

  it("never lets a malformed answer replace a kept form", async () => {
    const bads: unknown[] = [
      { M001111: {} },
      { status: "error" },
      { M001111: { required_actions: [{}] } },
      { M001111: { required_actions: [{ value: "$TOPIC", options_hash: true }] } },
      { M001111: { required_actions: [{ value: "$TOPIC", options_hash: { A: 1 } }] } },
      [],
      "nope",
    ];
    for (const bad of bads) {
      const cached: LegislatorForm = { bioguideId: "M001111", supported: true, defunct: false, elements: [{ value: "$TOPIC", maxLength: null, optionsHash: ["Health care"] }] };
      const cache = memoryCache({ M001111: cached });
      const out = await getFormsResilient(relay, ["M001111"], { cache, fetchImpl: (async () => json(bad)) as unknown as typeof fetch, log: () => {} });
      expect(out.forms[0]).toEqual(cached);
      expect(out.cached).toEqual(["M001111"]);
      expect(cache.store.M001111).toEqual(cached);
    }
    expect(validFormsEnvelope({ status: "error" })).toBe(false);
    expect(validFormsEnvelope({})).toBe(true);
    expect(validFormEntry(murrayEntry)).toBe(true);
    expect(validFormEntry({ defunct: true })).toBe(true);
    expect(validFormEntry({ defunct: "false", required_actions: [] })).toBe(false);
    expect(validFormEntry({ required_actions: [{ value: "$MESSAGE", maxlength: "500" }] })).toBe(false);
    // A defunct office's other fields don't matter, and never break the lookup.
    expect(validFormEntry({ defunct: true, required_actions: [null] })).toBe(true);
  });

  it("reads a defunct office with junk steps as no form, without losing the others", async () => {
    const fetchImpl = (async () => json({ X000001: { defunct: true, required_actions: [null] }, M001111: murrayEntry })) as unknown as typeof fetch;
    const out = await getFormsResilient(relay, ["X000001", "M001111"], { fetchImpl, log: () => {} });
    expect(out.failed).toEqual([]);
    expect(out.forms[0]).toMatchObject({ supported: false, elements: [] });
    expect(out.forms[1].elements).toHaveLength(2);
  });

  it("keeps the good offices when one office's entry is malformed", async () => {
    const fetchImpl = (async (_: RequestInfo | URL, init?: RequestInit) => {
      const ids: string[] = JSON.parse(String(init?.body)).bio_ids;
      return json(Object.fromEntries(ids.map((id) => [id, id === "M001111" ? { required_actions: [{ value: "$TOPIC", options_hash: true }] } : { defunct: true }])));
    }) as unknown as typeof fetch;
    const out = await getFormsResilient(relay, ["M001111", "X000001"], { cache: memoryCache(), fetchImpl, log: () => {} });
    expect(out.forms[1]).toMatchObject({ bioguideId: "X000001", supported: false, defunct: true });
    expect(out.failed).toEqual(["M001111"]);
  });

  it("tries again after a 429", async () => {
    let calls = 0;
    const fetchImpl = (async () => (++calls === 1 ? json({}, 429) : json({ M001111: murrayEntry }))) as unknown as typeof fetch;
    const out = await getFormsResilient(relay, ["M001111"], { fetchImpl, log: () => {} });
    expect(calls).toBe(2);
    expect(out.failed).toEqual([]);
  });
});

describe("d1FormCache", () => {
  it("keeps, refreshes, expires and forgets forms", async () => {
    let now = new Date("2026-12-12T00:00:00Z");
    const cache = d1FormCache(db, () => now);
    const form: LegislatorForm = { bioguideId: "M001111", supported: true, defunct: false, elements: [{ value: "$TOPIC", maxLength: null, optionsHash: ["Health care"] }] };
    await cache.put(form);
    expect(await cache.get("M001111")).toEqual(form);
    // An unchanged form isn't rewritten within a day...
    now = new Date("2026-12-12T05:00:00Z");
    await cache.put(form);
    const t1 = await db.prepare("SELECT updated_at FROM office_forms WHERE bioguide_id = 'M001111'").first<{ updated_at: string }>();
    expect(t1?.updated_at).toBe("2026-12-12T00:00:00.000Z");
    // ...but a changed one is.
    const changed = { ...form, elements: [{ value: "$TOPIC", maxLength: null, optionsHash: ["Health care", "Taxes"] }] };
    await cache.put(changed);
    expect(await cache.get("M001111")).toEqual(changed);
    // An unchanged form is re-confirmed after a day.
    now = new Date("2026-12-13T06:00:00Z");
    await cache.put(changed);
    const t2 = await db.prepare("SELECT updated_at FROM office_forms WHERE bioguide_id = 'M001111'").first<{ updated_at: string }>();
    expect(t2?.updated_at).toBe("2026-12-13T06:00:00.000Z");
    // Too old to trust.
    now = new Date("2027-01-20T00:00:00Z");
    expect(await cache.get("M001111")).toBeNull();
    // A damaged row is ignored: another office's form, or a broken element.
    const store = async (f: unknown) => db.prepare("UPDATE office_forms SET form = ?, updated_at = ?").bind(JSON.stringify(f), now.toISOString()).run();
    await store({ ...form, bioguideId: "OTHER" });
    expect(await cache.get("M001111")).toBeNull();
    await store({ ...form, elements: [null] });
    expect(await cache.get("M001111")).toBeNull();
    await store(form);
    expect(await cache.get("M001111")).toEqual(form);
  });
});

const base: SendRequest = {
  address: {
    address: "1 Main St, Seattle WA 98101",
    district: "7",
    state: "WA",
    county: "King",
    components: { primaryNumber: "1", streetName: "Main", streetSuffix: "St", cityName: "Seattle", stateAbbreviation: "WA", zipcode: "98101" },
  },
  sender: { namePrefix: "Ms.", firstName: "Jo", lastName: "Rivera", email: "jo@example.com" },
  subject: "Protect immigration courts",
  message: "Please fund immigration courts so cases move faster.",
  recipients: [
    { bioguideId: "M001111", chamber: "senate" as const, recipientName: "Sen. Patty Murray", greeting: "Dear Senator Murray," },
    { bioguideId: "J000293", chamber: "senate" as const, recipientName: "Sen. Ron Johnson", greeting: "Dear Senator Johnson," },
    { bioguideId: "W000802", chamber: "senate" as const, recipientName: "Sen. Sheldon Whitehouse", greeting: "Dear Senator Whitehouse,", topic: "Health" },
  ],
  endpoint: "/write",
};

// Murray's form needs a topic; Johnson's doesn't; Whitehouse rejects for another reason.
function phantom(seen: any[]) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    seen.push(body);
    if (body.bio_id === "M001111")
      return body.fields.$TOPIC ? json({ status: "success" }) : json({ status: "error", message: "Missing parameters ($TOPIC). See /senate/SWA03/fields for required parameters." });
    if (body.bio_id === "W000802") return json({ status: "error", message: "Missing parameters ($TOPIC). See /senate/SRI02/fields for required parameters." });
    return json({ status: "success" });
  }) as typeof fetch;
}

describe("a send that reaches an office without the topic it needs", () => {
  it("reads the office's form again, picks a topic and tries once more", async () => {
    const seen: any[] = [];
    const asked: Array<[string, string]> = [];
    const out = await sendMessages(base, {
      db,
      relay,
      defaultCampaignTag: "democracy.io",
      fetchImpl: phantom(seen),
      topicFor: async (id, text) => {
        asked.push([id, text]);
        return "Immigration";
      },
    });
    expect(out.map((o) => [o.bioguideId, o.status])).toEqual([
      ["M001111", "success"],
      ["J000293", "success"],
      // We did send a topic here, so the answer stands: no second try.
      ["W000802", "error"],
    ]);
    expect(asked).toEqual([["M001111", "Protect immigration courts\n\nPlease fund immigration courts so cases move faster."]]);
    const murray = seen.filter((b) => b.bio_id === "M001111");
    expect(murray).toHaveLength(2);
    expect(murray[1].fields.$TOPIC).toBe("Immigration");
    // Same message both times, under one campaign tag.
    expect(murray[1].campaign_tag).toBe(murray[0].campaign_tag);
    expect(seen.filter((b) => b.bio_id === "W000802")).toHaveLength(1);
    const row = await db
      .prepare("SELECT topic, delivery_status, delivery_error FROM message_submissions WHERE id = ?")
      .bind(out[0].submissionId)
      .first();
    expect(row).toEqual({ topic: "Immigration", delivery_status: "success", delivery_error: null });
  });

  it("keeps Phantom's answer when no topic can be found", async () => {
    const seen: any[] = [];
    const out = await sendMessages(
      { ...base, recipients: [base.recipients[0]] },
      { db, relay, defaultCampaignTag: "democracy.io", fetchImpl: phantom(seen), topicFor: async () => undefined },
    );
    expect(out[0].status).toBe("error");
    expect(seen).toHaveLength(1);
  });

  it("queues the send when the office's form can't be read, and the queue picks the topic later", async () => {
    const seen: any[] = [];
    const queued: QueuedDelivery[] = [];
    const out = await sendMessages(
      { ...base, recipients: [base.recipients[0]] },
      {
        db,
        relay,
        defaultCampaignTag: "democracy.io",
        fetchImpl: phantom(seen),
        queue: { send: async (b) => void queued.push(b) },
        topicFor: async () => {
          throw new RelayUnavailableError("Form lookup failed");
        },
      },
    );
    expect(out[0].status).toBe("queued");
    expect(queued).toHaveLength(1);
    const job = queued[0];
    // Still unreadable: try again later, and the row stays queued.
    const down = async () => {
      throw new RelayUnavailableError("Form lookup failed");
    };
    expect(await processQueuedDelivery({ db, relay, fetchImpl: phantom(seen), topicFor: down }, job, 1)).toBe("retry");
    expect(await db.prepare("SELECT delivery_status FROM message_submissions WHERE id = ?").bind(job.submissionId).first()).toEqual({ delivery_status: "queued" });
    // Readable again: delivered with a topic picked from the message (greeting left out).
    const texts: string[] = [];
    const up = async (_id: string, text: string) => {
      texts.push(text);
      return topicFromForm([{ label: "Immigration", value: "IMM" }, { label: "Other", value: "OTHER" }], text);
    };
    expect(await processQueuedDelivery({ db, relay, fetchImpl: phantom(seen), topicFor: up }, job, 2)).toBe("done");
    expect(texts[0]).toContain("Dear Senator Murray,");
    expect(seen.at(-1).fields.$TOPIC).toBe("IMM");
    expect(await db.prepare("SELECT topic, delivery_status, delivery_error FROM message_submissions WHERE id = ?").bind(job.submissionId).first()).toEqual({
      topic: "IMM",
      delivery_status: "success",
      delivery_error: null,
    });
    // A repeat of the same queue message sends nothing.
    const before = seen.length;
    expect(await processQueuedDelivery({ db, relay, fetchImpl: phantom(seen), topicFor: up }, job, 3)).toBe("done");
    expect(seen).toHaveLength(before);
  });

  it("keeps the other offices' outcomes when this office can't be queued", async () => {
    const seen: any[] = [];
    const out = await sendMessages(
      { ...base, recipients: [base.recipients[1], base.recipients[0]] },
      {
        db,
        relay,
        defaultCampaignTag: "democracy.io",
        fetchImpl: phantom(seen),
        queue: {
          send: async () => {
            throw new Error("queue down");
          },
        },
        topicFor: async () => {
          throw new RelayUnavailableError("Form lookup failed");
        },
      },
    );
    expect(out.map((o) => [o.bioguideId, o.status])).toEqual([
      ["J000293", "success"],
      ["M001111", "error"],
    ]);
    expect(out[1].error).toMatch(/^queue_failed/);
    const rows = await db.prepare("SELECT bioguide_id, delivery_status FROM message_submissions WHERE id IN (?, ?) ORDER BY bioguide_id").bind(out[0].submissionId, out[1].submissionId).all();
    expect(rows.results).toEqual([
      { bioguide_id: "J000293", delivery_status: "success" },
      { bioguide_id: "M001111", delivery_status: "error" },
    ]);
  });

  it("keeps a topic the queue already picked when the next try fails", async () => {
    const job: QueuedDelivery = {
      kind: "deliver",
      submissionId: crypto.randomUUID(),
      potc: { bio_id: "M001111", fields: { $SUBJECT: "Courts", $MESSAGE: "Immigration courts." }, campaign_tag: "t" },
    };
    await db
      .prepare("INSERT INTO message_submissions (id, batch_id, endpoint, bioguide_id, subject, message_body, subject_length, message_length, delivery_status) VALUES (?, 'b', 'e', 'M001111', 's', 'm', 1, 1, 'queued')")
      .bind(job.submissionId)
      .run();
    let calls = 0;
    const flaky = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls++;
      if (!body.fields.$TOPIC) return json({ status: "error", message: "Missing parameters ($TOPIC). See /senate/SWA03/fields for required parameters." });
      return calls === 2 ? new Response("", { status: 503 }) : json({ status: "success" });
    }) as typeof fetch;
    let picks = 0;
    const pick = async () => {
      picks++;
      return "Immigration";
    };
    expect(await processQueuedDelivery({ db, relay, fetchImpl: flaky, topicFor: pick }, job, 1)).toBe("retry");
    expect(await processQueuedDelivery({ db, relay, fetchImpl: flaky, topicFor: pick }, job, 2)).toBe("done");
    // The second attempt sent the saved topic straight away, with no new lookup.
    expect(picks).toBe(1);
    expect(calls).toBe(3);
    expect(await db.prepare("SELECT topic, delivery_status FROM message_submissions WHERE id = ?").bind(job.submissionId).first()).toEqual({ topic: "Immigration", delivery_status: "success" });
  });

  it("leaves a queued message for the Worker to retry when saving the picked topic fails", async () => {
    const job: QueuedDelivery = {
      kind: "deliver",
      submissionId: crypto.randomUUID(),
      potc: { bio_id: "M001111", fields: { $SUBJECT: "Courts", $MESSAGE: "Immigration courts." }, campaign_tag: "t" },
    };
    await db
      .prepare("INSERT INTO message_submissions (id, batch_id, endpoint, bioguide_id, subject, message_body, subject_length, message_length, delivery_status) VALUES (?, 'b', 'e', 'M001111', 's', 'm', 1, 1, 'queued')")
      .bind(job.submissionId)
      .run();
    // D1 that fails the topic write only.
    const flakyDb = {
      prepare: (sql: string) => (sql.startsWith("UPDATE message_submissions SET topic = ?") ? { bind: () => ({ run: async () => Promise.reject(new Error("D1 busy")) }) } : db.prepare(sql)),
    } as unknown as D1Database;
    const seen: any[] = [];
    await expect(processQueuedDelivery({ db: flakyDb, relay, fetchImpl: phantom(seen), topicFor: async () => "Immigration" }, job, 1)).rejects.toThrow("D1 busy");
    // Only the topicless try reached Phantom, and the row is still waiting.
    expect(seen.map((b) => b.fields.$TOPIC)).toEqual([undefined]);
    expect(await db.prepare("SELECT delivery_status FROM message_submissions WHERE id = ?").bind(job.submissionId).first()).toEqual({ delivery_status: "queued" });
  });

  it("records a lookup failure, not the office's form, when the queue runs out of tries", async () => {
    const job: QueuedDelivery = {
      kind: "deliver",
      submissionId: crypto.randomUUID(),
      potc: { bio_id: "M001111", fields: { $SUBJECT: "Courts", $MESSAGE: "Immigration courts." }, campaign_tag: "t" },
    };
    await db
      .prepare("INSERT INTO message_submissions (id, batch_id, endpoint, bioguide_id, subject, message_body, subject_length, message_length, delivery_status) VALUES (?, 'b', 'e', 'M001111', 's', 'm', 1, 1, 'queued')")
      .bind(job.submissionId)
      .run();
    const down = async () => {
      throw new RelayUnavailableError("Form lookup failed");
    };
    expect(await processQueuedDelivery({ db, relay, fetchImpl: phantom([]), topicFor: down }, job, 8)).toBe("done");
    expect(await db.prepare("SELECT delivery_status, delivery_error FROM message_submissions WHERE id = ?").bind(job.submissionId).first()).toEqual({
      delivery_status: "error",
      delivery_error: "Form lookup failed",
    });
  });

  it("does the same for a delivery that waited in the queue", async () => {
    const job: QueuedDelivery = {
      kind: "deliver",
      submissionId: crypto.randomUUID(),
      potc: { bio_id: "M001111", fields: { $SUBJECT: "Courts", $MESSAGE: "Dear Senator Murray,\n\nImmigration courts." }, campaign_tag: "t" },
    };
    await db
      .prepare("INSERT INTO message_submissions (id, batch_id, endpoint, bioguide_id, subject, message_body, subject_length, message_length, delivery_status) VALUES (?, 'b', 'e', 'M001111', 's', 'm', 1, 1, 'queued')")
      .bind(job.submissionId)
      .run();
    const seen: any[] = [];
    const r = await processQueuedDelivery({ db, relay, fetchImpl: phantom(seen), topicFor: async () => "Immigration" }, job, 1);
    expect(r).toBe("done");
    expect(seen.map((b) => b.fields.$TOPIC)).toEqual([undefined, "Immigration"]);
    const row = await db.prepare("SELECT topic, delivery_status FROM message_submissions WHERE id = ?").bind(job.submissionId).first();
    expect(row).toEqual({ topic: "Immigration", delivery_status: "success" });
  });
});

describe("chooseTopic", () => {
  const options = [{ value: "HEALTH" }, { value: "IMM" }];
  it("prefers the person's pick, then the suggestion", () => {
    expect(chooseTopic({ chosen: "IMM", options, suggested: "HEALTH", formUnread: false })).toBe("IMM");
    expect(chooseTopic({ chosen: "", options, suggested: "HEALTH", formUnread: false })).toBe("HEALTH");
    expect(chooseTopic({ chosen: "NOPE", options, suggested: "HEALTH", formUnread: false })).toBe("HEALTH");
  });
  it("uses the person's pick from the write page when the office's form couldn't be read", () => {
    expect(chooseTopic({ chosen: "IMM", options: [], formUnread: true })).toBe("IMM");
    expect(chooseTopic({ chosen: "IMM", options: [], formUnread: false })).toBeUndefined();
    expect(chooseTopic({ chosen: "x".repeat(121), options: [], formUnread: true })).toBeUndefined();
    expect(chooseTopic({ options: [], formUnread: true })).toBeUndefined();
    expect(chooseTopic({ chosen: "  ", options: [], formUnread: true })).toBeUndefined();
  });
  it("matches option values exactly, spaces and all", () => {
    expect(chooseTopic({ chosen: "Health ", options: [{ value: "Health " }], suggested: "X", formUnread: false })).toBe("Health ");
  });
});

describe("topicAfterMissing", () => {
  const form: LegislatorForm = { bioguideId: "J000298", supported: true, defunct: false, elements: [{ value: "$TOPIC", maxLength: null, optionsHash: { Immigration: "IMM", "Other Issue": "OTHER" } }] };
  const noTopic: LegislatorForm = { ...form, elements: [] };
  it("picks from a live form", () => {
    expect(topicAfterMissing({ forms: [form], failed: [], cached: [] }, "J000298", "Fund immigration courts")).toBe("IMM");
    expect(topicAfterMissing({ forms: [noTopic], failed: [], cached: [] }, "J000298", "x")).toBeUndefined();
  });
  it("waits (retryable) when the form can't be read, or a kept copy can't meet the requirement", () => {
    const retryable = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return e instanceof RelayUnavailableError && e.retryable;
      }
      return false;
    };
    expect(retryable(() => topicAfterMissing({ forms: [{ ...form, elements: [] }], failed: ["J000298"], cached: [] }, "J000298", "x"))).toBe(true);
    expect(retryable(() => topicAfterMissing({ forms: [noTopic], failed: [], cached: ["J000298"] }, "J000298", "x"))).toBe(true);
    expect(topicAfterMissing({ forms: [form], failed: [], cached: ["J000298"] }, "J000298", "Fund immigration courts")).toBe("IMM");
    // A kept "no form" may be out of date (Phantom just asked for a topic): wait for a live look.
    expect(retryable(() => topicAfterMissing({ forms: [{ ...noTopic, supported: false }], failed: [], cached: ["J000298"] }, "J000298", "x"))).toBe(true);
    // A live "no form": nothing to wait for.
    expect(topicAfterMissing({ forms: [{ ...noTopic, supported: false }], failed: [], cached: [] }, "J000298", "x")).toBeUndefined();
    // A relay that refuses us won't recover by waiting, cached copy or not.
    expect(retryable(() => topicAfterMissing({ forms: [noTopic], failed: ["J000298"], cached: [], retryable: false }, "J000298", "x"))).toBe(false);
    expect(retryable(() => topicAfterMissing({ forms: [noTopic], failed: [], cached: ["J000298"], retryable: false }, "J000298", "x"))).toBe(false);
  });
});

describe("topicOptions", () => {
  it("leaves out blank placeholder options", () => {
    const form: LegislatorForm = { bioguideId: "X000001", supported: true, defunct: false, elements: [{ value: "$TOPIC", maxLength: null, optionsHash: { "Please select": "", Education: "EDU" } }] };
    expect(topicOptions(form)).toEqual([{ label: "Education", value: "EDU" }]);
    expect(topicFromForm(topicOptions(form), "Roads")).toBe("EDU");
  });
});

describe("topicFromForm", () => {
  const options = [
    { label: "Banks and Credit Unions", value: "BANK" },
    { label: "Immigration", value: "IMM" },
    { label: "Other Issue", value: "OTHER" },
  ];
  it("returns the option value, not its label", () => {
    expect(topicFromForm(options, "Courts\n\nFund immigration courts.")).toBe("IMM");
  });
  it("doesn't match a greeting's name to a topic", () => {
    expect(topicFromForm(options, "Roads\n\nDear Senator Banks,\n\nPlease fix our roads.")).toBe("OTHER");
  });
});
