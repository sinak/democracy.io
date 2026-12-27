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
    if (known * 5 >= rows.length * 4 && copies && denominator) {
      copyShare = Math.round(10 * copies / denominator) * 10;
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

async function lettersFor(db: D1Database, from: string, to: string) {
  const rows: Letter[] = [];
  // Page the result to keep each D1 response small even for long letters.
  for (;;) {
    const page = await db.prepare(`SELECT r.area, r.issue, r.state, r.body, a.label
      FROM report_submissions r LEFT JOIN letter_asks l ON l.batch_id=r.batch_id
      LEFT JOIN asks a ON a.id=l.ask_id
      WHERE ${inRange} GROUP BY r.batch_id ORDER BY r.batch_id LIMIT 500 OFFSET ?3`)
      .bind(from, to, rows.length).all<Letter>();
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
  const active = await db.prepare("SELECT id, slug, name, kind FROM issues WHERE status='active'")
    .all<{ id: string; slug: string; name: string; kind: TopicCount["kind"] }>();
  const topics: TopicCount[] = [];
  for (const { id, ...topic } of active.results) {
    const group = groups.get(id);
    const letters = publish(group?.length ?? 0);
    if (!letters || !total || !group) continue;
    const prior = publish(previous.get(id) ?? 0);
    topics.push({
      ...topic, letters, share: Math.round(100 * letters / total), previous: prior,
      change: prior ? Math.round(100 * (letters - prior) / prior) : null,
      ...breakdown(group),
    });
  }
  const { states, copyShare } = breakdown(rows);
  return { total, states, copyShare, topics: topics.sort((a,b) => byLetters(a,b) || a.name.localeCompare(b.name)) };
}

export async function reportStats(db: D1Database, month: string): Promise<ReportStats> {
  const from = monthStart(month);
  const prior = await db.prepare(`SELECT area, issue, count(*) AS n FROM
    (SELECT area, issue FROM report_submissions WHERE ${inRange} GROUP BY batch_id)
    GROUP BY area, issue`).bind(monthStart(month, -1), from).all<{ area: string; issue: string; n: number }>();
  const previous = new Map<string, number>();
  let last = 0;
  for (const r of prior.results) {
    last += r.n;
    if (month < "2027-02") continue;
    for (const id of [r.area, r.issue]) if (id) previous.set(id, (previous.get(id) ?? 0) + r.n);
  }
  const stats = await topicBreakdowns(db, from, monthStart(month, 1), previous);
  // Jump alerts use issue-level requests too. Monthly editions list them only once, by area.
  for (const topic of stats.topics) if (topic.kind === "issue") topic.asks = [];
  return { month, previous: publish(last), ...stats };
}

export async function reportSuggestions(db: D1Database, month: string) {
  const { results } = await db.prepare(`SELECT i.name, count(DISTINCT batch_id) AS n FROM report_submissions
    JOIN issues i ON i.id=suggestion WHERE ${inRange} GROUP BY suggestion`)
    .bind(monthStart(month), monthStart(month, 1)).all<{ name: string; n: number }>();
  return results.flatMap(({ name, n }) => {
    const letters = publish(n);
    return letters ? [{ name, letters }] : [];
  }).sort(byLetters).slice(0, 6);
}

export function reportCsv(stats: ReportStats) {
  const rows = stats.topics.flatMap(t => t.states.map(s => [t.name, s.state, s.letters]));
  return [["topic", "state", "letters"], ...rows].map(r => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
