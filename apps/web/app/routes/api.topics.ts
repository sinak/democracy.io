// Suggests each office's topic option for a draft message (called as the person types).
import type { Route } from "./+types/api.topics";
import { env } from "~/lib/config.server";
import { suggestTopics } from "~/lib/topics.server";
import { hit } from "~/lib/rate-limit.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";

export async function action({ request }: Route.ActionArgs) {
  const body = (await request.json().catch(() => null)) as {
    message?: string;
    offices?: Array<{ bioguideId: string; options: Array<{ label: string; value: string }> }>;
  } | null;
  if (!body?.message || !Array.isArray(body.offices) || body.offices.length > 5) return Response.json({ perOffice: {} }, { status: 400 });
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (ip && !(await hit(env.DB, `topics:${ip}`, { limit: 60, windowSeconds: 3600 })).ok) return Response.json({ perOffice: {} }, { status: 429 });
  const areas = await env.DB.prepare("SELECT name FROM issues WHERE kind = 'policy_area' ORDER BY name").all<{ name: string }>();
  const out = await suggestTopics(
    { baseUrl: env.OPENROUTER_BASE_URL, apiKey: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL },
    body.message.slice(0, 10_000),
    body.offices.map((o) => ({ bioguideId: String(o.bioguideId), options: (o.options ?? []).slice(0, 200) })),
    areas.results.map((r) => r.name),
  );
  return Response.json(out, { headers: { "Cache-Control": "no-store" } });
}
