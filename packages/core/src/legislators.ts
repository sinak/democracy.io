// Current members of Congress, from the public unitedstates/congress-legislators
// dataset (JSON edition). Ported from backend/src/services/congress-legislators.ts
// and backend/src/dio/legislator-search.ts on master.

export const LEGISLATORS_JSON_URL = 'https://unitedstates.github.io/congress-legislators/legislators-current.json';
export const DISTRICT_OFFICES_JSON_URL = 'https://unitedstates.github.io/congress-legislators/legislators-district-offices.json';

export interface Legislator {
  bioguideId: string;
  title: 'Sen' | 'Rep';
  chamber: 'senate' | 'house';
  firstName: string;
  lastName: string;
  /** Official full name when the dataset has one, e.g. "Adam B. Schiff". */
  fullName: string;
  party?: string;
  state: string;
  /** House district; 0 for at-large seats; null for senators. */
  district: number | null;
  /** URL path segment for the legislator's public page, e.g. "adam-schiff". */
  slug: string;
  contactUrl?: string;
  phone?: string;
  officeAddress?: string;
  /** Official website, e.g. https://www.schiff.senate.gov. */
  website?: string;
  /** Start of the person's first term in their current chamber (YYYY-MM-DD). */
  servingSince: string;
  /** End of the current term (YYYY-MM-DD). */
  termEnd: string;
}

export interface Office {
  city: string;
  address: string;
  phone?: string;
}

interface RawTerm {
  type: 'sen' | 'rep';
  start: string;
  end: string;
  state: string;
  district?: number;
  party?: string;
  url?: string;
  contact_form?: string;
  phone?: string;
  address?: string;
}

export interface RawDistrictOffices {
  id: { bioguide: string };
  offices: Array<{ city?: string; state?: string; address?: string; suite?: string; zip?: string; phone?: string }>;
}

interface RawLegislator {
  id: { bioguide: string };
  name: { first: string; last: string; official_full?: string; nickname?: string };
  terms: RawTerm[];
}

export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** The Congress sitting at `now`. Each starts on January 3 of an odd year (the 119th in 2025). */
export function congressAt(now: Date): number {
  const y = now.getUTCFullYear();
  const startYear = y % 2 === 1 ? (now >= congressStart(y) ? y : y - 2) : y - 1;
  return (startYear - 1789) / 2 + 1;
}

/** Terms in the dataset end and start on this date, which reads as midnight UTC. */
function congressStart(year: number): Date {
  return new Date(Date.UTC(year, 0, 3));
}

/**
 * The moment to read the member list as of. Usually now. But every House term (and a
 * third of the Senate's) ends on January 3 of an odd year, and the dataset gets the
 * new members in one update some time after: 20 hours later in 2023, 27 in 2025.
 * Until then nobody in it is a current House member, so read it as of the last
 * moment of the old Congress, which keeps those members in place. Once the new
 * terms are in, more people hold a House seat now than did then: the update also
 * takes out the members who left.
 */
export function membersAsOf(raw: RawLegislator[], now: Date): Date {
  const start = congressStart(1789 + (congressAt(now) - 1) * 2);
  const before = new Date(start.getTime() - 1);
  const seated = (at: Date) => raw.filter((r) => currentTerm(r.terms, at)?.type === 'rep').length;
  return seated(now) >= seated(before) ? now : before;
}

/** The term in force at `now`, or null if the person holds no current term. */
export function currentTerm(terms: RawTerm[], now: Date): RawTerm | null {
  const t = now.getTime();
  return terms.find((term) => new Date(term.start).getTime() <= t && new Date(term.end).getTime() > t) ?? null;
}

export function mapLegislator(raw: RawLegislator, now: Date): Legislator | null {
  const term = currentTerm(raw.terms, now);
  if (!term) return null;
  const first = raw.name.nickname || raw.name.first;
  return {
    bioguideId: raw.id.bioguide,
    title: term.type === 'sen' ? 'Sen' : 'Rep',
    chamber: term.type === 'sen' ? 'senate' : 'house',
    firstName: first,
    lastName: raw.name.last,
    fullName: raw.name.official_full ?? `${first} ${raw.name.last}`,
    party: term.party,
    state: term.state,
    district: term.type === 'rep' ? (term.district ?? 0) : null,
    slug: slugify(`${first} ${raw.name.last}`),
    contactUrl: term.contact_form ?? term.url,
    phone: term.phone,
    officeAddress: term.address,
    website: term.url,
    servingSince: servingSince(raw.terms, term),
    termEnd: term.end,
  };
}

/** Start of the unbroken run of same-chamber terms that ends with `current`. */
function servingSince(terms: RawTerm[], current: RawTerm): string {
  const sameChamber = terms.filter((t) => t.type === current.type).sort((a, b) => a.start.localeCompare(b.start));
  let i = sameChamber.indexOf(current);
  // Terms are contiguous when one ends on or after the day the next starts (a gap of a few days is normal).
  const GAP_MS = 31 * 24 * 3600 * 1000;
  while (i > 0 && new Date(sameChamber[i].start).getTime() - new Date(sameChamber[i - 1].end).getTime() <= GAP_MS) i--;
  return sameChamber[i]?.start ?? current.start;
}

/** Washington office first, then district offices as listed in the dataset. */
export function officesFor(legislator: Legislator, district: RawDistrictOffices | undefined): Office[] {
  const offices: Office[] = [];
  if (legislator.officeAddress) {
    offices.push({ city: 'Washington, DC', address: legislator.officeAddress, phone: legislator.phone });
  }
  for (const o of district?.offices ?? []) {
    if (!o.city || !o.address) continue;
    const street = o.suite ? `${o.address}, ${o.suite}` : o.address;
    offices.push({ city: o.city, address: `${street}, ${o.city}, ${o.state ?? legislator.state} ${o.zip ?? ''}`.trim(), phone: o.phone });
  }
  return offices;
}

/** Public page path, e.g. /senator/adam-schiff or /representative/young-kim. */
export function legislatorPath(l: Pick<Legislator, 'chamber' | 'slug'>): string {
  return `/${l.chamber === 'senate' ? 'senator' : 'representative'}/${l.slug}`;
}

/** Official portrait (public domain) from the unitedstates/images project. */
export function legislatorPhotoUrl(bioguideId: string): string {
  return `https://unitedstates.github.io/images/congress/225x275/${bioguideId}.jpg`;
}

/** Congress's own Bioguide portrait: used when unitedstates/images has no photo yet (new members). */
export function legislatorPhotoFallbackUrl(bioguideId: string): string {
  return `https://bioguide.congress.gov/photo/${bioguideId}.jpg`;
}


export class LegislatorIndex {
  private readonly byState = new Map<string, Legislator[]>();
  private readonly byId = new Map<string, Legislator>();
  private readonly bySlug = new Map<string, Legislator>();

  /** Every current member, with collision-free slugs. */
  readonly all: Legislator[];

  /**
   * `congress` is the Congress these members sit in. District numbers only mean
   * something on that Congress's map, so look addresses up on the same one.
   */
  constructor(members: Legislator[], readonly congress: number = congressAt(new Date())) {
    this.all = [];
    for (const m of members) {
      // Two members can share a name; the second gets the state appended.
      const slug = this.bySlug.has(m.slug) ? `${m.slug}-${m.state.toLowerCase()}` : m.slug;
      const l = slug === m.slug ? m : { ...m, slug };
      this.all.push(l);
      this.bySlug.set(slug, l);
      this.byId.set(l.bioguideId, l);
      const list = this.byState.get(l.state) ?? [];
      list.push(l);
      this.byState.set(l.state, list);
    }
  }

  inState(state: string): Legislator[] {
    return this.byState.get(state.toUpperCase()) ?? [];
  }

  static fromRaw(raw: RawLegislator[], now: Date = new Date()): LegislatorIndex {
    const asOf = membersAsOf(raw, now);
    return new LegislatorIndex(raw.map((r) => mapLegislator(r, asOf)).filter((l): l is Legislator => l !== null), congressAt(asOf));
  }

  /** The two senators plus the House member for a district (0 = at-large). */
  forDistrict(state: string, district: number | string): Legislator[] {
    const d = typeof district === 'string' ? parseInt(district, 10) : district;
    const list = this.byState.get(state.toUpperCase()) ?? [];
    return list.filter((l) => l.chamber === 'senate' || l.district === d);
  }

  byBioguideId(id: string): Legislator | undefined {
    return this.byId.get(id);
  }

  bySlugPath(slug: string): Legislator | undefined {
    return this.bySlug.get(slug);
  }
}
