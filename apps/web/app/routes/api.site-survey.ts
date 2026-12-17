// The sent page's old-site/new-site question posts each step here as JSON
// (components/site-survey.tsx). Nothing about the sender is stored with it.
import type { Route } from "./+types/api.site-survey";
import { env } from "~/lib/config.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";
import { hit } from "~/lib/rate-limit.server";
import { parseSurveyAnswer } from "~/lib/site-survey";
import { saveSurveyAnswer } from "~/lib/site-survey.server";

const MAX_BODY = 8_000;
const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function action({ request }: Route.ActionArgs) {
  // The rate limit comes first, before the body is read. An answer is three posts at most.
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (!(await hit(env.DB, ip ? `survey:${ip}` : "survey:no-ip", { limit: ip ? 20 : 200, windowSeconds: 3600 })).ok) return json({ ok: false }, 429);
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY) return json({ ok: false }, 413);
  const text = await request.text().catch(() => "");
  if (text.length > MAX_BODY) return json({ ok: false }, 413);
  let raw: unknown = null;
  try {
    raw = JSON.parse(text);
  } catch {
    /* not JSON: refused below */
  }
  const answer = parseSurveyAnswer(raw);
  if (!answer) return json({ ok: false }, 400);
  try {
    // Past the hour an answer can be added to, there is nothing to tell the visitor: their answer is already in.
    await saveSurveyAnswer(env.DB, answer, request.headers.get("User-Agent"));
  } catch {
    return json({ ok: false }, 503);
  }
  return json({ ok: true }, 200);
}
