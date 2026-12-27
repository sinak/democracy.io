import { stateByCode } from "@dio/core";
import { groupLetters, normalizeLetter, type Campaign } from "./copies";
import { csvCell } from "./csv";
import { publish } from "./trend";

export interface AskCount {
  label: string;
  letters: number;
}
export interface StateCount { state: string; letters: number }
export interface TopicCount {
  states: StateCount[];
  slug: string;
  name: string;
  kind: "policy_area" | "issue";
  letters: number;
  share: number;
  previous: number | null;
  change: number | null;
  asks: AskCount[];
}
export const groups = ["written", "campaign"] as const;
export type Group = typeof groups[number];
export interface CampaignCount {
  kind: "Democracy.io campaign" | "Copied letter";
  name: string;
  area: string;
  letters: number;
  campaignId?: string;
}
export interface GroupStats {
  total: number | null;
  previous: number | null;
  change: number | null;
  topics: TopicCount[];
}
export interface ReportStats {
  month: string;
  total: number | null;
  hasUnknown: boolean;
  written: GroupStats & { states: StateCount[] };
  campaign: GroupStats & { campaigns: CampaignCount[] };
}

export function monthStart(month: string, offset = 0) {
  const d = new Date(month + "-01T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + offset);
  return d.toISOString();
}

interface Letter {
  batch_id: string;
  campaign_id: string | null;
  current: number;
  read: number;
  waiting: number;
  area: string | null;
  issue: string | null;
  state: string | null;
  text: string;
  label: string | null;
}

const byLetters = (a: { letters: number }, b: { letters: number }) => b.letters - a.letters;

/** Both counts must already be published. */
export function percentChange(current: number | null, previous: number | null) {
  if (current === null || previous === null || previous < 50) return null;
  return Math.round(100 * (current - previous) / previous);
}

// D1 stores UTC ISO timestamps. Keep the index range and check exact
// instants too for imported timestamps with offsets.
export const inRange = `submitted_at >= date(?1,'-1 day') AND submitted_at < date(?2,'+2 days')
  AND julianday(submitted_at) >= julianday(?1) AND julianday(submitted_at) < julianday(?2)`;

function requests(rows: Letter[]) {
  const asks = new Map<string, AskCount>();
  for (const { label } of rows) {
    if (label) {
      const key = label.toLowerCase();
      const ask = asks.get(key) ?? { label, letters: 0 };
      ask.letters++;
      asks.set(key, ask);
    }
  }
  return [...asks.values()];
}

function stateCounts(rows: Letter[]) {
  const states = new Map<string, number>();
  for (const { state } of rows) {
    const code = state && stateByCode(state)?.code;
    if (code) states.set(code, (states.get(code) ?? 0) + 1);
  }
  return [...states].flatMap(([state, n]) => {
    const letters = publish(n);
    return letters ? [{ state, letters }] : [];
  }).sort((a,b) => byLetters(a,b) || a.state.localeCompare(b.state));
}

function breakdown(rows: Letter[]) {
  // No remainder buckets. Suppress before sorting.
  return {
    states: stateCounts(rows),
    asks: requests(rows).flatMap(a => {
      const letters = publish(a.letters);
      return letters ? [{ ...a, letters }] : [];
    }).sort((a,b) => byLetters(a,b) || a.label.localeCompare(b.label)),
  };
}

// Each caller supplies its indexed range. A second submitted_at lower bound
// here can make SQLite scan from the privacy cutoff instead of the last 62 days.
export const askEligible = `julianday(submitted_at) >= julianday((SELECT value FROM report_meta WHERE key='asks_since'))
  AND trim(body, char(9,10,13,32)) <> ''`;

async function lettersFor(db: D1Database, from: string, to: string) {
  const rows: Letter[] = [];
  const texts = new Map<string, string>();
  const lookback = new Date(Date.parse(from) - 14 * 86400_000).toISOString();
  // Page the result to keep each D1 response small even for long letters.
  for (;;) {
    const page = await db.prepare(`SELECT r.batch_id, r.campaign_id, julianday(r.submitted_at) >= julianday(?4) AS current, r.area, r.issue, r.state, r.body, a.label,
      l.batch_id IS NOT NULL AS read,
      CASE WHEN l.batch_id IS NULL AND ${askEligible} THEN 1 ELSE 0 END AS waiting
      FROM report_submissions r LEFT JOIN letter_asks l ON l.batch_id=r.batch_id
      LEFT JOIN asks a ON a.id=l.ask_id
      WHERE ${inRange} AND r.batch_id > ?3 ORDER BY r.batch_id LIMIT 500`)
      .bind(lookback, to, rows.at(-1)?.batch_id ?? "", from).all<Letter & { body: string }>();
    for (const { body, ...row } of page.results) {
      // Identical copies share one string. The original is dropped here.
      const text = normalizeLetter(body);
      if (!texts.has(text)) texts.set(text, text);
      rows.push({ ...row, text: texts.get(text)! });
    }
    if (page.results.length < 500) return rows;
  }
}

type Topic = Pick<TopicCount, "slug" | "name" | "kind"> & { id: string; created_at: string };

export async function periodLetters(db: D1Database, from: string, to: string) {
  const rows = await lettersFor(db, from, to);
  const matches = groupLetters(rows);
  const written: Letter[] = [];
  const campaign: Letter[] = [];
  const unknown: Letter[] = [];
  const campaigns = new Map<Campaign, Letter[]>();
  rows.forEach((row, i) => {
    if (!row.current) return;
    const match = matches[i];
    if (match === "unknown") unknown.push(row);
    else if (match === "written") written.push(row);
    else {
      campaign.push(row);
      const letters = campaigns.get(match) ?? [];
      letters.push(row);
      campaigns.set(match, letters);
    }
  });
  const active = await db.prepare("SELECT id, slug, name, kind, created_at FROM issues WHERE status='active'").all<Topic>();
  const topics = new Map(active.results.map(t => [t.id, t]));
  return { written, campaign, campaigns, unknown, topics };
}

type Period = Awaited<ReturnType<typeof periodLetters>>;

function campaignDetails(period: Period, id: string | null, rows: Letter[]) {
  const areas = new Map<string, number>();
  for (const row of rows) {
    const name = row.area && period.topics.get(row.area)?.name;
    if (name) areas.set(name, (areas.get(name) ?? 0) + 1);
  }
  const area = [...areas].sort(([a,x],[b,y]) => y - x || a.localeCompare(b))[0]?.[0] ?? "Other";
  // Select the most common label before rounding can tie two different
  // counts. A label still needs enough letters to be public.
  const top = requests(rows).sort((a,b) => byLetters(a,b) || a.label.localeCompare(b.label))[0];
  // Only a request most of the letters read made can name the whole campaign.
  const named = top && publish(top.letters) && top.letters * 2 > rows.filter(r => r.read).length;
  const name = named ? top.label : area;
  return id === null ? { kind: "Copied letter" as const, name, area }
    : { kind: "Democracy.io campaign" as const, name, area, campaignId: id };
}

function listCampaigns(period: Period) {
  const campaigns: CampaignCount[] = [];
  for (const [{ id }, rows] of period.campaigns) {
    const letters = publish(rows.length, 25);
    if (letters) campaigns.push({ ...campaignDetails(period, id, rows), letters });
  }
  return campaigns.sort((a,b) => byLetters(a,b) || a.name.localeCompare(b.name));
}

// Only the authenticated reviewer sees the live, unsuppressed counts.
export async function liveCounts(db: D1Database, month: string) {
  const p = await periodLetters(db, monthStart(month), monthStart(month, 1));
  const campaigns = [...p.campaigns].map(([{ id }, rows]) => ({
    ...campaignDetails(p, id, rows), letters: rows.length,
  })).sort(byLetters);
  return { written: p.written.length, campaign: p.campaign.length, unknown: p.unknown.length, campaigns };
}

function groupStats(p: Period, group: Group, month: string, prior?: GroupStats): GroupStats {
  const total = publish(p[group].length);
  const previous = prior?.total ?? null;
  const byTopic = new Map<string, Letter[]>();
  for (const row of p[group]) {
    for (const id of [row.area, row.issue]) {
      if (!id) continue;
      const rows = byTopic.get(id) ?? [];
      rows.push(row);
      byTopic.set(id, rows);
    }
  }
  const baseline = new Map(prior?.topics.map(t => [t.slug, t.letters]));
  const previousStart = Date.parse(monthStart(month, -1));
  const topics: TopicCount[] = [];
  for (const [id, rows] of byTopic) {
    const meta = p.topics.get(id);
    const letters = publish(rows.length);
    if (!meta || !letters || !total) continue;
    const { slug, name, kind } = meta;
    const partial = kind === "issue" && Date.parse(meta.created_at) > previousStart;
    const prev = month < "2027-02" || partial ? null : baseline.get(slug) ?? null;
    const { states, asks } = breakdown(rows);
    topics.push({
      slug, name, kind, letters, share: Math.round(100 * letters / total),
      previous: prev, change: percentChange(letters, prev),
      states: letters >= 25 ? states : [], asks: kind === "policy_area" ? asks : [],
    });
  }
  topics.sort((a,b) => byLetters(a,b) || a.name.localeCompare(b.name));
  return { total, previous, change: percentChange(total, previous), topics };
}

async function baseline(db: D1Database, month: string): Promise<Record<Group, GroupStats>> {
  const start = monthStart(month, -1);
  const prior = start.slice(0, 7);
  const approved = await db.prepare("SELECT stats FROM monthly_reports WHERE month=? AND status='approved'")
    .bind(prior).first<string>("stats");
  if (approved) return JSON.parse(approved);
  const p = await periodLetters(db, start, monthStart(month));
  return { written: groupStats(p, "written", prior), campaign: groupStats(p, "campaign", prior) };
}

export async function countReport(db: D1Database, month: string) {
  const prior = await baseline(db, month);
  const p = await periodLetters(db, monthStart(month), monthStart(month, 1));
  const written = { ...groupStats(p, "written", month, prior.written), states: stateCounts(p.written) };
  const campaign = { ...groupStats(p, "campaign", month, prior.campaign), campaigns: listCampaigns(p) };
  const total = written.total && campaign.total ? publish(p.written.length + p.campaign.length) : null;
  const waiting = groups.reduce((n, group) => n + p[group].filter(r => r.waiting).length, 0);
  return { stats: reviewedStats({ month, written, campaign, total, hasUnknown: !!p.unknown.length }), waiting };
}

// Keep the full published topic and state series for the CSV and next month.
// Only the requests a reviewer sees may enter a story or survive a merge.
export function reviewedStats(stats: ReportStats): ReportStats {
  function reviewedTopics(group: Group) {
    let areas = 0;
    return stats[group].topics.map(t => {
      if (t.kind !== "policy_area" || !t.asks.length || areas >= 4) return { ...t, asks: [] };
      areas++;
      return { ...t, asks: t.asks.slice(0, 5) };
    });
  }
  return {
    ...stats, written: { ...stats.written, topics: reviewedTopics("written") },
    campaign: { ...stats.campaign, topics: reviewedTopics("campaign") },
  };
}

export function publicCampaign({ kind, name, area, letters }: CampaignCount) {
  return { kind, name, area, letters };
}

export async function reportStats(db: D1Database, month: string): Promise<ReportStats> {
  return (await countReport(db, month)).stats;
}

export function reportCsv(stats: ReportStats) {
  const rows = groups.flatMap(group => stats[group].topics.flatMap(t => t.states.map(s =>
    [t.name, t.kind === "issue" ? "specific issue" : "policy area", group, s.state, s.letters])));
  return [["topic", "type", "group", "state", "letters"], ...rows].map(r => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export async function reportSuggestions(db: D1Database, month: string) {
  const { results } = await db.prepare(`SELECT i.name, count(*) AS n FROM report_submissions
    JOIN issues i ON i.id=suggestion WHERE ${inRange} GROUP BY suggestion`)
    .bind(monthStart(month), monthStart(month, 1)).all<{ name: string; n: number }>();
  return results.flatMap(({ name, n }) => {
    const letters = publish(n);
    return letters ? [{ name, letters }] : [];
  }).sort(byLetters).slice(0, 6);
}

export function jumpDetails(period: Period, topic: Topic) {
  const matches = (r: Letter) => r.area === topic.id || r.issue === topic.id;
  const written = period.written.filter(matches);
  const campaign = period.campaign.filter(matches);
  const all = [...written, ...campaign, ...period.unknown.filter(matches)];
  // Choose before rounding, which can make two campaigns look equal.
  const [top] = [...period.campaigns].map(([{ id }, rows]) => ({ id, rows: rows.filter(matches) }))
    .sort((a, b) => b.rows.length - a.rows.length);
  const letters = top && publish(top.rows.length, 25);
  const largest = letters ? { ...campaignDetails(period, top.id, top.rows), letters } : undefined;
  return {
    ...breakdown(all), written: publish(written.length), campaign: publish(campaign.length), unknown: publish(all.length - written.length - campaign.length), largest,
    read: all.filter(r => r.read).length, total: all.length,
  };
}
