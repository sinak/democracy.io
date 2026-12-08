// Loads current members of Congress and their district offices from the public
// unitedstates/congress-legislators dataset. The Worker keeps a copy in memory
// and asks Cloudflare's edge cache to hold the upstream files, so most requests
// never leave the data center.
import { env } from "cloudflare:workers";
import {
  DISTRICT_OFFICES_JSON_URL,
  LEGISLATORS_JSON_URL,
  LegislatorIndex,
  type RawDistrictOffices,
} from "@dio/core";

const TTL_MS = 6 * 60 * 60 * 1000;

interface Loaded {
  index: LegislatorIndex;
  offices: Map<string, RawDistrictOffices>;
  at: number;
}

let cached: Loaded | null = null;
let inflight: Promise<Loaded> | null = null;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cf: { cacheTtl: TTL_MS / 1000, cacheEverything: true } } as RequestInit);
  if (!res.ok) throw new Error(`Legislator data fetch failed: ${res.status} ${url}`);
  return (await res.json()) as T;
}

// Local development can point at a folder of fixture files instead
// (LEGISLATOR_DATA_BASE in .dev.vars), e.g. when GitHub Pages is unreachable.
function dataUrl(upstream: string): string {
  const base = (env as { LEGISLATOR_DATA_BASE?: string }).LEGISLATOR_DATA_BASE;
  return base ? `${base.replace(/\/$/, "")}/${upstream.split("/").pop()}` : upstream;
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
  if (cached && Date.now() - cached.at < TTL_MS) return cached;
  inflight ??= load()
    .then((l) => (cached = l))
    .catch((err) => {
      // Serve stale data rather than an error page if upstream is briefly down.
      if (cached) return cached;
      throw err;
    })
    .finally(() => (inflight = null));
  return inflight;
}

/** For tests: install data without fetching. */
export function setLegislatorDataForTest(index: LegislatorIndex, offices: RawDistrictOffices[] = []) {
  cached = { index, offices: new Map(offices.map((o) => [o.id.bioguide, o])), at: Date.now() };
}
