// The bills a member has sponsored lately, boiled down for their public page.
// Pure: app/lib/bills.server.ts fetches them from the Congress.gov API and stores them.

export interface Bill {
  /** "H.R. 4821" */
  label: string;
  title: string;
  /** YYYY-MM-DD */
  introduced: string;
  url: string;
  /** Congress.gov's policy area, the same names as our broad topics. */
  area: string | null;
  law: boolean;
}

export interface MemberBills {
  /** Bills introduced in the last two years. */
  total: number;
  /** The policy areas most of them are in, biggest first. */
  areas: Array<{ name: string; count: number }>;
  /** The newest few. */
  recent: Bill[];
  /** Bills of theirs that became law in that time and aren't in `recent`. */
  laws: Bill[];
}

/** One item of the API's member/{id}/sponsored-legislation list. Amendments have no type or title. */
export interface SponsoredItem {
  congress?: number;
  introducedDate?: string;
  latestAction?: { actionDate?: string; text?: string } | null;
  number?: string | number | null;
  policyArea?: { name?: string | null } | null;
  title?: string | null;
  type?: string | null;
}

export const RECENT_BILLS = 3;
const MAX_LAWS = 3;
const MAX_AREAS = 3;

/** The areas with clearly the most bills. One bill isn't "often", and a tie that doesn't fit is left out rather than cut by name. */
function topAreas(bills: Bill[]): MemberBills["areas"] {
  const counts = new Map<string, number>();
  for (const b of bills) if (b.area) counts.set(b.area, (counts.get(b.area) ?? 0) + 1);
  const ranked = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const next = ranked[MAX_AREAS]?.count ?? 0;
  return ranked.slice(0, MAX_AREAS).filter((a) => a.count > Math.max(1, next));
}

// Bills and joint resolutions can become law. Simple and concurrent resolutions can't:
// they're mostly tributes and chamber rules, so they'd crowd out the bills.
const KINDS: Record<string, { label: string; path: string }> = {
  HR: { label: "H.R.", path: "house-bill" },
  S: { label: "S.", path: "senate-bill" },
  HJRES: { label: "H.J.Res.", path: "house-joint-resolution" },
  SJRES: { label: "S.J.Res.", path: "senate-joint-resolution" },
};

function ordinal(n: number): string {
  const v = n % 100;
  return n + (["th", "st", "nd", "rd"][v > 10 && v < 14 ? 0 : v % 10] ?? "th");
}

/** The first day that counts as "the last two years". */
export function billsSince(now: Date): string {
  const d = new Date(now);
  d.setUTCFullYear(d.getUTCFullYear() - 2);
  return d.toISOString().slice(0, 10);
}

function toBill(item: SponsoredItem): Bill | null {
  const kind = KINDS[String(item.type ?? "").toUpperCase()];
  const number = String(item.number ?? "");
  const title = item.title?.trim();
  if (!kind || !title || !/^\d+$/.test(number) || !Number.isInteger(item.congress) || !/^\d{4}-\d{2}-\d{2}/.test(item.introducedDate ?? "")) return null;
  return {
    label: `${kind.label} ${number}`,
    title: title.length > 220 ? title.slice(0, 217).replace(/[\s,;]*\S*$/, "") + "…" : title,
    introduced: item.introducedDate!.slice(0, 10),
    url: `https://www.congress.gov/bill/${ordinal(item.congress!)}-congress/${kind.path}/${number}`,
    area: item.policyArea?.name?.trim() || null,
    law: /^Became (Public|Private) Law/i.test(item.latestAction?.text?.trim() ?? ""),
  };
}

export function summarizeBills(items: SponsoredItem[], now: Date): MemberBills {
  const since = billsSince(now);
  const seen = new Set<string>();
  const bills = items
    .map(toBill)
    // Pages of the list can overlap when a bill is added between requests.
    .filter((b): b is Bill => b !== null && b.introduced >= since && !seen.has(b.url) && Boolean(seen.add(b.url)))
    .sort((a, b) => b.introduced.localeCompare(a.introduced));
  const recent = bills.slice(0, RECENT_BILLS);
  return {
    total: bills.length,
    areas: topAreas(bills),
    recent,
    laws: bills.slice(RECENT_BILLS).filter((b) => b.law).slice(0, MAX_LAWS),
  };
}
