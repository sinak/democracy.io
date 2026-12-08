import { describe, expect, it } from 'vitest';
import { LegislatorIndex, mapLegislator, slugify } from '../src/legislators.ts';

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
