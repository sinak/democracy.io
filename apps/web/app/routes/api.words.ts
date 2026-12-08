// "Find your words" endpoint. Text passes through to the AI and back; nothing is stored or logged.
import type { Route } from "./+types/api.words";
import { env } from "~/lib/config.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";
import { hit } from "~/lib/rate-limit.server";
import { DEFAULT_QUESTIONS, assembleOwnWords, groundingQuestions, tightenSuggestions } from "~/lib/socratic.server";

export async function action({ request }: Route.ActionArgs) {
  const body = (await request.json().catch(() => null)) as {
    step?: string;
    vent?: string;
    answers?: Array<{ question: string; answer: string }>;
    draft?: string;
    recipients?: string[];
    maxLength?: number;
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
    const questions = llm.apiKey ? await groundingQuestions(llm, { vent: String(body.vent ?? ""), recipients }) : DEFAULT_QUESTIONS;
    return Response.json({ questions }, { headers });
  }
  if (body.step === "tighten") {
    const answers = (body.answers ?? []).slice(0, 5).map((a) => ({ question: String(a.question ?? ""), answer: String(a.answer ?? "").slice(0, 2000) }));
    const draft = String(body.draft ?? "").trim() || assembleOwnWords(String(body.vent ?? "").slice(0, 4000), answers);
    if (!draft) return Response.json({ error: "Write a few words first." }, { status: 400 });
    if (!llm.apiKey) return Response.json({ draft, edits: [], aiOff: true }, { headers });
    try {
      const edits = await tightenSuggestions(llm, { draft, recipients, maxLength: Math.min(Number(body.maxLength) || 10_000, 10_000) });
      return Response.json({ draft, edits }, { headers });
    } catch {
      return Response.json({ draft, edits: [], error: "Suggestions aren't available right now. Your words are below; you can edit them yourself." }, { headers });
    }
  }
  return Response.json({ error: "bad_request" }, { status: 400 });
}
