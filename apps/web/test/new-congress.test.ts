// The days around January 3, 2027, through the real write, confirm and assistant code:
// an address in the old TX-9 that the new map puts in TX-18.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LegislatorIndex } from "@dio/core";
import { freshDb } from "./helpers/d1";
import { env } from "../app/lib/config.server";
import { edgeTtl, getLegislatorData, memoryTtl, setLegislatorDataForTest } from "../app/lib/legislators.server";
import { lookupAddress, signAddress } from "../app/lib/flow.server";
import { createPendingSend } from "../app/lib/pending-sends.server";
import { action as write, loader as writeLoader } from "../app/routes/write";
import { action as confirm, loader as confirmLoader } from "../app/routes/confirm";

const waitUntil = vi.hoisted(() => vi.fn((_: Promise<unknown>) => {}));
vi.mock("cloudflare:workers", () => ({
  waitUntil,
  env: { SESSION_SECRET: "x".repeat(40), RELAY_SECRET: "y".repeat(40), RELAY_URL: "https://relay.test", SMARTY_AUTH_ID: "a", SMARTY_AUTH_TOKEN: "b" },
}));

const GAP = new Date("2027-01-03T12:00:00Z");
const term = (type: "rep" | "sen", start: number, end: number, district?: number) => ({ type, start: `${start}-01-03`, end: `${end}-01-03`, state: "TX", district });
const person = (id: string, last: string, ...terms: ReturnType<typeof term>[]) => ({ id: { bioguide: id }, name: { first: "A", last }, terms });
const senator = person("S000001", "Senator", term("sen", 2025, 2031));
const oldList = LegislatorIndex.fromRaw([person("L000009", "Leaving", term("rep", 2025, 2027, 9)), person("K000018", "Keeps", term("rep", 2025, 2027, 18)), senator], GAP);
const newList = LegislatorIndex.fromRaw([person("N000009", "Newcomer", term("rep", 2027, 2029, 9)), person("K000018", "Keeps", term("rep", 2025, 2027, 18), term("rep", 2027, 2029, 18)), senator], GAP);

let dispose: () => Promise<void>;
let census: "street" | "point" | "down" | "nowhere";
let smartyDistrict = "09";
let sent: string[] = [];
beforeAll(async () => {
  const local = await freshDb();
  env.DB = local.db;
  dispose = local.dispose;
  vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "geocoding.geo.census.gov") {
      if (census === "down") return new Response("busy", { status: 503 });
      if (census === "nowhere") return Response.json({ result: { addressMatches: [], geographies: {} } });
      const layer = url.searchParams.get("layers")!;
      const geographies = { [layer]: [{ GEOID: layer.startsWith("119") ? "4809" : "4818" }] };
      if (url.pathname.endsWith("/coordinates")) return Response.json({ result: { geographies } });
      return Response.json({ result: { addressMatches: census === "street" ? [{ addressComponents: { zip: "77001" }, geographies }] : [] } });
    }
    if (url.hostname === "us-street.api.smarty.com") {
      return Response.json([
        {
          delivery_line_1: "1 Main St",
          last_line: "Houston TX 77001",
          components: { primary_number: "1", street_name: "Main", street_suffix: "St", city_name: "Houston", state_abbreviation: "TX", zipcode: "77001" },
          metadata: { congressional_district: smartyDistrict, latitude: 29.7, longitude: -95.3, precision: "Zip9" },
        },
      ]);
    }
    const body = JSON.parse(String(init?.body));
    if (url.pathname === "/retrieve-form-elements") return Response.json(Object.fromEntries(body.bio_ids.map((id: string) => [id, { required_actions: [{ value: "$MESSAGE" }] }])));
    if (url.pathname !== "/fill-out-form") throw new Error("Unexpected service");
    sent.push(body.bio_id);
    return Response.json({ status: "success" });
  });
});
beforeEach(() => {
  census = "street";
  smartyDistrict = "09";
  sent = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(() => {
  vi.unstubAllGlobals();
  return dispose();
});

const lookup = async () => (await lookupAddress({ street: "1 Main St", zip: "77001" }))[0];
const page = (a: string) => writeLoader({ request: new Request(`https://democracy.io/write?a=${a}`) } as never);
const house = async (a: string) => (await page(a)).offices.map((o) => o.bioguideId).filter((id) => id !== "S000001");
async function send(a: string, to: string) {
  const body = new FormData();
  const values = { a, to, firstName: "First", lastName: "Last", email: `${crypto.randomUUID()}@example.test`, subject: "Schools please", message: "Please support schools across the state." };
  for (const [key, value] of Object.entries(values)) body.set(key, value);
  const r = await write({ request: new Request("https://democracy.io/write", { method: "POST", body }) } as never).catch((e) => e);
  return r instanceof Response ? r.status : r.init.status;
}

describe("an address looked up before the new members are listed, used after", () => {
  for (const placedBy of ["street", "point"] as const) {
    it(`goes to the new map's member when the geocoder places it by ${placedBy}`, async () => {
      census = placedBy;
      setLegislatorDataForTest(oldList);
      const a = await signAddress(await lookup());
      expect(await house(a)).toEqual(["L000009"]);
      setLegislatorDataForTest(newList);
      expect(await house(a)).toEqual(["K000018"]);
      expect(await send(a, "K000018")).toBe(302);
      expect(sent).toEqual(["K000018"]);
    });
  }

  it("works the other way too, when another server still has the old list", async () => {
    census = "point";
    setLegislatorDataForTest(newList);
    const a = await signAddress(await lookup());
    setLegislatorDataForTest(oldList);
    expect(await house(a)).toEqual(["L000009"]);
  });

  it("lists only the senators while the geocoder is down, then finds the House member", async () => {
    setLegislatorDataForTest(oldList);
    const a = await signAddress(await lookup());
    census = "down";
    setLegislatorDataForTest(newList);
    // Never the stranger with the old number. A letter already written isn't sent, and stays on the page.
    expect(await house(a)).toEqual([]);
    expect((await page(a)).houseUnknown).toBe(true);
    expect(await send(a, "N000009")).toBe(409);
    expect(await send(a, "S000001")).toBe(302);
    expect(sent).toEqual(["S000001"]);
    census = "street";
    expect(await house(a)).toEqual(["K000018"]);
    expect((await page(a)).houseUnknown).toBe(false);
  });

  for (const [problem, why] of [["down", "is down"], ["nowhere", "can't place the address"]] as const) {
    it(`doesn't trust Smarty's number early in a Congress when the geocoder ${why}`, async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: GAP });
      census = problem;
      setLegislatorDataForTest(newList);
      const a = await signAddress(await lookup());
      expect(await house(a)).toEqual([]);
      expect(await send(a, "N000009")).toBe(409);
      expect(sent).toEqual([]);
      census = "street";
      expect(await house(a)).toEqual(["K000018"]);
      // A state with one seat has no map to be wrong about.
      census = problem;
      smartyDistrict = "AL";
      expect(await lookup()).toMatchObject({ district: "0", congress: 120 });
      expect((await lookup()).houseUnknown).toBeUndefined();
      // Later in the Congress, and while the old members are still listed, Smarty's is good enough.
      smartyDistrict = "09";
      setLegislatorDataForTest(oldList);
      expect(await house(await signAddress(await lookup()))).toEqual(["L000009"]);
      vi.setSystemTime(new Date("2027-06-01T12:00:00Z"));
      setLegislatorDataForTest(newList);
      expect((await lookup()).houseUnknown).toBeUndefined();
    });
  }

  it("a message an assistant prepared only goes to people it was prepared for who still represent the address", async () => {
    setLegislatorDataForTest(oldList);
    const { token } = await createPendingSend(env.DB, {
      address: await lookup(),
      bioguideIds: ["L000009", "S000001"],
      subject: "Schools please",
      message: "Please support schools across the state.",
      campaignSlug: null,
      sender: { firstName: "First", lastName: "Last", email: `${crypto.randomUUID()}@example.test` },
      client: null,
    } as never);
    setLegislatorDataForTest(newList);
    const data = await confirmLoader({ request: new Request(`https://democracy.io/confirm?t=${token}`) } as never);
    expect(data.review?.toIds).toEqual(["S000001"]);
    expect(data.review?.dropped).toEqual(["A member we no longer list: they may have left Congress"]);
    const body = new FormData();
    for (const [key, value] of Object.entries({ t: token, intent: "send", to: "S000001" })) body.set(key, value);
    const r = await confirm({ request: new Request("https://democracy.io/confirm", { method: "POST", body }) } as never).catch((e) => e);
    expect(r.status).toBe(302);
    expect(sent).toEqual(["S000001"]);
  });
});

it("a prepared message follows a member whose district got a new number, and says so when it can't check", async () => {
  setLegislatorDataForTest(oldList);
  // Old TX-9 becomes TX-18, and here its member moves with it.
  const moved = LegislatorIndex.fromRaw([person("L000009", "Leaving", term("rep", 2025, 2027, 9), term("rep", 2027, 2029, 18)), senator], GAP);
  const { token } = await createPendingSend(env.DB, {
    address: await lookup(),
    bioguideIds: ["L000009", "S000001"],
    subject: "Schools please",
    message: "Please support schools across the state.",
    campaignSlug: null,
    sender: { firstName: "First", lastName: "Last", email: `${crypto.randomUUID()}@example.test` },
    client: null,
  } as never);
  setLegislatorDataForTest(moved);
  const review = async () => (await confirmLoader({ request: new Request(`https://democracy.io/confirm?t=${token}`) } as never)).review;
  census = "down";
  expect((await review())?.dropped).toEqual([expect.stringMatching(/Leaving: we couldn't check which House district/)]);
  census = "street";
  expect((await review())?.toIds).toEqual(["L000009", "S000001"]);
  const body = new FormData();
  for (const [key, value] of [["t", token], ["intent", "send"], ["to", "L000009"], ["to", "S000001"]]) body.append(key, value);
  const r = await confirm({ request: new Request("https://democracy.io/confirm", { method: "POST", body }) } as never).catch((e) => e);
  expect(r.status).toBe(302);
  expect(sent.sort()).toEqual(["L000009", "S000001"]);
});

describe("while the new members aren't listed yet", () => {
  it("looks addresses up on the map of the members it lists, and says they may be leaving", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: GAP });
    setLegislatorDataForTest(oldList);
    const a = await lookup();
    expect(a).toMatchObject({ district: "9", congress: 119 });
    expect((await page(await signAddress(a))).membersChanging).toBe(true);
    setLegislatorDataForTest(newList);
    expect((await page(await signAddress(await lookup()))).membersChanging).toBe(false);
  });

  it("picks up the new list within 10 minutes of it reaching the edge", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: GAP });
    setLegislatorDataForTest(oldList);
    const files = vi.fn(async (_url: string, _init?: { cf?: { cacheTtl: number } }) => Response.json([person("N000009", "Newcomer", term("rep", 2027, 2029, 9))]));
    const services = globalThis.fetch;
    vi.stubGlobal("fetch", files);
    try {
      vi.setSystemTime(GAP.getTime() + 9 * 60_000);
      expect((await getLegislatorData()).index.congress).toBe(119);
      expect(files).not.toHaveBeenCalled();
      waitUntil.mockClear();
      vi.setSystemTime(GAP.getTime() + 11 * 60_000);
      expect((await getLegislatorData()).index.congress).toBe(120);
      expect(files.mock.calls.map(([, init]) => init?.cf?.cacheTtl)).toEqual([600, 600]);
      // Kept going if the request that started it ends first, or the isolate would wait on it forever.
      expect(waitUntil).toHaveBeenCalledTimes(1);
    } finally {
      vi.stubGlobal("fetch", services);
    }
  });

  it("checks for the new list every 10 minutes, and every 6 hours otherwise", () => {
    const minutes = (ms: number) => ms / 60_000;
    expect(minutes(memoryTtl(119, new Date("2027-01-02T23:59:59Z")))).toBe(360);
    expect(minutes(memoryTtl(119, new Date("2027-01-03T00:00:00Z")))).toBe(10);
    expect(minutes(memoryTtl(120, new Date("2027-01-04T00:00:00Z")))).toBe(360);
    // The edge's copy has to be short-lived before the change, or it could outlast it.
    expect(minutes(edgeTtl(new Date("2027-01-01T12:00:00Z")))).toBe(360);
    expect(minutes(edgeTtl(new Date("2027-01-02T12:00:00Z")))).toBe(10);
    expect(minutes(edgeTtl(new Date("2027-01-20T12:00:00Z")))).toBe(10);
    expect(minutes(edgeTtl(new Date("2027-03-01T12:00:00Z")))).toBe(360);
  });
});
