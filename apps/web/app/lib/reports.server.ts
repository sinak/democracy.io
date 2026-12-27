import { productionSite, sendOnce, type AlertEnv } from "./alerts.server";
import { asksPending } from "./asks.server";
import { getUser } from "./auth.server";
import { signValue, verifyValue } from "./crypto.server";
import { isAdmin } from "./issues.server";
import { monthStart, reportStats, type ReportStats } from "./report-stats.server";
import { cleanText, writeStory, type Story, type StoryConfig } from "./report-story.server";
import { publish } from "./trend";

export interface Listing {
  month: string;
  status: "approved" | "draft";
  publish_at: string | null;
  headline: string;
  dek: string;
  updated_at: string;
}
export interface Edition extends Listing, Story {
  stats: ReportStats;
  model: string;
}
const visible = "status='approved' AND publish_at <= ?";
export const cacheReports = "public, max-age=300, s-maxage=900";
const missing = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "private, no-store" } });

export async function requireReportsAdmin(env: AlertEnv, request: Request) {
  if (!isAdmin(await getUser(env.DB, request), env.ADMIN_EMAIL)) throw missing();
}

export async function hasReports(db: D1Database) {
  return !!await db.prepare(`SELECT 1 FROM monthly_reports WHERE ${visible} LIMIT 1`).bind(new Date().toISOString()).first();
}

export async function listReports(db: D1Database, admin = false, now = new Date()) {
  const q = db.prepare(`SELECT month,status,publish_at,headline,dek,updated_at FROM monthly_reports
    ${admin ? "" : "WHERE " + visible} ORDER BY month DESC`);
  return (await (admin ? q : q.bind(now.toISOString())).all<Listing>()).results;
}

export async function getReport(db: D1Database, month: string, admin = false, now = new Date()): Promise<Edition | null> {
  const q = db.prepare(`SELECT * FROM monthly_reports WHERE month=? ${admin ? "" : "AND " + visible}`);
  const row = await (admin ? q.bind(month) : q.bind(month, now.toISOString()))
    .first<Listing & { story: string; stats: string; model: string }>();
  if (!row) return null;
  const { story, stats, ...fields } = row;
  return { ...fields, ...JSON.parse(story), stats: JSON.parse(stats) };
}

const previewKind = "report-preview";
export function previewToken(secret: string, month: string, now = Date.now()) {
  return signValue(secret, { kind: previewKind, month }, 14 * 86400, now);
}

export async function readReport(env: { DB: D1Database; SESSION_SECRET?: string }, month: string, token: string | null, now = new Date()) {
  if (token !== null) {
    const v = env.SESSION_SECRET && await verifyValue<{ kind: string; month: string }>(env.SESSION_SECRET, token, now.getTime());
    if (!v || v.kind !== previewKind || v.month !== month) throw missing();
  }
  const r = await getReport(env.DB, month, token !== null, now);
  if (!r) throw missing();
  // Don't serialize the model, validation material or the scheduled release time.
  const { headline, dek, sections, stats } = r;
  return { month, headline, dek, sections, stats, briefs: r.briefs.map(({ slug, sources }) => ({ slug, sources })) };
}

export function finishedMonth(month: string, now = new Date()) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month < now.toISOString().slice(0, 7);
}

/** First Tuesday at 9am in New York, including daylight time. */
export function releaseTime(month: string) {
  const d = new Date(monthStart(month, 1));
  d.setUTCDate(1 + (2 - d.getUTCDay() + 7) % 7);
  d.setUTCHours(14);
  const localHour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(d));
  d.setUTCHours(14 + 9 - localHour);
  return d;
}

function content(r: Story & { stats: ReportStats; model: string }) {
  return [r.headline, r.dek, JSON.stringify({ sections: r.sections, briefs: r.briefs }), JSON.stringify(r.stats), r.model];
}

async function replaceDraft(db: D1Database, month: string, revision: string, values: string[]) {
  return (await db.prepare(`UPDATE monthly_reports SET headline=?,dek=?,story=?,stats=?,model=?,updated_at=?
    WHERE month=? AND status='draft' AND updated_at=?`)
    .bind(...values, new Date().toISOString(), month, revision).run()).meta.changes > 0;
}

export async function draftReport(db: D1Database, month: string, cfg: StoryConfig,
  { now = new Date(), revision = "", fetchImpl = fetch } = {}) {
  if (!finishedMonth(month, now)) return false;
  const existing = await getReport(db, month, true);
  if (existing ? existing.status !== "draft" || existing.updated_at !== revision : revision) return false;
  const stats = await reportStats(db, month);
  const story = await writeStory(db, stats, cfg, now, fetchImpl);
  const values = content({ ...story, stats });
  if (revision) return replaceDraft(db, month, revision, values);
  return (await db.prepare(`INSERT INTO monthly_reports(month,headline,dek,story,stats,model)
    VALUES (?,?,?,?,?,?) ON CONFLICT(month) DO NOTHING`).bind(month, ...values).run()).meta.changes > 0;
}

export async function saveReport(db: D1Database, r: Edition, form: FormData) {
  const field = (key: string, max: number) => cleanText(form.get(key), max);
  r.headline = field("headline", 100);
  r.dek = field("dek", 260);
  if (!r.headline || !r.dek) return false;
  for (const [i, section] of r.sections.entries()) {
    section.heading = field(`heading-${i}`, 100);
    section.paragraphs = section.paragraphs.map((_, j) => field(`paragraph-${i}-${j}`, 500));
    if (!section.heading || section.paragraphs.some(p => !p)) return false;
  }
  for (const t of r.stats.topics) {
    const merged = new Map<string, typeof t.asks[number]>();
    for (const [i, ask] of t.asks.entries()) {
      const label = field(`ask-${t.slug}-${i}`, 90);
      if (!label || /[@<>“”"]|https?:|\d{6}/i.test(label)) return false;
      // Never combine opposite positions or add back a hidden count.
      const key = ask.position + ":" + label.toLowerCase();
      const prior = merged.get(key);
      if (prior) prior.letters = publish(prior.letters + ask.letters)!;
      else merged.set(key, { ...ask, label });
    }
    t.asks = [...merged.values()].sort((a,b) => b.letters - a.letters);
  }
  return replaceDraft(db, r.month, r.updated_at, content(r));
}

export async function changePublication(db: D1Database, r: Edition, intent: "now" | "schedule" | "unpublish", now = new Date()) {
  const undo = intent === "unpublish";
  const at = intent === "schedule" ? releaseTime(r.month) : now;
  if (intent === "schedule" && at <= now) return false;
  return (await db.prepare(`UPDATE monthly_reports SET status=?, publish_at=?, updated_at=?
    WHERE month=? AND status=? AND updated_at=?`)
    .bind(undo ? "draft" : "approved", undo ? null : at.toISOString(), now.toISOString(),
      r.month, undo ? "approved" : "draft", r.updated_at).run()).meta.changes > 0;
}

export async function monthlyDraft(env: AlertEnv, cfg: StoryConfig, now = new Date()) {
  if (!productionSite(env)) return;
  const to = monthStart(now.toISOString().slice(0, 7));
  const from = monthStart(to.slice(0, 7), -1);
  const month = from.slice(0, 7);
  if (month < "2027-01") return;
  let report = await getReport(env.DB, month, true);
  if (!report) {
    if (now.getUTCDate() === 1 && await asksPending(env.DB, from, to)) return;
    await draftReport(env.DB, month, cfg, { now });
    report = await getReport(env.DB, month, true);
  }
  if (report?.status !== "draft") return;
  const lines = report.stats.topics.slice(0, 5).map(t => `${t.name} · ${t.letters} letters`);
  await sendOnce(env, "report-" + month, `Democracy.io draft · ${report.headline}`,
    [...lines, "", `${env.SITE_URL!.replace(/\/$/, "")}/admin/reports/${month}`].join("\n"));
}
