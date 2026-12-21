// The days around January 3, 2027, through the real write, confirm and assistant code:
// an address in the old TX-9 that the new map puts in TX-18.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LegislatorIndex } from "@dio/core";
import { freshDb } from "./helpers/d1";
import { env } from "../app/lib/config.server";
import { edgeTtl, memoryTtl, setLegislatorDataForTest } from "../app/lib/legislators.server";
import { currentAddress, legislatorsFor, lookupAddress, signAddress } from "../app/lib/flow.server";
import { createPendingSend } from "../app/lib/pending-sends.server";
import { action as write, loader as writeLoader } from "../app/routes/write";
import { action as confirm, loader as confirmLoader } from "../app/routes/confirm";

vi.mock("cloudflare:workers", () => ({
  env: { SESSION_SECRET: "x".repeat(40), RELAY_SECRET: "y".repeat(40), RELAY_URL: "https://relay.test", SMARTY_AUTH_ID: "a", SMARTY_AUTH_TOKEN: "b" },
}));

const GAP = new Date("2027-01-03T12:00:00Z");
const term = (type: "rep" | "sen", start: number, end: number, district?: number) => ({ type, start: `${start}-01-03`, end: `${end}-01-03`, state: "TX", district });
const person = (id: string, last: string, ...terms: ReturnType<typeof term>[]) => ({ id: { bioguide: id }, name: { first: "A", last }, terms });
const senator = person("S000001", "Senator", term("sen", 2025, 2031));
const oldList = LegislatorIndex.fromRaw([person("L000009", "Leaving", term("rep", 2025, 2027, 9)), person("K000018", "Keeps", term("rep", 2025, 2027, 18)), senator], GAP);
const newList = LegislatorIndex.fromRaw([person("N000009", "Newcomer", term("rep", 2027, 2029, 9)), person("K000018", "Keeps", term("rep", 2025, 2027, 18), term("rep", 2027, 2029, 18)), senator], GAP);

let dispose: () => Promise<void>;
let census: "street" | "point" | "down";
let sent: string[] = [];
beforeAll(async () => {
  const local = await freshDb();
  env.DB = local.db;
  dispose = local.dispose;
  vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "geocoding.geo.census.gov") {
      if (census === "down") return new Response("busy", { status: 503 });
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
          metadata: { congressional_district: "09", latitude: 29.7, longitude: -95.3, precision: "Zip9" },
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

  for (const first of ["street", "down"] as const) {
    it(`never picks a member with the old number while the geocoder is down (first lookup: ${first})`, async () => {
      census = first;
      setLegislatorDataForTest(oldList);
      const address = await lookup();
      const a = await signAddress(address);
      census = "down";
      setLegislatorDataForTest(newList);
      // The page asks for the address again; a letter already written isn't sent, and stays on the page.
      const redirect = await page(a).then(() => null, (r: Response) => r);
      expect(redirect?.headers.get("Location")).toBe("/#start");
      expect(await send(a, "N000009")).toBe(503);
      expect(sent).toEqual([]);
      expect(await currentAddress(address)).toBeNull();
      expect((await legislatorsFor(address)).map((l) => l.bioguideId)).toEqual(["S000001"]);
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
    const body = new FormData();
    for (const [key, value] of Object.entries({ t: token, intent: "send", to: "S000001" })) body.set(key, value);
    const r = await confirm({ request: new Request("https://democracy.io/confirm", { method: "POST", body }) } as never).catch((e) => e);
    expect(r.status).toBe(302);
    expect(sent).toEqual(["S000001"]);
  });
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
