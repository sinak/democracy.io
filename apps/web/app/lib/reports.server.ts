import { campaignHasImage } from "./og/meta";
import { redirect } from "react-router";
import { productionSite, sendOnce, type AlertEnv } from "./alerts.server";
import { asksPending, checkAskLabel } from "./asks.server";
import { requireUser } from "./auth.server";
import { signValue, verifyValue } from "./crypto.server";
import { isAdmin } from "./issues.server";
import { countReport, groups, monthStart, publicCampaign, reviewedStats, type CampaignCount, type GroupStats, type ReportStats } from "./report-stats.server";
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
  waiting: number;
  preview_id: string;
  model: string;
}
const visible = "status='approved' AND publish_at <= ?";
export const cacheReports = "public, max-age=300, s-maxage=900";
const missing = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "private, no-store" } });

export async function requireReportsAdmin(env: AlertEnv, request: Request) {
  if (!isAdmin(await requireUser(env.DB, request), env.ADMIN_EMAIL)) throw missing();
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
    .first<Listing & { story: string; stats: string; model: string; waiting: number; preview_id: string }>();
  if (!row) return null;
  const { story, stats, ...fields } = row;
  return { ...fields, ...JSON.parse(story), stats: JSON.parse(stats) };
}

const previewKind = "report-preview";
export function previewToken(secret: string, month: string, preview_id: string, now = Date.now()) {
  return signValue(secret, { kind: previewKind, month, preview_id }, 14 * 86400, now);
}

// Campaign titles and slugs never enter a frozen edition, even while approved.
// Resolve them on the display path only, for both previews and public reads.
export async function displayCampaigns(db: D1Database, campaigns: CampaignCount[]) {
  const ids = campaigns.flatMap(c => c.campaignId ? [c.campaignId] : []);
  const approved = new Map<string, { name: string; href: string }>();
  if (ids.length) {
    const { results } = await db.prepare(`SELECT id, title, slug, status, moderation_status AS moderation
      FROM campaigns WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids))
      .all<{ id: string; title: string; slug: string; status: string; moderation: string }>();
    for (const c of results) {
      if (campaignHasImage(c)) approved.set(c.id, { name: c.title, href: "/c/" + c.slug });
    }
  }
  return campaigns.map(c => ({ ...publicCampaign(c), ...approved.get(c.campaignId ?? "") }));
}

export async function pageStats(db: D1Database, stats: ReportStats) {
  const { month, total, hasUnknown, written, campaign } = reviewedStats(stats);
  function summary({ total, previous, change, topics }: GroupStats) {
    return {
      total, previous, change,
      topics: topics.slice(0, 10).map(({ states, asks, ...topic }) => topic),
      areas: topics.filter(t => t.asks.length).map(({ slug, name, asks }) => ({ slug, name, asks })),
    };
  }
  return {
    month, total, hasUnknown,
    written: { ...summary(written), states: written.states.slice(0, 10) },
    campaign: { ...summary(campaign), campaigns: await displayCampaigns(db, campaign.campaigns) },
  };
}

export async function readReport(env: { DB: D1Database; SESSION_SECRET?: string }, month: string, token: string | null, now = new Date()) {
  let previewId: string | undefined;
  if (token !== null) {
    const v = env.SESSION_SECRET && await verifyValue<{ kind: string; month: string; preview_id: string }>(env.SESSION_SECRET, token, now.getTime());
    if (!v || v.kind !== previewKind || v.month !== month) throw missing();
    previewId = v.preview_id;
  }
  const r = await getReport(env.DB, month, token !== null, now);
  if (!r || (token !== null && previewId !== r.preview_id)) throw missing();
  if (token !== null && r.status === "approved" && r.publish_at && r.publish_at <= now.toISOString()) {
    throw redirect("/reports/" + month, { status: 302, headers: { "Cache-Control": "private, no-store" } });
  }
  // Don't serialize the model, validation material or the scheduled release time.
  const { headline, dek, sections, stats } = r;
  const briefs = r.briefs.filter(b => sections.some(s => s.cite && s.topic === b.slug));
  return { month, headline, dek, sections, stats: await pageStats(env.DB, stats), briefs: briefs.map(({ slug, sources }) => ({ slug, sources })) };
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

async function replaceDraft(db: D1Database, month: string, revision: string, values: string[], recount?: { waiting: number; previewId: string }) {
  return (await db.prepare(`UPDATE monthly_reports SET headline=?,dek=?,story=?,stats=?,model=?,updated_at=?,
    waiting=coalesce(?,waiting), preview_id=coalesce(?,preview_id)
    WHERE month=? AND status='draft' AND updated_at=?`)
    .bind(...values, new Date().toISOString(), recount?.waiting ?? null, recount?.previewId ?? null, month, revision).run()).meta.changes > 0;
}

export async function draftReport(db: D1Database, month: string, cfg: StoryConfig,
  { now = new Date(), revision = "", fetchImpl = fetch, deferOutage = false } = {}) {
  if (!finishedMonth(month, now)) return false;
  const existing = await getReport(db, month, true);
  if (existing ? existing.status !== "draft" || existing.updated_at !== revision : revision) return false;
  const { stats, waiting } = await countReport(db, month);
  const story = await writeStory(db, stats, cfg, now, fetchImpl);
  if (deferOutage && story.unavailable) return false;
  const values = content({ ...story, stats });
  if (revision) return replaceDraft(db, month, revision, values, { waiting, previewId: crypto.randomUUID() });
  return (await db.prepare(`INSERT INTO monthly_reports(month,headline,dek,story,stats,model,waiting)
    VALUES (?,?,?,?,?,?,?) ON CONFLICT(month) DO NOTHING`).bind(month, ...values, waiting).run()).meta.changes > 0;
}

function direction(label: string) {
  if (/^(vote for|support|pass|protect|fund|expand|extend)\b/i.test(label)) return 1;
  if (/^(vote against|oppose|reject|repeal|stop|end|cut|defund|block)\b/i.test(label)) return -1;
  return 0;
}

export async function saveReport(db: D1Database, r: Edition, form: FormData) {
  let error = "";
  const field = (key: string, name: string, max: number) => {
    const raw = form.get(key);
    const value = cleanText(raw, max);
    if (!value && !error) error = cleanText(raw, Infinity) ? `${name} must be at most ${max} characters.` : `${name} is required.`;
    return value;
  };
  const draft = structuredClone(r);
  draft.stats = reviewedStats(draft.stats);
  draft.headline = field("headline", "Headline", 100);
  draft.dek = field("dek", "Dek", 260);
  for (const [i, section] of draft.sections.entries()) {
    section.cite = r.briefs.some(b => b.slug === section.topic && b.sources.length) && form.has(`cite-${i}`);
    const name = `Section ${i + 1}`;
    section.heading = field(`heading-${i}`, `${name} heading`, 100);
    section.paragraphs = section.paragraphs.map((_, j) => field(`paragraph-${i}-${j}`, `${name} paragraph ${j + 1}`, 500));
  }
  if (error) return { error };
  // Indices refer to the frozen listing, never the live recount or display name.
  for (const [i, c] of draft.stats.campaign.campaigns.entries()) {
    const name = form.get(`copy-${i}`);
    if (name === c.name || name === c.area) { c.name = name; continue; } // The policy area alone may be a single word.
    const result = checkAskLabel(name);
    if ("error" in result) return { error: `Campaign name ${i + 1}. ${result.error}` };
    c.name = result.label;
  }
  for (const group of groups) for (const t of draft.stats[group].topics) {
    const directions = new Map<string, number>();
    const merged = new Map<string, typeof t.asks[number]>();
    for (const [i, ask] of t.asks.entries()) {
      const result = checkAskLabel(form.get(`ask-${group}-${t.slug}-${i}`));
      if ("error" in result) return { error: `${t.name} ${group === "written" ? "(written by senders)" : "(campaigns)"} request ${i + 1}. ${result.error}` };
      const { label } = result;
      const key = label.toLowerCase();
      const sign = direction(ask.label);
      if (sign && directions.get(key) === -sign)
        return { error: `${t.name} request ${i + 1}. Cannot merge opposing requests. Give them different labels.` };
      if (sign) directions.set(key, sign);
      const prior = merged.get(key);
      if (prior) prior.letters = Math.min(t.letters, publish(prior.letters + ask.letters)!);
      else merged.set(key, { ...ask, label });
    }
    t.asks = [...merged.values()].sort((a,b) => b.letters - a.letters);
  }
  return replaceDraft(db, r.month, r.updated_at, content(draft));
}

export async function changePublication(db: D1Database, r: Edition, intent: "now" | "schedule" | "unpublish", now = new Date()) {
  const undo = intent === "unpublish";
  const at = intent === "schedule" ? releaseTime(r.month) : now;
  if (intent === "schedule" && at <= now) return false;
  return (await db.prepare(`UPDATE monthly_reports SET status=?, publish_at=?, updated_at=?, preview_id=coalesce(?,preview_id)
    WHERE month=? AND status=? AND updated_at=?`)
    .bind(undo ? "draft" : "approved", undo ? null : at.toISOString(), now.toISOString(), undo ? crypto.randomUUID() : null,
      r.month, undo ? "approved" : "draft", r.updated_at).run()).meta.changes > 0;
}

export async function monthlyDraft(env: AlertEnv, cfg: StoryConfig, now = new Date(), fetchImpl = fetch) {
  if (!productionSite(env)) return;
  const to = monthStart(now.toISOString().slice(0, 7));
  const from = monthStart(to.slice(0, 7), -1);
  const month = from.slice(0, 7);
  if (month < "2027-01") return;
  let report = await getReport(env.DB, month, true);
  if (!report) {
    if (now.getUTCDate() === 1 && await asksPending(env.DB, from, to)) return;
    const deferOutage = now.getTime() < Date.parse(to) + 30 * 3600_000; // Day two, 06:00 UTC
    await draftReport(env.DB, month, cfg, { now, fetchImpl, deferOutage });
    report = await getReport(env.DB, month, true);
  }
  if (report?.status !== "draft") return;
  const lines = groups.flatMap(group => report.stats[group].topics.slice(0, 5)
    .map(t => `${group === "written" ? "Sender-written" : "Campaign"} · ${t.name} · ${t.letters} letters`));
  await sendOnce(env, "report-" + month, `Democracy.io draft · ${report.headline}`,
    [...lines, "", `${env.SITE_URL!.replace(/\/$/, "")}/admin/reports/${month}`].join("\n"));
}
