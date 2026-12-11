// "Find your words" endpoint. Text passes through to the AI and back; nothing is stored or logged.
import type { Route } from "./+types/api.words";
import { env } from "~/lib/config.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp, readAddress } from "~/lib/flow.server";
import { hit } from "~/lib/rate-limit.server";
import { DEFAULT_QUESTIONS, OWN_DRAFT_THIN_WORDS, assembleOwnWords, canOfferFuller, wordCount, fullerDraft, groundingQuestions, tightenSuggestions } from "~/lib/socratic.server";
import { briefFor, currentBriefs, type TopicBrief } from "~/lib/news.server";

const publicBrief = (b: TopicBrief | null) => (b ? { name: b.name, slug: b.slug, summary: b.summary, sources: b.sources, generatedAt: b.generatedAt } : null);

export async function action({ request }: Route.ActionArgs) {
  const body = (await request.json().catch(() => null)) as {
    step?: string;
    vent?: string;
    answers?: Array<{ question: string; answer: string }>;
    draft?: string;
    topicId?: string | null;
    topicSlug?: string | null;
    recipients?: string[];
    maxLength?: number;
    /** The signed address token from the write page. Only its city and state are used. */
    address?: string | null;
  } | null;
  if (!body) return Response.json({ error: "bad_request" }, { status: 400 });
  const llm = { baseUrl: env.OPENROUTER_BASE_URL, apiKey: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL };
  const recipients = (body.recipients ?? []).map(String).slice(0, 5);
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (ip && !(await hit(env.DB, `words:${ip}`, { limit: 40, windowSeconds: 3600 })).ok) {
    return Response.json({ error: "Too many requests. Please try again in a bit." }, { status: 429 });
  }
  const headers = { "Cache-Control": "no-store" };
  if (body.step === "questions") {
    if (!llm.apiKey) return Response.json({ questions: DEFAULT_QUESTIONS, news: null }, { headers });
    // The topic the page already knows (a campaign's or one picked on a topic page), if any.
    const hint = body.topicSlug ? await env.DB.prepare("SELECT id FROM issues WHERE slug = ?").bind(String(body.topicSlug)).first<{ id: string }>() : null;
    const briefs = await currentBriefs(env.DB).catch(() => []);
    const r = await groundingQuestions(llm, {
      vent: String(body.vent ?? ""),
      recipients,
      news: briefs.map((b) => ({ id: b.issueId, topic: b.name, summary: b.summary })),
      topicId: hint?.id ?? null,
    });
    const brief = r.topicId ? (briefs.find((b) => b.issueId === r.topicId) ?? (await briefFor(env.DB, r.topicId))) : null;
    return Response.json({ questions: r.questions, news: publicBrief(brief), topicId: brief?.issueId ?? null }, { headers });
  }
  if (body.step === "tighten" || body.step === "fuller") {
    const answers = (body.answers ?? []).slice(0, 5).map((a) => ({ question: String(a.question ?? ""), answer: String(a.answer ?? "").slice(0, 2000) }));
    const fromDraft = String(body.draft ?? "").trim();
    const draft = fromDraft || assembleOwnWords(String(body.vent ?? "").slice(0, 4000), answers);
    if (!draft) return Response.json({ error: "Write a few words first." }, { status: 400 });
    const maxLength = Math.min(Number(body.maxLength) || 10_000, 10_000);
    if (body.step === "tighten") {
      // A short note can also get a fuller version, which the page asks for separately (on a click).
      // Their own finished draft is only rewritten in full when it's quite short; longer ones are tidied.
      const thin = canOfferFuller(draft, maxLength) && (!fromDraft || wordCount(draft) < OWN_DRAFT_THIN_WORDS);
      if (!llm.apiKey) return Response.json({ draft, edits: [], thin: false, aiOff: true }, { headers });
      const tid = await topicIdFor(body);
      const brief = tid ? await briefFor(env.DB, tid).catch(() => null) : null;
      const news = brief ? { id: brief.issueId, topic: brief.name, summary: brief.summary } : null;
      try {
        const edits = await tightenSuggestions(llm, { draft, recipients, maxLength, news });
        return Response.json({ draft, edits, thin, news: publicBrief(brief) }, { headers });
      } catch {
        return Response.json({ draft, edits: [], thin, news: publicBrief(brief), error: "Suggestions aren't available right now." }, { headers });
      }
    }
    if (!llm.apiKey || !canOfferFuller(draft, maxLength)) return Response.json({ fuller: null }, { headers });
    try {
      const fuller = await fullerDraft(llm, {
        draft,
        // The page sends answers only when the draft came from them, so a bare "Yes" keeps its question.
        answers,
        recipients,
        place: await placeFor(body.address),
        maxLength,
        news: await newsFor(body),
      });
      return Response.json({ fuller }, { headers });
    } catch {
      return Response.json({ fuller: null, error: "unavailable" }, { headers });
    }
  }
  return Response.json({ error: "bad_request" }, { status: 400 });
}

/** The topic the page knows or the questions step picked, if any. */
async function topicIdFor(body: { topicId?: string | null; topicSlug?: string | null }): Promise<string | null> {
  if (body.topicId) return String(body.topicId);
  if (!body.topicSlug) return null;
  return (await env.DB.prepare("SELECT id FROM issues WHERE slug = ?").bind(String(body.topicSlug)).first<{ id: string }>())?.id ?? null;
}

/** The news brief for that topic, in the shape the AI prompts take. */
async function newsFor(body: { topicId?: string | null; topicSlug?: string | null }) {
  const tid = await topicIdFor(body);
  const brief = tid ? await briefFor(env.DB, tid) : null;
  return brief ? { id: brief.issueId, topic: brief.name, summary: brief.summary } : null;
}

/** "San Francisco, CA" from the signed address token: city and state only, never the street. */
async function placeFor(token: string | null | undefined): Promise<string | null> {
  const a = await readAddress(token ? String(token) : null).catch(() => null);
  // Military mail (APO/FPO) has no real city to name.
  if (!a || ["AA", "AE", "AP"].includes(a.state)) return null;
  return [a.components?.cityName, a.state].filter(Boolean).join(", ") || null;
}
