// Loads current members of Congress and their district offices from the public
// unitedstates/congress-legislators dataset. The Worker keeps a copy in memory
// and asks Cloudflare's edge cache to hold the upstream files, so most requests
// never leave the data center.
import { env, waitUntil } from "cloudflare:workers";
import {
  congressAt,
  DISTRICT_OFFICES_JSON_URL,
  LEGISLATORS_JSON_URL,
  LegislatorIndex,
  type RawDistrictOffices,
} from "@dio/core";

const TTL_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Every Worker isolate and data center keeps its own copy, so when a new Congress's
// members are published, some would switch hours before others: a page from one and a
// send through another would disagree about who represents an address. So the copies
// are short-lived while the switch is due.
const CHANGEOVER_TTL_MS = 10 * 60 * 1000;

/** How long an isolate keeps its copy: briefly while the list is still the last Congress's. */
export function memoryTtl(listCongress: number, now: Date): number {
  return listCongress < congressAt(now) ? CHANGEOVER_TTL_MS : TTL_MS;
}

/** How long the edge keeps the files: briefly from the day before a new Congress until 30 days in. */
export function edgeTtl(now: Date): number {
  const at = (days: number) => congressAt(new Date(now.getTime() + days * DAY_MS));
  return at(1) > at(-30) ? CHANGEOVER_TTL_MS : TTL_MS;
}

interface Loaded {
  index: LegislatorIndex;
  offices: Map<string, RawDistrictOffices>;
  at: number;
}

let cached: Loaded | null = null;
let inflight: Promise<Loaded> | null = null;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cf: { cacheTtl: edgeTtl(new Date()) / 1000, cacheEverything: true } } as RequestInit);
  if (!res.ok) throw new Error(`Legislator data fetch failed: ${res.status} ${url}`);
  return (await res.json()) as T;
}

// Local development can point at a folder of fixture files instead
// (LEGISLATOR_DATA_BASE in .dev.vars), e.g. when GitHub Pages is unreachable.
function dataUrl(upstream: string): string {
  const base = (env as { LEGISLATOR_DATA_BASE?: string }).LEGISLATOR_DATA_BASE;
  return base ? `${base.replace(/\/$/, "")}/${upstream.split("/").pop()}` : upstream;
}

/** Another file of the same dataset, e.g. "committees-current.json". */
export function fetchDataset<T>(file: string): Promise<T> {
  return fetchJson<T>(dataUrl(new URL(file, LEGISLATORS_JSON_URL).href));
}

async function load(): Promise<Loaded> {
  const [members, offices] = await Promise.all([
    fetchJson<Parameters<typeof LegislatorIndex.fromRaw>[0]>(dataUrl(LEGISLATORS_JSON_URL)),
    // District offices are nice to have; a failure here shouldn't take pages down.
    fetchJson<RawDistrictOffices[]>(dataUrl(DISTRICT_OFFICES_JSON_URL)).catch(() => [] as RawDistrictOffices[]),
  ]);
  return {
    index: LegislatorIndex.fromRaw(members),
    offices: new Map(offices.map((o) => [o.id.bioguide, o])),
    at: Date.now(),
  };
}

export async function getLegislatorData(): Promise<Loaded> {
  if (cached && Date.now() - cached.at < memoryTtl(cached.index.congress, new Date())) return cached;
  if (!inflight) {
    inflight = load()
      .then((l) => (cached = l))
      .catch((err) => {
        // Serve stale data rather than an error page if upstream is briefly down.
        if (cached) return cached;
        throw err;
      })
      .finally(() => (inflight = null));
    // Other requests wait on this load too. If the request that started it ends first,
    // the runtime drops its fetches, `inflight` never settles, and every later page on
    // this isolate fails: so keep that request alive until the load is done.
    waitUntil(inflight.catch(() => undefined));
  }
  return inflight;
}

/** True from January 3 until the new Congress's members are published: some people we list may have left office. */
export async function membersChanging(): Promise<boolean> {
  return (await getLegislatorData()).index.congress < congressAt(new Date());
}

/** For tests: install data without fetching. */
export function setLegislatorDataForTest(index: LegislatorIndex, offices: RawDistrictOffices[] = []) {
  cached = { index, offices: new Map(offices.map((o) => [o.id.bioguide, o])), at: Date.now() };
}
