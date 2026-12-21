// Keeps member_bills filled from the Congress.gov API. Pages only read the table, so
// a slow or broken API never slows or breaks a legislator's page.
import { billsSince, summarizeBills, type MemberBills, type SponsoredItem } from "./bills";

const DEFAULT_BASE = "https://api.congress.gov/v3";
const PAGE_SIZE = 250;
/** Enough for two years of the most prolific senators, amendments included. */
const MAX_PAGES = 6;
const TIMEOUT_MS = 20_000;
const HOUR_MS = 3600_000;
const REFRESH_MS = 22 * HOUR_MS;
const RETRY_MS = 3 * HOUR_MS;
/** Members per hourly run: everyone within about 9 hours, then about once a day. */
const BATCH = 60;
const CONCURRENCY = 5;
/** Give up on this hour's run after this many failures: the API is down or the key is bad. */
const MAX_FAILURES = 5;

export interface CongressApi {
  apiKey?: string;
  baseUrl?: string;
}

async function sponsoredBy(id: string, api: CongressApi, now: Date, fetchImpl: typeof fetch): Promise<SponsoredItem[]> {
  const since = billsSince(now);
  const items: SponsoredItem[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`${(api.baseUrl ?? DEFAULT_BASE).replace(/\/$/, "")}/member/${id}/sponsored-legislation`);
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", String(PAGE_SIZE));
    url.searchParams.set("offset", String(page * PAGE_SIZE));
    const res = await fetchImpl(url, { headers: { "X-Api-Key": api.apiKey ?? "" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    // A brand-new member isn't in the API for the first few days: no bills yet.
    if (res.status === 404) return items;
    if (!res.ok) throw new Error(`Congress.gov API answered HTTP ${res.status}`);
    const list = ((await res.json()) as { sponsoredLegislation?: SponsoredItem[] }).sponsoredLegislation;
    if (!Array.isArray(list)) throw new Error("Congress.gov API's answer has no sponsoredLegislation list");
    items.push(...list);
    // Newest first, so a page that ends before our two years start is the last one we need.
    const oldest = list.at(-1)?.introducedDate;
    if (list.length < PAGE_SIZE || (oldest && oldest < since)) break;
  }
  return items;
}

/** Refreshes the members most overdue. Throws at the end if any failed, so the cron can report it. */
export async function refreshMemberBills(
  db: D1Database,
  ids: string[],
  api: CongressApi,
  { now = new Date(), batch = BATCH, fetchImpl = fetch }: { now?: Date; batch?: number; fetchImpl?: typeof fetch } = {},
): Promise<number> {
  if (!api.apiKey || ids.length === 0) return 0;
  const { results } = await db.prepare("SELECT bioguide_id AS id, next_fetch_at AS next FROM member_bills").all<{ id: string; next: string }>();
  const next = new Map(results.map((r) => [r.id, r.next]));
  const due = ids
    .filter((id) => (next.get(id) ?? "") <= now.toISOString())
    .sort((a, b) => (next.get(a) ?? "").localeCompare(next.get(b) ?? ""))
    .slice(0, batch);
  const at = (ms: number) => new Date(now.getTime() + ms).toISOString();
  const errors: string[] = [];
  let done = 0;

  const worker = async () => {
    for (let id = due.shift(); id && errors.length < MAX_FAILURES; id = due.shift()) {
      try {
        const data = JSON.stringify(summarizeBills(await sponsoredBy(id, api, now, fetchImpl), now));
        await db
          .prepare("INSERT INTO member_bills (bioguide_id, data, next_fetch_at) VALUES (?1, ?2, ?3) ON CONFLICT (bioguide_id) DO UPDATE SET data = ?2, next_fetch_at = ?3")
          .bind(id, data, at(REFRESH_MS))
          .run();
        done++;
      } catch (err) {
        errors.push((err as Error).message);
        // Keep what we have, and let the others go first next time.
        await db
          .prepare("INSERT INTO member_bills (bioguide_id, next_fetch_at) VALUES (?1, ?2) ON CONFLICT (bioguide_id) DO UPDATE SET next_fetch_at = ?2")
          .bind(id, at(RETRY_MS))
          .run();
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  if (errors.length) throw new Error(`${errors.length} of ${errors.length + done} members failed: ${errors[0]}`);
  return done;
}

export async function billsFor(db: D1Database, bioguideId: string): Promise<MemberBills | null> {
  const row = await db.prepare("SELECT data FROM member_bills WHERE bioguide_id = ?").bind(bioguideId).first<{ data: string | null }>();
  return row?.data ? (JSON.parse(row.data) as MemberBills) : null;
}

/** Congress.gov policy area name → our topic page's slug, for the areas that have a page. */
export async function areaSlugs(db: D1Database): Promise<Record<string, string>> {
  const { results } = await db.prepare("SELECT name, slug FROM issues WHERE kind = 'policy_area' AND status = 'active'").all<{ name: string; slug: string }>();
  return Object.fromEntries(results.map((r) => [r.name, r.slug]));
}
