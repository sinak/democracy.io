// Committee seats, from the congress-legislators dataset we already use for members.
// Pure: app/lib/committees.server.ts loads the files.
import type { LegislatorIndex } from "@dio/core";

export interface RawCommittee {
  type: "house" | "senate" | "joint";
  name: string;
  thomas_id: string;
  url?: string;
  subcommittees?: Array<{ name: string; thomas_id: string }>;
}

/** Committee id ("HSAG") or committee + subcommittee id ("HSAG15") → its members. */
export type RawMembership = Record<string, Array<{ bioguide: string; title?: string }>>;

export interface CommitteeSeat {
  name: string;
  url?: string;
  /** "Chair", "Ranking Member"… when they lead it. */
  title: string | null;
  /** Slug of the broad topic it mostly handles, if one fits. */
  topic: string | null;
  subcommittees: Array<{ name: string; title: string | null }>;
}

// The one broad topic (issues.kind = policy_area) closest to what each committee does.
// Committees that cover many things (Appropriations, Rules, Ethics…) have none.
export const COMMITTEE_TOPICS: Record<string, string> = {
  HSAG: "agriculture-and-food",
  SSAF: "agriculture-and-food",
  HSAS: "armed-forces-and-national-security",
  SSAS: "armed-forces-and-national-security",
  HSVR: "armed-forces-and-national-security",
  SSVA: "armed-forces-and-national-security",
  HLIG: "armed-forces-and-national-security",
  SLIN: "armed-forces-and-national-security",
  HSBA: "finance-and-financial-sector",
  SSBK: "finance-and-financial-sector",
  HSBU: "economics-and-public-finance",
  SSBU: "economics-and-public-finance",
  JSEC: "economics-and-public-finance",
  HSED: "education",
  HSFA: "international-affairs",
  SSFR: "international-affairs",
  HSGO: "government-operations-and-politics",
  HSHA: "congress",
  HSIF: "energy",
  SSEG: "energy",
  HSII: "public-lands-and-natural-resources",
  HSJU: "law",
  SSJU: "law",
  HSPW: "transportation-and-public-works",
  HSSM: "commerce",
  SSSB: "commerce",
  SSCM: "commerce",
  HSSY: "science-technology-communications",
  HSWM: "taxation",
  SSFI: "taxation",
  JSTX: "taxation",
  SSEV: "environmental-protection",
  SSGA: "government-operations-and-politics",
  SSHR: "health",
  SLIA: "native-americans",
  SPAG: "social-welfare",
};

/** "House Committee on Agriculture" → "Committee on Agriculture": the page already says which chamber. */
function shortName(name: string): string {
  return name.replace(/^(United States )?(House|Senate) /, "");
}

/** Only leading roles. "Ex Officio" (a full-committee leader's automatic subcommittee seat) isn't one. */
function leadTitle(title: string | undefined): string | null {
  return title && !/ex officio/i.test(title) ? title : null;
}

/**
 * True when the lists are the last Congress's. Each Congress names its committees again,
 * weeks after January 3, and the file has no date in it; but until it's updated it still
 * lists the members who just left. A few missing people is normal turnover.
 */
export function isStale(membership: RawMembership, index: LegislatorIndex, chamber: "house" | "senate"): boolean {
  const prefix = chamber === "house" ? "H" : "S";
  const ids = new Set<string>();
  for (const [id, members] of Object.entries(membership)) if (id.startsWith(prefix)) for (const m of members) ids.add(m.bioguide);
  const gone = [...ids].filter((id) => index.byBioguideId(id)?.chamber !== chamber).length;
  return ids.size === 0 || gone / ids.size > 0.05;
}

/** Every current member's committee seats: the ones they lead first, then in the dataset's order. */
export function committeeSeats(committees: RawCommittee[], membership: RawMembership, index: LegislatorIndex): Map<string, CommitteeSeat[]> {
  const stale = { house: isStale(membership, index, "house"), senate: isStale(membership, index, "senate") };
  const out = new Map<string, CommitteeSeat[]>();
  for (const c of committees) {
    const subs = new Map<string, CommitteeSeat["subcommittees"]>();
    for (const s of c.subcommittees ?? []) {
      for (const m of membership[c.thomas_id + s.thomas_id] ?? []) {
        if (/ex officio/i.test(m.title ?? "")) continue;
        subs.set(m.bioguide, [...(subs.get(m.bioguide) ?? []), { name: s.name[0].toUpperCase() + s.name.slice(1), title: leadTitle(m.title) }]);
      }
    }
    for (const m of membership[c.thomas_id] ?? []) {
      const l = index.byBioguideId(m.bioguide);
      // Someone who just moved to the Senate stays on House lists until the House updates them.
      if (!l || stale[l.chamber] || (c.type !== "joint" && c.type !== l.chamber)) continue;
      out.set(m.bioguide, [
        ...(out.get(m.bioguide) ?? []),
        { name: shortName(c.name), url: c.url, title: leadTitle(m.title), topic: COMMITTEE_TOPICS[c.thomas_id] ?? null, subcommittees: subs.get(m.bioguide) ?? [] },
      ]);
    }
  }
  for (const seats of out.values()) seats.sort((a, b) => Number(Boolean(b.title)) - Number(Boolean(a.title)));
  return out;
}
