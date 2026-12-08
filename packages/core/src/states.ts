// U.S. states and territories that elect members of Congress, with the URL
// segment used by the public state pages (e.g. /legislators/new-york).

export interface UsState {
  code: string;
  name: string;
  slug: string;
  /** True for territories and DC, which have a non-voting delegate and no senators. */
  delegateOnly: boolean;
}

const RAW: Array<[string, string, boolean?]> = [
  ['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'], ['CA', 'California'],
  ['CO', 'Colorado'], ['CT', 'Connecticut'], ['DE', 'Delaware'], ['FL', 'Florida'], ['GA', 'Georgia'],
  ['HI', 'Hawaii'], ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'], ['IA', 'Iowa'],
  ['KS', 'Kansas'], ['KY', 'Kentucky'], ['LA', 'Louisiana'], ['ME', 'Maine'], ['MD', 'Maryland'],
  ['MA', 'Massachusetts'], ['MI', 'Michigan'], ['MN', 'Minnesota'], ['MS', 'Mississippi'], ['MO', 'Missouri'],
  ['MT', 'Montana'], ['NE', 'Nebraska'], ['NV', 'Nevada'], ['NH', 'New Hampshire'], ['NJ', 'New Jersey'],
  ['NM', 'New Mexico'], ['NY', 'New York'], ['NC', 'North Carolina'], ['ND', 'North Dakota'], ['OH', 'Ohio'],
  ['OK', 'Oklahoma'], ['OR', 'Oregon'], ['PA', 'Pennsylvania'], ['RI', 'Rhode Island'], ['SC', 'South Carolina'],
  ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'], ['UT', 'Utah'], ['VT', 'Vermont'],
  ['VA', 'Virginia'], ['WA', 'Washington'], ['WV', 'West Virginia'], ['WI', 'Wisconsin'], ['WY', 'Wyoming'],
  ['DC', 'District of Columbia', true], ['PR', 'Puerto Rico', true], ['GU', 'Guam', true],
  ['VI', 'U.S. Virgin Islands', true], ['AS', 'American Samoa', true], ['MP', 'Northern Mariana Islands', true],
];

export const US_STATES: UsState[] = RAW.map(([code, name, delegateOnly]) => ({
  code,
  name,
  slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''),
  delegateOnly: delegateOnly ?? false,
}));

const BY_CODE = new Map(US_STATES.map((s) => [s.code, s]));
const BY_SLUG = new Map(US_STATES.map((s) => [s.slug, s]));

export function stateByCode(code: string): UsState | undefined {
  return BY_CODE.get(code.toUpperCase());
}

export function stateBySlug(slug: string): UsState | undefined {
  return BY_SLUG.get(slug.toLowerCase());
}
