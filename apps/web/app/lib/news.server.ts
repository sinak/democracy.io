// Topic news briefs: a few neutral sentences on what's happening in Congress on a
// topic, with sources, researched in the background with web search.
//
// Privacy: the search only ever sees the topic's name ("School counselor funding"),
// never anything a person typed. Briefs are shared by everyone writing on the topic.
import type { LlmConfig } from "./openrouter.server";
import { arr, LlmUnavailableError, obj, str } from "./openrouter.server";

const BRIEF_SCHEMA = obj({ summary: str, sources: arr(obj({ title: str, url: str })) });

export interface Source {
  title: string;
  url: string;
}

export interface TopicBrief {
  issueId: string;
  name: string;
  slug: string;
  summary: string;
  sources: Source[];
  generatedAt: string;
}

/** A brief is shown for this long; the daily job refreshes it well before. */
export const BRIEF_MAX_AGE_DAYS = 4;
const REFRESH_AFTER_HOURS = 22;

interface ResearchConfig extends LlmConfig {
  researchModel?: string;
}

function cleanSources(raw: unknown): Source[] {
  if (!Array.isArray(raw)) return [];
  const out: Source[] = [];
  for (const s of raw) {
    const url = String((s as Source)?.url ?? "");
    const title = String((s as Source)?.title ?? "").trim();
    try {
      const u = new URL(url);
      if (u.protocol !== "https:") continue;
      if (out.some((o) => o.url === u.href)) continue;
      out.push({ url: u.href, title: (title || u.hostname).slice(0, 160) });
    } catch {
      continue;
    }
  }
  return out.slice(0, 5);
}

/** URLs the search actually returned, from the response's url_citation annotations. */
function citedUrls(data: unknown): Set<string> {
  const urls = new Set<string>();
  const walk = (v: unknown) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) return v.forEach(walk);
    const o = v as Record<string, unknown>;
    if (o.type === "url_citation" && typeof o.url === "string") urls.add(o.url);
    for (const k of Object.keys(o)) walk(o[k]);
  };
  walk(data);
  return urls;
}

function outputText(data: { output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }> }): string {
  const msgs = (data.output ?? []).filter((o) => o.type === "message");
  const last = msgs[msgs.length - 1];
  return (last?.content ?? []).filter((c) => c.type === "output_text").map((c) => c.text ?? "").join("");
}

/** Researches one topic with web search. Returns null when there's nothing solid to say. */
export async function researchTopic(
  cfg: ResearchConfig,
  topic: { name: string; area?: string | null },
  { now = new Date(), fetchImpl = fetch }: { now?: Date; fetchImpl?: typeof fetch } = {},
): Promise<{ summary: string; sources: Source[]; model: string } | null> {
  if (!cfg.apiKey) throw new LlmUnavailableError("AI is not configured.");
  const model = cfg.researchModel ?? cfg.model ?? "openai/gpt-6-luna";
  const today = now.toISOString().slice(0, 10);
  const instructions = [
    `Today is ${today}. You brief constituents who are about to write to their members of the U.S. Congress.`,
    `Search the web for news from the last 30 days about the U.S. federal policy topic below: bills, votes, hearings, agency actions or court rulings.`,
    "Write 2 to 4 short, plain sentences on what is happening now and what Congress could do next. Name specific bills (with numbers) and dates when you find them.",
    "Strictly neutral and factual: no opinions, no adjectives that take a side, no advice on what to think. Describe each side's position only if both are covered.",
    "Use only facts from your search results, and cite the pages you used. Prefer news organizations and congress.gov or other .gov sources.",
    "If there is no recent federal news on this topic, return an empty summary.",
    'Return only JSON {"summary":string,"sources":[{"title":string,"url":string}]}.',
  ].join(" ");
  const request = (strict: boolean) => fetchImpl(`${(cfg.baseUrl ?? "https://openrouter.ai/api/v1").replace(/\/$/, "")}/responses`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${cfg.apiKey}`,
      "HTTP-Referer": "https://democracy.io",
      "X-Title": "Democracy.io",
    },
    body: JSON.stringify({
      model,
      instructions,
      input: JSON.stringify({ topic: topic.name, policyArea: topic.area ?? undefined }),
      tools: [{ type: "openrouter:web_search", parameters: { engine: "exa", max_results: 6, search_context_size: "low" } }],
      max_tool_calls: 2,
      reasoning: { effort: "medium" },
      max_output_tokens: 3000,
      // Structured output where a provider supports it; otherwise plain text that we parse.
      ...(strict ? { text: { format: { type: "json_schema", name: "brief", strict: true, schema: BRIEF_SCHEMA } } } : {}),
      plugins: [{ id: "response-healing" }],
      provider: { data_collection: "deny", ...(strict ? { require_parameters: true } : {}) },
    }),
    signal: AbortSignal.timeout(90_000),
  }).catch((e: Error) => {
    throw new LlmUnavailableError(`Research request failed: ${e.name}`);
  });
  let res = await request(true);
  if (res.status === 404 || res.status === 400) res = await request(false);
  if (!res.ok) throw new LlmUnavailableError(`Research returned ${res.status}`);
  const data = (await res.json()) as Parameters<typeof outputText>[0];
  const text = outputText(data).trim();
  let parsed: { summary?: unknown; sources?: unknown };
  try {
    parsed = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    throw new LlmUnavailableError("Research returned invalid JSON.");
  }
  const summary = String(parsed.summary ?? "").trim().slice(0, 900);
  // Only keep sources the search really returned, so a made-up link can't slip through.
  const cited = citedUrls(data);
  const sources = cleanSources(parsed.sources).filter((s) => cited.size === 0 || cited.has(s.url) || [...cited].some((c) => c.startsWith(s.url) || s.url.startsWith(c)));
  if (!summary || !sources.length) return null;
  return { summary, sources, model };
}

/** Every policy area, plus specific issues people are writing about lately, oldest brief first. */
async function topicsToRefresh(db: D1Database, limit: number, now: Date) {
  const since = new Date(now.getTime() - 14 * 86400_000).toISOString();
  const stale = new Date(now.getTime() - REFRESH_AFTER_HOURS * 3600_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT id, name, area FROM (
         SELECT i.id, i.name, a.name AS area, b.generated_at,
                (i.id IN (SELECT issue_id FROM message_topics WHERE submitted_at >= ?)
                 OR i.id IN (SELECT policy_area_id FROM message_topics WHERE submitted_at >= ?)
                 OR i.id IN (SELECT issue_id FROM campaigns WHERE status = 'published' AND issue_id IS NOT NULL AND (ends_at IS NULL OR ends_at > ?))) AS busy,
                i.kind
         FROM issues i
         LEFT JOIN issues a ON a.id = i.policy_area_id
         LEFT JOIN topic_briefs b ON b.issue_id = i.id
         WHERE i.status = 'active' AND (b.generated_at IS NULL OR b.generated_at < ?)
       )
       WHERE busy OR kind = 'policy_area'
       -- Topics people are writing about first, then ones never researched, then the stalest.
       ORDER BY busy DESC, generated_at IS NOT NULL, generated_at
       LIMIT ?`,
    )
    .bind(since, since, now.toISOString(), stale, limit)
    .all<{ id: string; name: string; area: string | null }>();
  return results;
}

/** Hourly job: refreshes a few briefs at a time so no run takes long. */
export async function refreshTopicBriefs(db: D1Database, cfg: ResearchConfig, { limit = 3, now = new Date(), fetchImpl }: { limit?: number; now?: Date; fetchImpl?: typeof fetch } = {}) {
  if (!cfg.apiKey) return 0;
  let done = 0;
  for (const t of await topicsToRefresh(db, limit, now)) {
    const brief = await researchTopic(cfg, { name: t.name, area: t.area }, { now, fetchImpl }).catch(() => undefined);
    if (brief === undefined) continue; // failed: try again next run
    const at = now.toISOString();
    if (brief === null) {
      // Nothing recent: remember that, so the topic isn't searched again until tomorrow.
      await db
        .prepare("INSERT INTO topic_briefs (issue_id, summary, sources, model, generated_at) VALUES (?, '', '[]', NULL, ?) ON CONFLICT (issue_id) DO UPDATE SET summary = '', sources = '[]', generated_at = excluded.generated_at")
        .bind(t.id, at)
        .run();
    } else {
      await db
        .prepare(
          `INSERT INTO topic_briefs (issue_id, summary, sources, model, generated_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (issue_id) DO UPDATE SET summary = excluded.summary, sources = excluded.sources, model = excluded.model, generated_at = excluded.generated_at`,
        )
        .bind(t.id, brief.summary, JSON.stringify(brief.sources), brief.model, at)
        .run();
    }
    done++;
  }
  return done;
}

type BriefRow = { issue_id: string; name: string; slug: string; summary: string; sources: string; generated_at: string };
const toBrief = (r: BriefRow): TopicBrief => ({
  issueId: r.issue_id,
  name: r.name,
  slug: r.slug,
  summary: r.summary,
  sources: cleanSources(JSON.parse(r.sources || "[]")),
  generatedAt: r.generated_at,
});

/** The current brief for a topic, if there's a recent one with something to say. */
export async function briefFor(db: D1Database, issueId: string, now = new Date()): Promise<TopicBrief | null> {
  const fresh = new Date(now.getTime() - BRIEF_MAX_AGE_DAYS * 86400_000).toISOString();
  const r = await db
    .prepare(
      `SELECT b.issue_id, i.name, i.slug, b.summary, b.sources, b.generated_at FROM topic_briefs b JOIN issues i ON i.id = b.issue_id
       WHERE b.issue_id = ? AND b.summary <> '' AND b.generated_at >= ? AND i.status = 'active'`,
    )
    .bind(issueId, fresh)
    .first<BriefRow>();
  return r ? toBrief(r) : null;
}

/** All current briefs, for matching what someone writes to a topic. */
export async function currentBriefs(db: D1Database, { limit = 40, now = new Date() }: { limit?: number; now?: Date } = {}): Promise<TopicBrief[]> {
  const fresh = new Date(now.getTime() - BRIEF_MAX_AGE_DAYS * 86400_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT b.issue_id, i.name, i.slug, b.summary, b.sources, b.generated_at FROM topic_briefs b JOIN issues i ON i.id = b.issue_id
       WHERE b.summary <> '' AND julianday(b.generated_at) BETWEEN julianday(?) AND julianday(?) AND i.status = 'active' ORDER BY b.generated_at DESC LIMIT ?`,
    )
    .bind(fresh, now.toISOString(), limit)
    .all<BriefRow>();
  return results.map(toBrief);
}
