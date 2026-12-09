// "Find your words" endpoint. Text passes through to the AI and back; nothing is stored or logged.
import type { Route } from "./+types/api.words";
import { env } from "~/lib/config.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";
import { hit } from "~/lib/rate-limit.server";
import { DEFAULT_QUESTIONS, assembleOwnWords, fullerDraft, groundingQuestions, isThin, tightenSuggestions } from "~/lib/socratic.server";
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
    /** City and state from the person's verified address, e.g. "Oakland, CA". Never the street. */
    place?: string | null;
    /** True on a campaign, where the person's story goes above the campaign letter. */
    campaign?: boolean;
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
  if (body.step === "tighten") {
    const answers = (body.answers ?? []).slice(0, 5).map((a) => ({ question: String(a.question ?? ""), answer: String(a.answer ?? "").slice(0, 2000) }));
    const draft = String(body.draft ?? "").trim() || assembleOwnWords(String(body.vent ?? "").slice(0, 4000), answers);
    if (!draft) return Response.json({ error: "Write a few words first." }, { status: 400 });
    if (!llm.apiKey) return Response.json({ draft, edits: [], aiOff: true }, { headers });
    try {
      const slugId = !body.topicId && body.topicSlug ? (await env.DB.prepare("SELECT id FROM issues WHERE slug = ?").bind(String(body.topicSlug)).first<{ id: string }>())?.id : null;
      const tid = body.topicId ? String(body.topicId) : slugId;
      const brief = tid ? await briefFor(env.DB, tid) : null;
      const news = brief ? { id: brief.issueId, topic: brief.name, summary: brief.summary } : null;
      const maxLength = Math.min(Number(body.maxLength) || 10_000, 10_000);
      const place = typeof body.place === "string" ? body.place.slice(0, 80) : null;
      // A thin note also gets a fuller version to use or ignore. Not on a campaign: there the
      // story sits above a full campaign letter already.
      const [edits, fuller] = await Promise.allSettled([
        tightenSuggestions(llm, { draft, recipients, maxLength, news }),
        !body.campaign && isThin(draft) ? fullerDraft(llm, { draft, recipients, place, maxLength, news }) : Promise.resolve(null),
      ]);
      const fullerText = fuller.status === "fulfilled" ? fuller.value : null;
      if (edits.status === "rejected" && !fullerText) throw edits.reason;
      return Response.json({ draft, edits: edits.status === "fulfilled" ? edits.value : [], fuller: fullerText }, { headers });
    } catch {
      return Response.json({ draft, edits: [], error: "Suggestions aren't available right now. Your words are below; you can edit them yourself." }, { headers });
    }
  }
  return Response.json({ error: "bad_request" }, { status: 400 });
}
