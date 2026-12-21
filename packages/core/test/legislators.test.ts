import { describe, expect, it } from 'vitest';
import { LegislatorIndex, congressAt, legislatorPath, mapLegislator, officesFor, slugify } from '../src/legislators.ts';
import { stateByCode, stateBySlug } from '../src/states.ts';

const NOW = new Date('2026-12-04T12:00:00Z');

// Shaped like entries in congress-legislators' legislators-current.json.
const raw = [
  {
    id: { bioguide: 'S001150' },
    name: { first: 'Adam', last: 'Schiff', official_full: 'Adam B. Schiff' },
    terms: [
      { type: 'rep' as const, start: '2001-01-03', end: '2003-01-03', state: 'CA', district: 27, party: 'Democrat' },
      { type: 'sen' as const, start: '2024-12-09', end: '2031-01-03', state: 'CA', party: 'Democrat', phone: '202-224-3841' },
    ],
  },
  {
    id: { bioguide: 'P000145' },
    name: { first: 'Alejandro', last: 'Padilla' },
    terms: [{ type: 'sen' as const, start: '2023-01-03', end: '2029-01-03', state: 'CA', party: 'Democrat' }],
  },
  {
    id: { bioguide: 'K000397' },
    name: { first: 'Young', last: 'Kim' },
    terms: [{ type: 'rep' as const, start: '2025-01-03', end: '2027-01-03', state: 'CA', district: 40, party: 'Republican' }],
  },
  {
    id: { bioguide: 'X000001' },
    name: { first: 'Other', last: 'Rep' },
    terms: [{ type: 'rep' as const, start: '2025-01-03', end: '2027-01-03', state: 'CA', district: 41 }],
  },
  {
    id: { bioguide: 'A000001' },
    name: { first: 'At', last: 'Large' },
    terms: [{ type: 'rep' as const, start: '2025-01-03', end: '2027-01-03', state: 'WY', district: 0 }],
  },
  {
    id: { bioguide: 'R000001' },
    name: { first: 'Retired', last: 'Member' },
    terms: [{ type: 'sen' as const, start: '2019-01-03', end: '2025-01-03', state: 'OH' }],
  },
];

describe('mapLegislator', () => {
  it('uses the term in force today, not an earlier one', () => {
    const l = mapLegislator(raw[0], NOW)!;
    expect(l.chamber).toBe('senate');
    expect(l.title).toBe('Sen');
    expect(l.district).toBeNull();
    expect(l.fullName).toBe('Adam B. Schiff');
    expect(l.phone).toBe('202-224-3841');
  });

  it('drops people whose terms have all ended', () => {
    expect(mapLegislator(raw[5], NOW)).toBeNull();
  });
});

describe('LegislatorIndex', () => {
  const index = LegislatorIndex.fromRaw(raw, NOW);

  it("returns a district's House member and both senators", () => {
    expect(index.forDistrict('CA', 40).map((l) => l.bioguideId).sort()).toEqual(['K000397', 'P000145', 'S001150']);
  });

  it('accepts the district as a string, as address lookups return it', () => {
    expect(index.forDistrict('CA', '40')).toHaveLength(3);
  });

  it('matches at-large seats as district 0', () => {
    expect(index.forDistrict('WY', 0).map((l) => l.bioguideId)).toEqual(['A000001']);
  });

  it('finds legislators by public page slug', () => {
    expect(index.bySlugPath('adam-schiff')?.bioguideId).toBe('S001150');
    expect(index.bySlugPath('retired-member')).toBeUndefined();
  });
});

describe('slugify', () => {
  it('strips accents and punctuation', () => {
    expect(slugify('Nydia M. Velázquez')).toBe('nydia-m-velazquez');
    expect(slugify("Beto O'Rourke")).toBe('beto-o-rourke');
  });
});

describe('public pages', () => {
  const index = LegislatorIndex.fromRaw(raw, NOW);

  it('builds chamber-specific paths', () => {
    expect(legislatorPath(index.byBioguideId('S001150')!)).toBe('/senator/adam-schiff');
    expect(legislatorPath(index.byBioguideId('K000397')!)).toBe('/representative/young-kim');
  });

  it('gives a second member with the same name a state-suffixed slug everywhere', () => {
    const twins = LegislatorIndex.fromRaw(
      [
        { id: { bioguide: 'T1' }, name: { first: 'Pat', last: 'Smith' }, terms: [{ type: 'rep' as const, start: '2025-01-03', end: '2027-01-03', state: 'OH', district: 1 }] },
        { id: { bioguide: 'T2' }, name: { first: 'Pat', last: 'Smith' }, terms: [{ type: 'rep' as const, start: '2025-01-03', end: '2027-01-03', state: 'TX', district: 2 }] },
      ],
      NOW,
    );
    expect(twins.byBioguideId('T2')?.slug).toBe('pat-smith-tx');
    expect(twins.inState('TX')[0].slug).toBe('pat-smith-tx');
    expect(twins.all.map((l) => l.slug)).toEqual(['pat-smith', 'pat-smith-tx']);
    expect(twins.bySlugPath('pat-smith')?.bioguideId).toBe('T1');
  });

  it('counts service from the start of an unbroken run in the same chamber', () => {
    const l = mapLegislator(
      {
        id: { bioguide: 'L1' },
        name: { first: 'Long', last: 'Server' },
        terms: [
          { type: 'rep' as const, start: '2013-01-03', end: '2015-01-03', state: 'NY', district: 3 },
          { type: 'rep' as const, start: '2019-01-03', end: '2021-01-03', state: 'NY', district: 3 },
          { type: 'rep' as const, start: '2021-01-03', end: '2023-01-03', state: 'NY', district: 3 },
          { type: 'rep' as const, start: '2023-01-03', end: '2027-01-03', state: 'NY', district: 3 },
        ],
      },
      NOW,
    )!;
    expect(l.servingSince).toBe('2019-01-03');
    // Schiff's earlier House terms don't count toward his Senate service.
    expect(mapLegislator(raw[0], NOW)!.servingSince).toBe('2024-12-09');
  });

  it('lists the Washington office first, then district offices', () => {
    const schiff = index.byBioguideId('S001150')!;
    const offices = officesFor(
      { ...schiff, officeAddress: '437 Russell Senate Office Building Washington DC 20510' },
      { id: { bioguide: 'S001150' }, offices: [{ city: 'Los Angeles', state: 'CA', address: '11111 Santa Monica Blvd', suite: 'Suite 915', zip: '90025', phone: '310-914-7300' }, { city: 'Nowhere' }] },
    );
    expect(offices.map((o) => o.city)).toEqual(['Washington, DC', 'Los Angeles']);
    expect(offices[1].address).toBe('11111 Santa Monica Blvd, Suite 915, Los Angeles, CA 90025');
  });
});

describe('states', () => {
  it('maps codes and slugs both ways', () => {
    expect(stateByCode('ny')?.slug).toBe('new-york');
    expect(stateBySlug('district-of-columbia')?.delegateOnly).toBe(true);
    expect(stateBySlug('narnia')).toBeUndefined();
  });
});

describe('congressAt', () => {
  it('starts each Congress on January 3 of an odd year', () => {
    expect(congressAt(new Date('2025-01-02T23:59:59Z'))).toBe(118);
    expect(congressAt(new Date('2025-01-03T00:00:00Z'))).toBe(119);
    expect(congressAt(new Date('2026-12-21T18:00:00Z'))).toBe(119);
    expect(congressAt(new Date('2027-01-02T23:59:59Z'))).toBe(119);
    expect(congressAt(new Date('2027-01-03T00:00:00Z'))).toBe(120);
    expect(congressAt(new Date('2028-06-01T00:00:00Z'))).toBe(120);
  });
});

describe('a new Congress', () => {
  const term = (type: 'rep' | 'sen', start: string, end: string, state: string, district?: number) => ({ type, start: `${start}-01-03`, end: `${end}-01-03`, state, district });
  const person = (bioguide: string, ...terms: ReturnType<typeof term>[]) => ({ id: { bioguide }, name: { first: 'Rep', last: bioguide }, terms });
  const stays = person('STAYS', term('rep', '2025', '2027', 'TX', 1));
  const senator = person('SENATOR', term('sen', '2025', '2031', 'TX'));
  // What the dataset holds until someone updates it, and after: departed members are gone, new terms are in.
  const before = [stays, person('LEAVES', term('rep', '2025', '2027', 'TX', 2)), senator, person('LEAVESSEN', term('sen', '2021', '2027', 'TX'))];
  const after = [
    person('STAYS', ...stays.terms, term('rep', '2027', '2029', 'TX', 9)),
    person('NEW', term('rep', '2027', '2029', 'TX', 2)),
    senator,
    person('NEWSEN', term('sen', '2027', '2033', 'TX')),
  ];
  const ids = (raw: typeof before, now: string) => {
    const index = LegislatorIndex.fromRaw(raw, new Date(now));
    return [index.congress, ...index.all.map((l) => l.bioguideId)];
  };

  it('keeps the old members, and the old map, until the new ones are in the dataset', () => {
    const old = [119, 'STAYS', 'LEAVES', 'SENATOR', 'LEAVESSEN'];
    expect(ids(before, '2027-01-02T23:59:59Z')).toEqual(old);
    expect(ids(before, '2027-01-03T00:00:00Z')).toEqual(old);
    expect(ids(before, '2027-01-06T12:00:00Z')).toEqual(old);
  });

  it('switches members and map together when they are', () => {
    expect(ids(after, '2027-01-04T03:21:00Z')).toEqual([120, 'STAYS', 'NEW', 'SENATOR', 'NEWSEN']);
    const index = LegislatorIndex.fromRaw(after, new Date('2027-01-04T03:21:00Z'));
    expect(index.byBioguideId('STAYS')?.district).toBe(9);
  });

  it("isn't fooled by the one House seat with a four-year term (Puerto Rico's)", () => {
    const commissioner = person('PR', term('rep', '2025', '2029', 'PR', 0));
    expect(ids([...before, commissioner], '2027-01-03T12:00:00Z')[0]).toBe(119);
    expect(ids([...after, commissioner], '2027-01-04T03:21:00Z')[0]).toBe(120);
  });

  it('stays on the new Congress as seats fall vacant', () => {
    expect(ids(after.filter((r) => r.id.bioguide !== 'NEW'), '2028-11-01T00:00:00Z')).toEqual([120, 'STAYS', 'SENATOR', 'NEWSEN']);
  });
});
