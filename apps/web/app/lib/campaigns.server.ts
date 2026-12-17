import { campaignUrl } from "./campaign-link";
import { FIELD_NAMES, unknownField } from "./office-fields";
import { ORGANIZER_UPDATES } from "./constants";
import { publicText, substantive } from "./letter";
import { captchaCutoff, outcomeSql } from "./campaign-stats.server";
import { DEFAULT_END_TZ, hasEnded, utcToZonedInput, validTimeZone, zonedToUtc } from "./campaign-end";
// Campaigns: create, edit with versioned letters, publish, join, and counts.
//
// Versioning: each campaign has letter versions. A minor edit (typos, a
// sentence) updates the current version in place. A major edit creates a new
// version with its own CWC campaign UUID, which congressional offices see as a
// new campaign. The page URL and totals carry across versions.

export const LIMITS = {
  title: 120,
  summary: 300,
  body: 5000,
  subject: 200,
  letter: 10_000,
  orgName: 100,
  orgUrl: 300,
  campaignsPerDay: 5,
} as const;

export type Recipients = "all" | "senate" | "house";

export interface CampaignRow {
  id: string;
  organizer_user_id: string;
  title: string;
  slug: string;
  summary: string | null;
  body_markdown: string | null;
  organization_name: string | null;
  organization_url: string | null;
  next_step_url: string | null;
  next_step_label: string | null;
  status: "draft" | "published" | "archived" | "disabled";
  issue_id: string | null;
  recipients: Recipients;
  goal: number | null;
  allow_stories: number;
  show_public_letters: number;
  ask_for_updates: number;
  moderation_status: "pending" | "approved" | "limited" | "blocked";
  moderation_reason: string | null;
  current_version_id: string | null;
  /** When it stops taking letters (UTC ISO), and the zone the organizer chose it in. */
  ends_at: string | null;
  ends_tz: string | null;
  first_published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface LetterVersion {
  id: string;
  campaign_id: string;
  version_number: number;
  subject: string;
  letter_text: string;
  cwc_campaign_uuid: string;
  change_kind: "initial" | "minor" | "major";
  created_at: string;
  updated_at: string;
}

export interface CampaignInput {
  title: string;
  summary: string;
  body: string;
  subject: string;
  letter: string;
  issueId: string | null;
  recipients: Recipients;
  goal: number | null;
  allowStories: boolean;
  showPublicLetters: boolean;
  askForUpdates: boolean;
  organizationName: string;
  organizationUrl: string;
  nextStepUrl: string;
  nextStepLabel: string;
  /** The end time as typed ("YYYY-MM-DDTHH:MM"), its zone, and the UTC time they make (null: no end, or not a real time). */
  endsLocal: string;
  /**
   * The end-time fields came back as the form showed them (or the form had none, like a page
   * opened before end times existed): keep what's saved, so a second tab can't undo a deadline.
   */
  endsUntouched?: boolean;
  endsTz: string;
  endsAt: string | null;
}

export function parseCampaignForm(form: FormData): CampaignInput {
  const s = (k: string) => String(form.get(k) ?? "").trim();
  const goal = parseInt(s("goal"), 10);
  const recipients = s("recipients");
  return {
    title: s("title"),
    summary: s("summary"),
    body: s("body"),
    subject: s("subject"),
    letter: String(form.get("letter") ?? "").replace(/\r\n/g, "\n").trim(),
    issueId: s("issueId") || null,
    recipients: recipients === "senate" || recipients === "house" ? recipients : "all",
    goal: Number.isFinite(goal) && goal > 0 ? Math.min(goal, 10_000_000) : null,
    allowStories: form.get("allowStories") === "on",
    showPublicLetters: form.get("showPublicLetters") === "on",
    askForUpdates: ORGANIZER_UPDATES && form.get("askForUpdates") === "on",
    organizationName: s("organizationName"),
    organizationUrl: s("organizationUrl"),
    nextStepUrl: s("nextStepUrl"),
    nextStepLabel: s("nextStepLabel"),
    ...parseEnd(s("endsAt"), s("endsTz")),
    endsUntouched: endsUntouched(form),
  };
}

function endsUntouched(form: FormData): boolean {
  if (!form.has("endsAt")) return true;
  const was = form.get("endsWas");
  if (typeof was !== "string") return false;
  const [wasLocal, wasTz = ""] = was.split("|");
  const local = String(form.get("endsAt") ?? "").slice(0, 16);
  return local === wasLocal && (local === "" || String(form.get("endsTz") ?? "") === wasTz);
}

function parseEnd(local: string, tz: string): Pick<CampaignInput, "endsLocal" | "endsTz" | "endsAt"> {
  const endsLocal = local.slice(0, 16);
  // A zone we don't know makes the time unreadable ("Check the end date and time"), never quietly Eastern.
  if (tz && !validTimeZone(tz)) return { endsLocal, endsTz: DEFAULT_END_TZ, endsAt: null };
  const zone = tz || DEFAULT_END_TZ;
  return { endsLocal, endsTz: zone, endsAt: endsLocal ? zonedToUtc(endsLocal, zone) : null };
}

/** The furthest ahead an end time can be set. */
export const MAX_END_DAYS = 2 * 366;

export function validateCampaign(
  c: CampaignInput,
  { publishing, previousEndsAt = null, now = Date.now() }: { publishing: boolean; previousEndsAt?: string | null; now?: number },
): string[] {
  const e: string[] = [];
  if (c.endsLocal && !c.endsAt) e.push("Check the end date and time.");
  // A time that has passed is only an error when it's new: an ended campaign can still be edited.
  else if (c.endsAt && c.endsAt !== previousEndsAt && hasEnded(c.endsAt, now)) e.push("Pick an end time in the future, or leave it empty.");
  else if (c.endsAt && Date.parse(c.endsAt) > now + MAX_END_DAYS * 86400_000) e.push("Pick an end time within the next two years.");
  if (c.title.length < 8) e.push("Give the campaign a title of at least 8 characters.");
  if (c.title.length > LIMITS.title) e.push(`Keep the title under ${LIMITS.title} characters.`);
  if (c.summary.length > LIMITS.summary) e.push(`Keep the one-line summary under ${LIMITS.summary} characters.`);
  if (c.body.length > LIMITS.body) e.push(`Keep "Why this matters" under ${LIMITS.body.toLocaleString("en-US")} characters.`);
  if (c.subject.length > LIMITS.subject) e.push(`Keep the subject under ${LIMITS.subject} characters.`);
  if (c.letter.length > LIMITS.letter) e.push(`Keep the letter under ${LIMITS.letter.toLocaleString("en-US")} characters.`);
  if (c.organizationName.length > LIMITS.orgName) e.push("Organization name is too long.");
  if (c.organizationUrl.length > LIMITS.orgUrl) e.push("Organization website is too long.");
  else if (c.organizationUrl && !campaignUrl(c.organizationUrl)) e.push("Organization website must start with https://");
  if (c.nextStepUrl && !campaignUrl(c.nextStepUrl, true)) e.push("Use an https:// next step link of up to 300 characters without login details, outside the writing and sending steps.");
  if (c.nextStepLabel.length > 50) e.push("Keep the button label to 50 characters or fewer.");
  const unknown = unknownField(c.subject + "\n" + c.letter);
  if (unknown) e.push(`Unknown field ${unknown}. Use [${FIELD_NAMES.join("], [")}].`);
  if (publishing) {
    if (!c.body) e.push('Explain "Why this matters" before publishing.');
    if (!c.subject) e.push("Add a subject line for the letter.");
    if (substantive(c.letter).length < 50) e.push("Write the letter (at least a few sentences) before publishing.");
    if (!c.issueId) e.push("Pick a topic.");
  }
  return e;
}

export function slugBase(title: string): string {
  return (
    title
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "") || "campaign"
  );
}

const RESERVED = new Set(["new", "edit", "admin", "api", "mine"]);

async function uniqueSlug(db: D1Database, title: string): Promise<string> {
  const base = slugBase(title);
  for (let i = 0; i < 20; i++) {
    const slug = i === 0 && !RESERVED.has(base) ? base : `${base}-${Math.random().toString(36).slice(2, 6)}`;
    const taken = await db.prepare("SELECT 1 FROM campaigns WHERE slug = ?").bind(slug).first();
    if (!taken) return slug;
  }
  return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}

export { changeRatio, suggestChangeKind } from "./letter-diff";

export async function createCampaign(
  db: D1Database,
  user: { id: string; email: string },
  input: CampaignInput,
): Promise<{ id: string; slug: string }> {
  const id = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const slug = await uniqueSlug(db, input.title);
  await db.batch([
    db
      .prepare(
        `INSERT INTO campaigns (id, organizer_user_id, organizer_email, title, slug, summary, body_markdown, organization_name, organization_url,
           issue_id, recipients, goal, allow_stories, show_public_letters, ask_for_updates, current_version_id, ends_at, ends_tz, next_step_url, next_step_label)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id, user.id, user.email, input.title, slug, input.summary || null, input.body || null, input.organizationName || null,
        input.organizationUrl || null, input.issueId, input.recipients, input.goal, +input.allowStories, +input.showPublicLetters,
        +input.askForUpdates, versionId, input.endsAt, input.endsTz, input.nextStepUrl || null, input.nextStepLabel || null,
      ),
    db
      .prepare(
        `INSERT INTO campaign_letter_versions (id, campaign_id, version_number, subject, letter_text, cwc_campaign_uuid, change_kind)
         VALUES (?, ?, 1, ?, ?, ?, 'initial')`,
      )
      .bind(versionId, id, input.subject || input.title, input.letter || "(draft)", crypto.randomUUID()),
  ]);
  return { id, slug };
}

export async function getCampaignBySlug(db: D1Database, slug: string): Promise<CampaignRow | null> {
  return db.prepare("SELECT * FROM campaigns WHERE slug = ?").bind(slug).first<CampaignRow>();
}

/**
 * Who a campaign page credits: the organization it names, else the organizer's profile when
 * that profile shows its campaigns publicly; null otherwise. `reviewed`: whether the name has
 * passed review, which the campaign's share image requires (lib/og/meta.ts).
 */
export async function publicOrganizer(
  db: D1Database,
  c: Pick<CampaignRow, "organization_name" | "organization_url" | "organizer_user_id">,
): Promise<{ name: string; href: string | null; reviewed: boolean } | null> {
  // An organization's name is part of the campaign, so the campaign's review covers it.
  if (c.organization_name) return { name: c.organization_name, href: c.organization_url, reviewed: true };
  const p = await db
    .prepare("SELECT handle, display_name, visibility, show_campaigns, moderation_status FROM profiles WHERE user_id = ?")
    .bind(c.organizer_user_id)
    .first<{ handle: string | null; display_name: string | null; visibility: string | null; show_campaigns: number; moderation_status: string }>();
  const shown = p && (p.visibility === "public" || (p.visibility === "selective" && p.show_campaigns)) && p.moderation_status !== "blocked" && p.handle;
  return shown ? { name: p.display_name ?? p.handle!, href: `/u/${p.handle}`, reviewed: p.moderation_status === "approved" } : null;
}

export async function getCampaignById(db: D1Database, id: string): Promise<CampaignRow | null> {
  return db.prepare("SELECT * FROM campaigns WHERE id = ?").bind(id).first<CampaignRow>();
}

export async function currentVersion(db: D1Database, c: Pick<CampaignRow, "id" | "current_version_id">): Promise<LetterVersion | null> {
  return db.prepare("SELECT * FROM campaign_letter_versions WHERE id = ? AND campaign_id = ?").bind(c.current_version_id, c.id).first<LetterVersion>();
}

export async function versions(db: D1Database, campaignId: string): Promise<LetterVersion[]> {
  const r = await db.prepare("SELECT * FROM campaign_letter_versions WHERE campaign_id = ? ORDER BY version_number DESC").bind(campaignId).all<LetterVersion>();
  return r.results;
}

/**
 * Saves an organizer's edit. Major edits to a campaign that has been published
 * create a new version; drafts (never published) always edit in place.
 */
export async function updateCampaign(
  db: D1Database,
  campaign: CampaignRow,
  input: CampaignInput,
  changeKind: "minor" | "major",
): Promise<{ newVersion: boolean }> {
  const cur = await currentVersion(db, campaign);
  const now = new Date().toISOString();
  const letterChanged = !cur || cur.letter_text !== input.letter || cur.subject !== input.subject;
  const newVersion = Boolean(cur && letterChanged && changeKind === "major" && campaign.first_published_at);
  const stmts: D1PreparedStatement[] = [];
  let versionId = campaign.current_version_id;
  if (newVersion && cur) {
    versionId = crypto.randomUUID();
    stmts.push(
      db
        .prepare(
          `INSERT INTO campaign_letter_versions (id, campaign_id, version_number, subject, letter_text, cwc_campaign_uuid, change_kind)
           VALUES (?, ?, ?, ?, ?, ?, 'major')`,
        )
        .bind(versionId, campaign.id, cur.version_number + 1, input.subject, input.letter, crypto.randomUUID()),
    );
  } else if (cur && letterChanged) {
    stmts.push(
      db
        .prepare("UPDATE campaign_letter_versions SET subject = ?, letter_text = ?, updated_at = ?, change_kind = CASE WHEN change_kind = 'initial' THEN 'initial' ELSE change_kind END WHERE id = ?")
        .bind(input.subject, input.letter, now, cur.id),
    );
  }
  // A published campaign whose text changed goes back through moderation.
  const textChanged =
    letterChanged ||
    campaign.title !== input.title ||
    (campaign.body_markdown ?? "") !== input.body ||
    (campaign.summary ?? "") !== input.summary ||
    (campaign.organization_name ?? "") !== (input.organizationName ?? "") ||
    (campaign.organization_url ?? "") !== (input.organizationUrl ?? "") ||
    (campaign.next_step_url ?? "") !== input.nextStepUrl ||
    (campaign.next_step_label ?? "") !== input.nextStepLabel;
  stmts.push(
    db
      .prepare(
        `UPDATE campaigns SET title = ?, summary = ?, body_markdown = ?, organization_name = ?, organization_url = ?, issue_id = ?,
           recipients = ?, goal = ?, allow_stories = ?, show_public_letters = ?, ask_for_updates = ?, current_version_id = ?, updated_at = ?,
           next_step_url = ?, next_step_label = ?,
           ends_at = CASE WHEN ? THEN ends_at ELSE ? END,
           ends_tz = CASE WHEN ? AND ends_at IS NOT NULL THEN ends_tz ELSE ? END,
           moderation_status = CASE WHEN ? AND status = 'published' THEN 'pending' ELSE moderation_status END
         WHERE id = ?`,
      )
      .bind(
        input.title, input.summary || null, input.body || null, input.organizationName || null, input.organizationUrl || null, input.issueId,
        input.recipients, input.goal, +input.allowStories, +input.showPublicLetters, +input.askForUpdates, versionId, now,
        input.nextStepUrl || null, input.nextStepLabel || null,
        input.endsUntouched ? 1 : 0, input.endsAt, input.endsUntouched ? 1 : 0, input.endsTz, textChanged ? 1 : 0,
        campaign.id,
      ),
  );
  await db.batch(stmts);
  return { newVersion };
}

export async function setStatus(db: D1Database, campaign: CampaignRow, status: "published" | "archived" | "draft"): Promise<void> {
  const now = new Date().toISOString();
  if (status === "published") {
    await db
      .prepare(
        `UPDATE campaigns SET status = 'published', published_at = ?, first_published_at = coalesce(first_published_at, ?),
           archived_at = NULL, updated_at = ?, moderation_status = CASE WHEN moderation_status = 'blocked' THEN 'blocked' ELSE 'pending' END
         WHERE id = ? AND status <> 'disabled'`,
      )
      .bind(now, now, now, campaign.id)
      .run();
  } else if (status === "archived") {
    await db.prepare("UPDATE campaigns SET status = 'archived', archived_at = ?, updated_at = ? WHERE id = ?").bind(now, now, campaign.id).run();
  }
}

/** Letters sent through the campaign, all versions, counted once per sender batch per office. */
export async function campaignCount(db: D1Database, campaignId: string): Promise<{ letters: number; people: number }> {
  const r = await db
    .prepare(
      // The same rule as the organizer's results (campaign-stats.server.ts): delivered or on its way.
      `SELECT count(*) AS letters, count(DISTINCT batch_id) AS people FROM message_submissions m
       WHERE m.campaign_id = ?1 AND ${outcomeSql("m.", "?2")} <> 'failed'`,
    )
    .bind(campaignId, captchaCutoff())
    .first<{ letters: number; people: number }>();
  return { letters: r?.letters ?? 0, people: r?.people ?? 0 };
}

export interface PublicLetter {
  id: string;
  signature: string;
  text: string;
  submitted_at: string;
}

/** Public letters shown on a campaign page: opt-in, moderated, one per sender batch. */
export async function publicLetters(db: D1Database, campaignId: string, limit = 10): Promise<PublicLetter[]> {
  const r = await db
    .prepare(
      `SELECT min(id) AS id, public_signature AS signature, message_body AS text, max(submitted_at) AS submitted_at
       FROM message_submissions
       WHERE campaign_id = ? AND is_public = 1 AND moderation_status = 'approved' AND public_signature IS NOT NULL
       GROUP BY batch_id
       ORDER BY submitted_at DESC
       LIMIT ?`,
    )
    .bind(campaignId, limit)
    .all<PublicLetter>();
  // Each office got its own greeting, and the signature has the sender's full name and city: show neither.
  return r.results.map((l) => ({ ...l, text: publicText(l.text) }));
}

export async function followCampaign(db: D1Database, campaignId: string, email: string): Promise<void> {
  await db
    .prepare("INSERT INTO campaign_followers (campaign_id, email, unsubscribe_token) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
    .bind(campaignId, email.trim().toLowerCase(), crypto.randomUUID())
    .run();
}

export async function campaignsCreatedToday(db: D1Database, userId: string): Promise<number> {
  const r = await db
    .prepare("SELECT count(*) AS n FROM campaigns WHERE organizer_user_id = ? AND created_at >= ?")
    .bind(userId, new Date(Date.now() - 86400_000).toISOString())
    .first<{ n: number }>();
  return r?.n ?? 0;
}

/** Whether people can send through this campaign right now: published, not blocked, and before its end time. */
export function isJoinable(c: Pick<CampaignRow, "status" | "moderation_status" | "ends_at">, now: number = Date.now()): boolean {
  return c.status === "published" && c.moderation_status !== "blocked" && !hasEnded(c.ends_at, now);
}

/** Published, but past the end time the organizer set. */
export function endedByDate(c: Pick<CampaignRow, "status" | "ends_at">, now: number = Date.now()): boolean {
  return c.status === "published" && hasEnded(c.ends_at, now);
}

export async function issueOptions(db: D1Database): Promise<Array<{ id: string; name: string }>> {
  const r = await db
    .prepare("SELECT id, name FROM issues WHERE status = 'active' ORDER BY kind DESC, name")
    .all<{ id: string; name: string }>();
  return r.results;
}

export function formValuesFrom(c: CampaignRow, v: LetterVersion | null) {
  return {
    title: c.title,
    summary: c.summary ?? "",
    body: c.body_markdown ?? "",
    subject: v?.subject ?? "",
    letter: v?.letter_text === "(draft)" ? "" : (v?.letter_text ?? ""),
    issueId: c.issue_id ?? "",
    recipients: c.recipients,
    goal: c.goal ? String(c.goal) : "",
    allowStories: Boolean(c.allow_stories),
    showPublicLetters: Boolean(c.show_public_letters),
    askForUpdates: Boolean(c.ask_for_updates),
    organizationName: c.organization_name ?? "",
    organizationUrl: c.organization_url ?? "",
    nextStepUrl: c.next_step_url ?? "",
    nextStepLabel: c.next_step_label ?? "",
    endsAt: c.ends_at ? utcToZonedInput(c.ends_at, c.ends_tz ?? DEFAULT_END_TZ) : "",
    // An end time saved without a zone was read as Eastern; show it that way, not in the browser's zone.
    endsTz: c.ends_tz ?? (c.ends_at ? DEFAULT_END_TZ : ""),
  };
}

export function inputToFormValues(i: CampaignInput) {
  const { endsLocal, endsAt: _utc, ...rest } = i;
  return { ...rest, issueId: i.issueId ?? "", goal: i.goal ? String(i.goal) : "", endsAt: endsLocal, endsTz: i.endsTz };
}

/** Browse list: published, not blocked or limited, most active first. */
export async function browseCampaigns(db: D1Database, { issueId, limit = 30 }: { issueId?: string; limit?: number } = {}) {
  const since = new Date(Date.now() - 30 * 86400_000).toISOString();
  const r = await db
    .prepare(
      `SELECT c.slug, c.title, c.summary, i.name AS topic,
              (SELECT count(DISTINCT ms.batch_id) FROM message_submissions ms WHERE ms.campaign_id = c.id AND ${outcomeSql("ms.", "?2")} <> 'failed') AS count,
              (SELECT count(DISTINCT ms.batch_id) FROM message_submissions ms WHERE ms.campaign_id = c.id AND ${outcomeSql("ms.", "?2")} <> 'failed' AND ms.submitted_at >= ?1) AS recent,
              coalesce(c.organization_name, CASE WHEN (p.visibility = 'public' OR (p.visibility = 'selective' AND p.show_campaigns = 1)) AND p.moderation_status <> 'blocked' THEN p.display_name END) AS organizer
       FROM campaigns c LEFT JOIN issues i ON i.id = c.issue_id LEFT JOIN profiles p ON p.user_id = c.organizer_user_id
       WHERE c.status = 'published' AND c.moderation_status IN ('approved', 'pending') AND (c.ends_at IS NULL OR c.ends_at > ?3) ${issueId ? "AND c.issue_id = ?5" : ""}
       ORDER BY recent DESC, c.first_published_at DESC
       LIMIT ?4`,
    )
    .bind(...[since, captchaCutoff(), new Date().toISOString(), limit, ...(issueId ? [issueId] : [])])
    .all<{ slug: string; title: string; summary: string | null; topic: string | null; count: number; recent: number; organizer: string | null }>();
  return r.results;
}

export async function campaignModerationTextFor(db: D1Database, id: string): Promise<string> {
  const c = await getCampaignById(db, id);
  const v = c ? await currentVersion(db, c) : null;
  if (!c || !v) return "";
  return [
    `Title: ${c.title}`,
    c.summary ? `Summary: ${c.summary}` : "",
    c.body_markdown ? `Page text: ${c.body_markdown}` : "",
    c.organization_name ? `Organization: ${c.organization_name} ${c.organization_url ?? ""}` : "",
    c.next_step_url ? `Next step: ${c.next_step_label || "Learn more"} ${c.next_step_url}` : "",
    `Letter subject: ${v.subject}`,
    `Letter: ${v.letter_text}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
