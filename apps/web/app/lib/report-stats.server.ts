import { stateByCode } from "@dio/core";
import { classifyCopies } from "./copies";
import { csvCell } from "./csv";
import { publish } from "./trend";

export interface AskCount {
  label: string;
  letters: number;
}
export interface StateCount { state: string; letters: number }
interface Breakdown {
  states: StateCount[];
  copyShare: number | null;
}
export interface TopicCount extends Breakdown {
  slug: string;
  name: string;
  kind: "policy_area" | "issue";
  letters: number;
  share: number;
  previous: number | null;
  change: number | null;
  asks: AskCount[];
}
export interface ReportStats extends Breakdown {
  month: string;
  total: number | null;
  previous: number | null;
  topics: TopicCount[];
}

export function monthStart(month: string, offset = 0) {
  const d = new Date(month + "-01T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + offset);
  return d.toISOString();
}

interface Letter {
  batch_id: string;
  read: number;
  waiting: number;
  area: string | null;
  issue: string | null;
  state: string | null;
  body: string;
  label: string | null;
}

const byLetters = (a: { letters: number }, b: { letters: number }) => b.letters - a.letters;

// D1 stores UTC ISO timestamps. Keep the index range and check exact
// instants too for imported timestamps with offsets.
export const inRange = `submitted_at >= date(?1,'-1 day') AND submitted_at < date(?2,'+2 days')
  AND julianday(submitted_at) >= julianday(?1) AND julianday(submitted_at) < julianday(?2)`;

function breakdown(rows: Letter[]): Breakdown & { asks: AskCount[] } {
  const states = new Map<string, number>();
  const asks = new Map<string, AskCount>();
  for (const { state, label } of rows) {
    const code = state && stateByCode(state)?.code;
    if (code) states.set(code, (states.get(code) ?? 0) + 1);
    if (label) {
      const key = label.toLowerCase();
      const ask = asks.get(key) ?? { label, letters: 0 };
      ask.letters++;
      asks.set(key, ask);
    }
  }
  let copyShare = null;
  if (rows.length >= 25) {
    const flags = classifyCopies(rows.map(r => r.body));
    const known = flags.filter(f => f !== "unknown").length;
    const copies = publish(flags.filter(f => f === "copy").length);
    const denominator = publish(known);
    if (known * 5 >= rows.length * 4 && denominator) {
      copyShare = copies === null ? 0 : Math.round(10 * copies / denominator) * 10;
    }
  }
  // No remainder buckets. Suppress before sorting or computing any shares.
  return {
    states: [...states].flatMap(([state, n]) => {
      const letters = publish(n);
      return letters ? [{ state, letters }] : [];
    }).sort((a,b) => byLetters(a,b) || a.state.localeCompare(b.state)),
    asks: [...asks.values()].flatMap(a => {
      const letters = publish(a.letters);
      return letters ? [{ ...a, letters }] : [];
    }).sort((a,b) => byLetters(a,b) || a.label.localeCompare(b.label)),
    copyShare,
  };
}

// Each caller supplies its indexed range. A second submitted_at lower bound
// here can make SQLite scan from the privacy cutoff instead of the last 62 days.
export const askEligible = `julianday(submitted_at) >= julianday((SELECT value FROM report_meta WHERE key='asks_since'))
  AND trim(body, char(9,10,13,32)) <> ''`;

async function lettersFor(db: D1Database, from: string, to: string) {
  const rows: Letter[] = [];
  // Page the result to keep each D1 response small even for long letters.
  for (;;) {
    const page = await db.prepare(`SELECT r.batch_id, r.area, r.issue, r.state, r.body, a.label,
      l.batch_id IS NOT NULL AS read,
      CASE WHEN l.batch_id IS NULL AND ${askEligible} THEN 1 ELSE 0 END AS waiting
      FROM report_submissions r LEFT JOIN letter_asks l ON l.batch_id=r.batch_id
      LEFT JOIN asks a ON a.id=l.ask_id
      WHERE ${inRange} AND r.batch_id > ?3 ORDER BY r.batch_id LIMIT 500`)
      .bind(from, to, rows.at(-1)?.batch_id ?? "").all<Letter>();
    rows.push(...page.results);
    if (page.results.length < 500) return rows;
  }
}

export async function topicBreakdowns(db: D1Database, from: string, to: string, previous = new Map<string, number>()) {
  const rows = await lettersFor(db, from, to);
  const total = publish(rows.length);
  const groups = new Map<string, Letter[]>();
  for (const row of rows) {
    for (const id of [row.area, row.issue]) {
      if (!id) continue;
      const group = groups.get(id) ?? [];
      group.push(row);
      groups.set(id, group);
    }
  }
  const active = await db.prepare("SELECT id, slug, name, kind, created_at FROM issues WHERE status='active'")
    .all<{ id: string; slug: string; name: string; created_at: string; kind: TopicCount["kind"] }>();
  const topics: TopicCount[] = [];
  const coverage = new Map<string, { read: number; total: number }>();
  const previousStart = Date.parse(monthStart(from.slice(0, 7), -1));
  for (const { id, created_at, ...topic } of active.results) {
    const group = groups.get(id);
    const letters = publish(group?.length ?? 0);
    if (!letters || !total || !group) continue;
    const partial = topic.kind === "issue" && Date.parse(created_at) > previousStart;
    const prior = partial ? null : publish(previous.get(topic.slug) ?? 0);
    const details = breakdown(group);
    if (letters < 25) details.states = [];
    coverage.set(topic.slug, { read: group.filter(r => r.read).length, total: group.length });
    topics.push({
      ...topic, letters, share: Math.round(100 * letters / total), previous: prior,
      change: prior ? Math.round(100 * (letters - prior) / prior) : null,
      ...details,
    });
  }
  const { states, copyShare } = breakdown(rows);
  topics.sort((a,b) => byLetters(a,b) || a.name.localeCompare(b.name));
  return { stats: { total, states, copyShare, topics }, coverage, waiting: rows.filter(r => r.waiting).length };
}

async function baseline(db: D1Database, month: string) {
  const start = monthStart(month, -1);
  const approved = await db.prepare("SELECT stats FROM monthly_reports WHERE month=? AND status='approved'")
    .bind(start.slice(0, 7)).first<string>("stats");
  const previous = new Map<string, number>();
  if (approved) {
    const snapshot: ReportStats = JSON.parse(approved);
    if (month >= "2027-02") for (const t of snapshot.topics) previous.set(t.slug, t.letters);
    return { total: snapshot.total, previous };
  }
  const prior = await db.prepare(`SELECT area.slug AS area, issue.slug AS issue, count(*) AS n
    FROM report_submissions r LEFT JOIN issues area ON area.id=r.area LEFT JOIN issues issue ON issue.id=r.issue
    WHERE ${inRange} GROUP BY r.area, r.issue`).bind(start, monthStart(month)).all<{ area: string; issue: string; n: number }>();
  let last = 0;
  for (const r of prior.results) {
    last += r.n;
    if (month < "2027-02") continue;
    for (const slug of [r.area, r.issue]) if (slug) previous.set(slug, (previous.get(slug) ?? 0) + r.n);
  }
  return { total: publish(last), previous };
}

export async function countReport(db: D1Database, month: string) {
  const prior = await baseline(db, month);
  const { stats, waiting } = await topicBreakdowns(db, monthStart(month), monthStart(month, 1), prior.previous);
  return { stats: reviewedStats({ month, previous: prior.total, ...stats }), waiting };
}

// Only the requests a reviewer sees may enter a story or survive a merge.
// Keep the full published topic and state series for the CSV and next month.
export function reviewedStats(stats: ReportStats): ReportStats {
  let areas = 0;
  const topics = stats.topics.map(t => {
    if (t.kind !== "policy_area" || !t.asks.length || areas >= 4) return { ...t, asks: [] };
    areas++;
    return { ...t, asks: t.asks.slice(0, 5) };
  });
  return { ...stats, topics };
}

export function pageStats(stats: ReportStats) {
  const { topics, states, ...summary } = reviewedStats(stats);
  return {
    ...summary,
    topics: topics.slice(0, 10).map(({ states, asks, ...topic }) => topic),
    areas: topics.filter(t => t.asks.length).map(({ slug, name, copyShare, asks }) => ({ slug, name, copyShare, asks })),
    states: states.slice(0, 10),
  };
}

export async function reportStats(db: D1Database, month: string): Promise<ReportStats> {
  return (await countReport(db, month)).stats;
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

export function reportCsv(stats: ReportStats) {
  const rows = stats.topics.flatMap(t => t.states.map(s => [t.name, t.kind === "issue" ? "specific issue" : "policy area", s.state, s.letters]));
  return [["topic", "type", "state", "letters"], ...rows].map(r => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
