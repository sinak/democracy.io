// Current members of Congress, from the public unitedstates/congress-legislators
// dataset (JSON edition). Ported from backend/src/services/congress-legislators.ts
// and backend/src/dio/legislator-search.ts on master.

export const LEGISLATORS_JSON_URL = 'https://unitedstates.github.io/congress-legislators/legislators-current.json';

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
  };
}

export class LegislatorIndex {
  private readonly byState = new Map<string, Legislator[]>();
  private readonly byId = new Map<string, Legislator>();
  private readonly bySlug = new Map<string, Legislator>();

  readonly all: Legislator[];

  constructor(all: Legislator[]) {
    this.all = all;
    for (const l of all) {
      const list = this.byState.get(l.state) ?? [];
      list.push(l);
      this.byState.set(l.state, list);
      this.byId.set(l.bioguideId, l);
      // Two members can share a name; the second gets the state appended.
      const slug = this.bySlug.has(l.slug) ? `${l.slug}-${l.state.toLowerCase()}` : l.slug;
      this.bySlug.set(slug, { ...l, slug });
      if (slug !== l.slug) this.byId.set(l.bioguideId, { ...l, slug });
    }
  }

  static fromRaw(raw: RawLegislator[], now: Date = new Date()): LegislatorIndex {
    return new LegislatorIndex(raw.map((r) => mapLegislator(r, now)).filter((l): l is Legislator => l !== null));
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
