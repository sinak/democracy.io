// Keeps member_bills filled from the Congress.gov API. Pages only read the table, so
// a slow or broken API never slows or breaks a legislator's page.
import { billsSince, summarizeBills, type MemberBills, type SponsoredItem } from "./bills";

const DEFAULT_BASE = "https://api.congress.gov/v3";
const PAGE_SIZE = 250;
/** Enough for two years of the most prolific senators, amendments included. */
const MAX_PAGES = 6;
// Later pages of a long list have taken 15 seconds.
const TIMEOUT_MS = 30_000;
const HOUR_MS = 3600_000;
const REFRESH_MS = 22 * HOUR_MS;
const RETRY_MS = 3 * HOUR_MS;
/** Members per hourly run: everyone within about 9 hours, then about once a day. */
const BATCH = 60;
const CONCURRENCY = 4;
/** Give up on this hour's run after this many failures: the API is down or the key is bad. */
const MAX_FAILURES = 5;

export interface CongressApi {
  apiKey?: string;
  baseUrl?: string;
}

/** Null when the API doesn't know the member. */
async function sponsoredBy(id: string, api: CongressApi, now: Date, fetchImpl: typeof fetch): Promise<SponsoredItem[] | null> {
  const since = billsSince(now);
  const items: SponsoredItem[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`${(api.baseUrl ?? DEFAULT_BASE).replace(/\/$/, "")}/member/${id}/sponsored-legislation`);
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", String(PAGE_SIZE));
    url.searchParams.set("offset", String(page * PAGE_SIZE));
    const res = await fetchImpl(url, { headers: { "X-Api-Key": api.apiKey ?? "" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Congress.gov API answered HTTP ${res.status}`);
    const list = ((await res.json()) as { sponsoredLegislation?: SponsoredItem[] }).sponsoredLegislation;
    if (!Array.isArray(list)) throw new Error("Congress.gov API's answer has no sponsoredLegislation list");
    items.push(...list);
    // Only roughly newest first: an old bill can sit among new ones, so stop at a page that's all old.
    if (list.length < PAGE_SIZE || list.every((x) => (x.introducedDate ?? "") < since)) break;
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
  const { results } = await db.prepare("SELECT bioguide_id AS id, next_fetch_at AS next, data IS NOT NULL AS known FROM member_bills").all<{ id: string; next: string; known: number }>();
  const next = new Map(results.map((r) => [r.id, r.next]));
  const known = new Set(results.filter((r) => r.known).map((r) => r.id));
  const due = ids
    .filter((id) => (next.get(id) ?? "") <= now.toISOString())
    .sort((a, b) => (next.get(a) ?? "").localeCompare(next.get(b) ?? ""))
    .slice(0, batch);
  const at = (ms: number) => new Date(now.getTime() + ms).toISOString();
  const errors: string[] = [];
  let done = 0;

  // Keeps the bills we have.
  const postpone = (id: string, ms: number) =>
    db
      .prepare("INSERT INTO member_bills (bioguide_id, next_fetch_at) VALUES (?1, ?2) ON CONFLICT (bioguide_id) DO UPDATE SET next_fetch_at = ?2")
      .bind(id, at(ms))
      .run();

  const worker = async () => {
    for (let id = due.shift(); id && errors.length < MAX_FAILURES; id = due.shift()) {
      try {
        const items = await sponsoredBy(id, api, now, fetchImpl);
        if (!items) {
          if (known.has(id)) throw new Error("Congress.gov API no longer knows a member it listed before");
          // Someone brand new, not in the API for the first few days.
          await postpone(id, REFRESH_MS);
          done++;
          continue;
        }
        const data = JSON.stringify(summarizeBills(items, now));
        await db
          .prepare("INSERT INTO member_bills (bioguide_id, data, next_fetch_at) VALUES (?1, ?2, ?3) ON CONFLICT (bioguide_id) DO UPDATE SET data = ?2, next_fetch_at = ?3")
          .bind(id, data, at(REFRESH_MS))
          .run();
        done++;
      } catch (err) {
        errors.push((err as Error).message);
        // Let the others go first next time.
        await postpone(id, RETRY_MS);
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
