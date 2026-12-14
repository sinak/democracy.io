// Topics are Congress's policy areas plus specific issues ("Military involvement
// in Iran"). The AI suggests specific issues from recent messages in the
// background; an admin approves, renames, merges or rejects them. Until an issue
// is approved its messages count toward its policy area.
import { chatJson, nullable, obj, str, type LlmConfig } from "./openrouter.server";

const ISSUE_SCHEMA = { name: "issue", schema: obj({ name: nullable(str) }) };
import { slugBase } from "./campaigns.server";

import { MIN_PUBLIC_COUNT } from "./constants";

export { MIN_PUBLIC_COUNT };

export interface Issue {
  id: string;
  slug: string;
  name: string;
  kind: "policy_area" | "issue";
  policy_area_id: string | null;
  status: "suggested" | "active" | "merged" | "rejected";
  merged_into: string | null;
  created_at: string;
}

export async function getIssueBySlug(db: D1Database, slug: string): Promise<Issue | null> {
  return db.prepare("SELECT * FROM issues WHERE slug = ?").bind(slug).first<Issue>();
}

export async function getIssue(db: D1Database, id: string): Promise<Issue | null> {
  return db.prepare("SELECT * FROM issues WHERE id = ?").bind(id).first<Issue>();
}

export interface TopicListItem {
  slug: string;
  name: string;
  people: number;
  issues: Array<{ slug: string; name: string; people: number }>;
}

/** Every policy area with its approved issues and people counts over `days`. */
export async function topicDirectory(db: D1Database, { days = 30, now = new Date() } = {}): Promise<TopicListItem[]> {
  const since = new Date(now.getTime() - days * 86400_000).toISOString();
  const [areas, issues, areaCounts, issueCounts] = await Promise.all([
    db.prepare("SELECT id, slug, name FROM issues WHERE kind = 'policy_area' ORDER BY name").all<{ id: string; slug: string; name: string }>(),
    db
      .prepare("SELECT id, slug, name, policy_area_id FROM issues WHERE kind = 'issue' AND status = 'active' ORDER BY name")
      .all<{ id: string; slug: string; name: string; policy_area_id: string }>(),
    db
      .prepare("SELECT policy_area_id AS id, count(DISTINCT batch_id) AS n FROM message_topics WHERE submitted_at >= ? GROUP BY policy_area_id")
      .bind(since)
      .all<{ id: string; n: number }>(),
    db
      .prepare("SELECT issue_id AS id, count(DISTINCT batch_id) AS n FROM message_topics WHERE submitted_at >= ? GROUP BY issue_id")
      .bind(since)
      .all<{ id: string; n: number }>(),
  ]);
  const shown = (n: number | undefined) => (n && n >= MIN_PUBLIC_COUNT ? n : 0);
  const ac = new Map(areaCounts.results.map((r) => [r.id, r.n]));
  const ic = new Map(issueCounts.results.map((r) => [r.id, r.n]));
  return areas.results.map((a) => ({
    slug: a.slug,
    name: a.name,
    people: shown(ac.get(a.id)),
    issues: issues.results
      .filter((i) => i.policy_area_id === a.id)
      .map((i) => ({ slug: i.slug, name: i.name, people: shown(ic.get(i.id)) }))
      .sort((x, y) => y.people - x.people || x.name.localeCompare(y.name)),
  }));
}

export interface TopicStats {
  week: number;
  month: number;
  topStates: Array<{ state: string; people: number }>;
}

/** Aggregate counts for a topic page. Nothing is shown below the minimum. */
export async function topicStats(db: D1Database, issue: Pick<Issue, "id" | "kind">, now = new Date()): Promise<TopicStats> {
  const col = issue.kind === "policy_area" ? "policy_area_id" : "issue_id";
  const monthAgo = new Date(now.getTime() - 30 * 86400_000).toISOString();
  const weekAgo = new Date(now.getTime() - 7 * 86400_000).toISOString();
  const [totals, states] = await Promise.all([
    db
      .prepare(
        `SELECT count(DISTINCT batch_id) AS month,
                count(DISTINCT CASE WHEN submitted_at >= ? THEN batch_id END) AS week
         FROM message_topics WHERE ${col} = ? AND submitted_at >= ?`,
      )
      .bind(weekAgo, issue.id, monthAgo)
      .first<{ month: number; week: number }>(),
    db
      .prepare(
        `SELECT state_abbreviation AS state, count(DISTINCT batch_id) AS people FROM message_topics
         WHERE ${col} = ? AND submitted_at >= ? AND state_abbreviation IS NOT NULL
         GROUP BY state_abbreviation HAVING people >= ? ORDER BY people DESC LIMIT 5`,
      )
      .bind(issue.id, monthAgo, MIN_PUBLIC_COUNT)
      .all<{ state: string; people: number }>(),
  ]);
  const month = totals?.month ?? 0;
  const week = totals?.week ?? 0;
  return {
    month: month >= MIN_PUBLIC_COUNT ? month : 0,
    week: week >= MIN_PUBLIC_COUNT ? week : 0,
    topStates: states.results,
  };
}

/** Published, unblocked campaigns on this topic (an area includes its issues). */
export async function campaignsForTopic(db: D1Database, issue: Pick<Issue, "id" | "kind">, limit = 6) {
  const where =
    issue.kind === "policy_area"
      ? "(c.issue_id = ?1 OR c.issue_id IN (SELECT id FROM issues WHERE policy_area_id = ?1))"
      : "c.issue_id = ?1";
  const r = await db
    .prepare(
      `SELECT c.slug, c.title, c.summary, i.name AS topic,
              (SELECT count(*) FROM message_submissions ms WHERE ms.campaign_id = c.id) AS count,
              coalesce(c.organization_name, CASE WHEN (p.visibility = 'public' OR (p.visibility = 'selective' AND p.show_campaigns = 1)) AND p.moderation_status <> 'blocked' THEN p.display_name END) AS organizer
       FROM campaigns c LEFT JOIN issues i ON i.id = c.issue_id LEFT JOIN profiles p ON p.user_id = c.organizer_user_id
       WHERE c.status = 'published' AND c.moderation_status IN ('approved', 'pending') AND (c.ends_at IS NULL OR c.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AND ${where}
       ORDER BY count DESC, c.first_published_at DESC LIMIT ?2`,
    )
    .bind(issue.id, limit)
    .all<{ slug: string; title: string; summary: string | null; topic: string | null; count: number; organizer: string | null }>();
  return r.results;
}

export async function issuesInArea(db: D1Database, areaId: string) {
  return (
    await db
      .prepare("SELECT slug, name FROM issues WHERE policy_area_id = ? AND status = 'active' ORDER BY name")
      .bind(areaId)
      .all<{ slug: string; name: string }>()
  ).results;
}

// ---------------------------------------------------------------------------
// Background tagging

export function cleanIssueName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const n = name.replace(/\s+/g, " ").replace(/[."'“”]+$/g, "").replace(/^["'“”]+/, "").trim();
  if (n.length < 4 || n.length > 70) return null;
  return n.charAt(0).toUpperCase() + n.slice(1);
}

async function uniqueIssueSlug(db: D1Database, name: string): Promise<string> {
  const base = slugBase(name);
  for (let i = 0; i < 10; i++) {
    const slug = i === 0 ? base : `${base}-${i + 1}`;
    if (!(await db.prepare("SELECT 1 FROM issues WHERE slug = ?").bind(slug).first())) return slug;
  }
  return `${base}-${crypto.randomUUID().slice(0, 6)}`;
}

/** Finds an issue by name in this area (case-insensitive), or creates it as suggested. */
export async function findOrSuggestIssue(db: D1Database, areaId: string, name: string): Promise<string> {
  const existing = await db
    .prepare("SELECT id, status, merged_into FROM issues WHERE kind = 'issue' AND lower(name) = lower(?) ORDER BY status = 'active' DESC LIMIT 1")
    .bind(name)
    .first<{ id: string; status: string; merged_into: string | null }>();
  if (existing) return existing.status === "merged" && existing.merged_into ? existing.merged_into : existing.id;
  const id = crypto.randomUUID();
  await db
    .prepare("INSERT INTO issues (id, slug, name, kind, policy_area_id, status) VALUES (?, ?, ?, 'issue', ?, 'suggested')")
    .bind(id, await uniqueIssueSlug(db, name), name, areaId)
    .run();
  return id;
}

const TAG_SYSTEM = [
  "You name the specific issue a constituent's message to Congress is about, for grouping similar messages.",
  'Return JSON: {"name": string | null}.',
  "The name is a short, neutral noun phrase of 2 to 7 words that does not take a side, e.g. \"Military involvement in Iran\", \"Social Security cost-of-living adjustments\", \"School counselor funding\".",
  "If one of the existing issues fits, return its name exactly.",
  "Return null when the message is general, covers many unrelated issues, or is too vague to name.",
  "Never include names of private people, addresses or other personal details.",
].join(" ");

/**
 * Tags recent untagged messages with a specific issue. One AI call per batch
 * (the same message sent to several offices). Runs from the hourly cron.
 */
export async function tagSpecificIssues(db: D1Database, llm: LlmConfig, { limit = 30, fetchImpl = fetch }: { limit?: number; fetchImpl?: typeof fetch } = {}) {
  if (!llm.apiKey) return { tagged: 0, checked: 0 };
  const since = new Date(Date.now() - 3 * 86400_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT ms.batch_id, max(ms.subject) AS subject, max(ms.message_body) AS body, max(ms.issue_id) AS area_id, max(i.name) AS area
       FROM message_submissions ms JOIN issues i ON i.id = ms.issue_id AND i.kind = 'policy_area'
       WHERE ms.issue_checked = 0 AND ms.campaign_id IS NULL AND ms.submitted_at >= ?
       GROUP BY ms.batch_id ORDER BY min(ms.submitted_at) LIMIT ?`,
    )
    .bind(since, limit)
    .all<{ batch_id: string; subject: string; body: string; area_id: string; area: string }>();
  let tagged = 0;
  for (const m of results) {
    let issueId: string | null = null;
    try {
      const existing = (
        await db
          .prepare("SELECT name FROM issues WHERE policy_area_id = ? AND status IN ('active', 'suggested') ORDER BY status = 'active' DESC, name LIMIT 60")
          .bind(m.area_id)
          .all<{ name: string }>()
      ).results.map((r) => r.name);
      const out = await chatJson<{ name?: unknown }>(
        llm,
        TAG_SYSTEM,
        { policyArea: m.area, existingIssues: existing, subject: m.subject, message: m.body.slice(0, 2000) },
        { maxTokens: 60, temperature: 0, fetchImpl, schema: ISSUE_SCHEMA },
      );
      const name = cleanIssueName(out.name);
      if (name) issueId = await findOrSuggestIssue(db, m.area_id, name);
    } catch {
      continue; // AI unavailable: leave unchecked and try again next hour.
    }
    await db
      .prepare(`UPDATE message_submissions SET issue_checked = 1${issueId ? ", issue_id = ?" : ""} WHERE batch_id = ?`)
      .bind(...(issueId ? [issueId, m.batch_id] : [m.batch_id]))
      .run();
    if (issueId) tagged++;
  }
  return { tagged, checked: results.length };
}

// ---------------------------------------------------------------------------
// Admin

export function isAdmin(user: { email: string } | null | undefined, adminEmail: string | undefined): boolean {
  if (!user || !adminEmail) return false;
  return adminEmail
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .includes(user.email.toLowerCase());
}

export async function suggestedIssues(db: D1Database) {
  return (
    await db
      .prepare(
        `SELECT i.id, i.name, i.slug, i.created_at, a.name AS area, a.id AS area_id,
                (SELECT count(DISTINCT batch_id) FROM message_submissions ms WHERE ms.issue_id = i.id) AS people
         FROM issues i JOIN issues a ON a.id = i.policy_area_id
         WHERE i.status = 'suggested' ORDER BY people DESC, i.created_at DESC LIMIT 200`,
      )
      .all<{ id: string; name: string; slug: string; created_at: string; area: string; area_id: string; people: number }>()
  ).results;
}

export async function activeIssues(db: D1Database) {
  return (
    await db
      .prepare(
        `SELECT i.id, i.name, a.name AS area FROM issues i JOIN issues a ON a.id = i.policy_area_id
         WHERE i.kind = 'issue' AND i.status = 'active' ORDER BY a.name, i.name`,
      )
      .all<{ id: string; name: string; area: string }>()
  ).results;
}

export async function approveIssue(db: D1Database, id: string, { name, areaId }: { name?: string; areaId?: string } = {}) {
  const clean = name ? cleanIssueName(name) : null;
  if (name && !clean) throw new Error("Issue names are 4 to 70 characters.");
  const issue = await getIssue(db, id);
  if (!issue || issue.kind !== "issue") throw new Error("No such issue.");
  const slug = clean && clean !== issue.name ? await uniqueIssueSlug(db, clean) : issue.slug;
  await db
    .prepare("UPDATE issues SET status = 'active', name = ?, slug = ?, policy_area_id = coalesce(?, policy_area_id), merged_into = NULL WHERE id = ?")
    .bind(clean ?? issue.name, slug, areaId || null, id)
    .run();
}

/** Merges an issue into an active one; its messages and campaigns move over. */
export async function mergeIssue(db: D1Database, id: string, intoId: string) {
  if (id === intoId) throw new Error("Pick a different issue to merge into.");
  const target = await getIssue(db, intoId);
  if (!target || target.kind !== "issue" || target.status !== "active") throw new Error("Merge into an approved issue.");
  await db.batch([
    db.prepare("UPDATE issues SET status = 'merged', merged_into = ? WHERE id = ? AND kind = 'issue'").bind(intoId, id),
    db.prepare("UPDATE issues SET merged_into = ? WHERE merged_into = ?").bind(intoId, id),
    db.prepare("UPDATE message_submissions SET issue_id = ? WHERE issue_id = ?").bind(intoId, id),
    db.prepare("UPDATE campaigns SET issue_id = ? WHERE issue_id = ?").bind(intoId, id),
  ]);
}

/** Rejected issues fold back into their policy area. */
export async function rejectIssue(db: D1Database, id: string) {
  const issue = await getIssue(db, id);
  if (!issue || issue.kind !== "issue") throw new Error("No such issue.");
  await db.batch([
    db.prepare("UPDATE issues SET status = 'rejected' WHERE id = ?").bind(id),
    db.prepare("UPDATE message_submissions SET issue_id = ? WHERE issue_id = ?").bind(issue.policy_area_id, id),
  ]);
}
