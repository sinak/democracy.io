import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { env } from "../app/lib/config.server";
import { heldDeps } from "../app/lib/held-letters-env.server";
import { d1FormCache, getFormsResilient, messageMaxLength, officeErrors, topicOptions, validFormEntry } from "../app/lib/potc.server";
import { chooseTopic, suggestTopics } from "../app/lib/topics.server";
import { freshDb } from "./helpers/d1";

vi.mock("cloudflare:workers", () => ({ env: { SESSION_SECRET: "s".repeat(40), RELAY_SECRET: "r".repeat(40), RELAY_URL: "https://relay.test" } }));

let dispose: () => Promise<void>;
beforeAll(async () => {
  const local = await freshDb();
  env.DB = local.db;
  dispose = local.dispose;
});
afterAll(() => dispose?.());

const relay = { url: env.RELAY_URL, secret: env.RELAY_SECRET };
const office = { bioguideId: "C000127", name: "Sen. Cantwell", greeting: "Dear Senator Cantwell," };
// Relevant fields and a subset of the options on Cantwell's live form.
const cantwell = async () => Response.json({
  C000127: {
    required_actions: [
      { value: "$MESSAGE", maxlength: null, options_hash: { max_length: 2000 } },
      { value: "$TOPIC", options_hash: ["Agriculture", "Education", "Energy"] },
    ],
  },
});

it("replaces retired topics in D1 and ignores a pick from the old write page", async () => {
  const cache = d1FormCache(env.DB);
  await cache.put({
    bioguideId: "C000127", supported: true, defunct: false,
    elements: [{ value: "$TOPIC", maxLength: null, optionsHash: { Education: "OLD_EDU" } }],
  });
  const { forms, cached, failed } = await getFormsResilient(relay, ["C000127"], { cache, fetchImpl: cantwell });
  expect(cached).toEqual([]);
  expect(failed).toEqual([]);
  const options = topicOptions(forms[0]);
  const suggestion = await suggestTopics({}, "Please fund education", [{ bioguideId: "C000127", options }], []);
  expect(chooseTopic({ chosen: "OLD_EDU", options, suggested: suggestion.perOffice.C000127, formUnread: failed.includes("C000127") })).toBe("Education");

  const down = await getFormsResilient(relay, ["C000127"], { cache, fetchImpl: async () => new Response(null, { status: 503 }), log: () => {} });
  expect(down.cached).toEqual(["C000127"]);
  expect(topicOptions(down.forms[0]).map((o) => o.value)).toEqual(["Agriculture", "Education", "Energy"]);
  expect(messageMaxLength(down.forms)).toBe(1900);
});

it("refreshes a held letter's retired topic but keeps a still-valid pick", async () => {
  vi.stubGlobal("fetch", cantwell);
  try {
    const pick = heldDeps()!.topicFor!;
    expect(await pick("C000127", "OLD_EDU", "Please fund education")).toBe("Education");
    expect(await pick("C000127", "Energy", "Please fund education")).toBe("Energy");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("checks the entire signed letter at the cutoff even without a saved form", async () => {
  const { forms } = await getFormsResilient(relay, ["C000127"], { fetchImpl: cantwell });
  expect(messageMaxLength(forms)).toBe(1900);
  const check = (n: number) => officeErrors(forms, [office], "x".repeat(n), { firstName: "Jo", lastName: "Rivera" }, { place: "Seattle, WA" });
  // The greeting and closing take 58 characters.
  expect(check(1842)).toEqual([]);
  expect(check(1843)[0]).toContain("at most 1,842 characters");
});

it("reads E000295's limit and topics alongside Phantom's US_STATES shorthand", async () => {
  const cache = d1FormCache(env.DB);
  const required_actions = [
    { value: "$MESSAGE", options_hash: { max_length: 5000 } },
    { value: "$ADDRESS_STATE_POSTAL_ABBREV", options_hash: "US_STATES" },
    { value: "$TOPIC", options_hash: { Agriculture: "AGR", Education: "EDU" } },
  ];
  const fetchImpl = async () => Response.json({ E000295: { required_actions } });
  const { forms } = await getFormsResilient(relay, ["E000295"], { cache, fetchImpl });
  expect(messageMaxLength(forms)).toBe(4750);
  const saved = (await cache.get("E000295"))!;
  expect(saved.elements[1].optionsHash).toBeNull();
  expect(topicOptions(saved).map((o) => o.value)).toEqual(["AGR", "EDU"]);
});

it("takes the tighter limit on each text field and leaves string topic values alone", async () => {
  const required_actions = [
    { value: "$MESSAGE", maxlength: 490, options_hash: { max_length: 500 } },
    { value: "$SUBJECT", maxlength: 60, options_hash: { max_length: 100 } },
    { value: "$TOPIC", options_hash: { max_length: "MAX" } },
  ];
  const fetchImpl = async () => Response.json({ C000127: { required_actions } });
  const { forms } = await getFormsResilient(relay, ["C000127"], { fetchImpl });
  expect(forms[0].elements).toEqual([
    { value: "$MESSAGE", maxLength: 475, optionsHash: null },
    { value: "$SUBJECT", maxLength: 60, optionsHash: null },
    { value: "$TOPIC", maxLength: null, optionsHash: { max_length: "MAX" } },
  ]);
  expect(officeErrors(forms, [office], "short", {}, { subject: "x".repeat(61) })[0]).toContain("to 60 characters");
});

it("rounds a subject cutoff down and honors a zero-character effective limit", async () => {
  const required_actions = [
    { value: "$SUBJECT", options_hash: { max_length: 51 } },
    { value: "$MESSAGE", options_hash: { max_length: 1 } },
  ];
  const fetchImpl = async () => Response.json({ C000127: { required_actions } });
  const { forms } = await getFormsResilient(relay, ["C000127"], { fetchImpl });
  expect(messageMaxLength(forms)).toBe(0);
  expect(officeErrors(forms, [office], "short", {}, { subject: "x".repeat(49) })).toEqual([
    expect.stringContaining("to 48 characters"),
    expect.stringContaining("at most 0 characters"),
  ]);
});

it("rejects malformed limits and mixtures of limits and choices", () => {
  const valid = (value: string, options_hash: unknown) => validFormEntry({ required_actions: [{ value, options_hash }] });
  for (const max_length of [0, -1, "500", "bad", null, { nested: 1 }]) {
    expect(valid("$MESSAGE", { max_length })).toBe(false);
  }
  expect(valid("$SUBJECT", { max_length: 50, Other: "OTHER" })).toBe(false);
  expect(valid("$TOPIC", { max_length: 500 })).toBe(false);
  expect(valid("$TOPIC", "US_STATES")).toBe(false);
  expect(valid("$ADDRESS_STATE_POSTAL_ABBREV", "bad")).toBe(false);
  expect(valid("$TOPIC", ["Other", 1])).toBe(false);
  expect(valid("$TOPIC", { Other: { value: "OTHER" } })).toBe(false);
});
