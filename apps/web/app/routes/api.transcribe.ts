// Voice notes: the page sends one spoken phrase at a time as a small WAV file and
// gets the words back. Audio and text pass straight through; nothing is stored or logged.
import type { Route } from "./+types/api.transcribe";
import { env } from "~/lib/config.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";
import { hit, hitMonthly } from "~/lib/rate-limit.server";
import { MAX_WAV_BYTES, looksLikeWav, transcribeWav } from "~/lib/transcribe.server";

const headers = { "Cache-Control": "private, no-store" };

/**
 * Phrases per calendar month (UTC), site-wide, so a flood can't run up the bill.
 * At about $0.0005 a minute this is a few dollars. Change it with TRANSCRIBE_MONTHLY_LIMIT.
 */
export const DEFAULT_MONTHLY_LIMIT = 300_000;

export function loader() {
  return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
}

export async function action({ request }: Route.ActionArgs) {
  if (!env.AI && !env.TRANSCRIBE_DEV_URL) {
    return Response.json({ enabled: false, error: "Voice notes aren't available on this server. You can type instead." }, { status: 503, headers });
  }
  const declared = Number(request.headers.get("Content-Length") ?? 0);
  if (declared > MAX_WAV_BYTES) return Response.json({ error: "That recording is too long." }, { status: 413, headers });
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length > MAX_WAV_BYTES) return Response.json({ error: "That recording is too long." }, { status: 413, headers });
  if (!looksLikeWav(bytes)) return Response.json({ error: "bad_request" }, { status: 400, headers });

  // A minute of talking is about six phrases, so this allows a lot of voice notes per hour.
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  const perIp = ip ? { key: `voice:${ip}`, limit: 300 } : { key: "voice:no-ip", limit: 100 };
  if (!(await hit(env.DB, perIp.key, { limit: perIp.limit, windowSeconds: 3600 })).ok) {
    return Response.json({ error: "You've used voice notes a lot in the last hour. Type for now, or try again later." }, { status: 429, headers });
  }
  const monthlyLimit = Number(env.TRANSCRIBE_MONTHLY_LIMIT) > 0 ? Number(env.TRANSCRIBE_MONTHLY_LIMIT) : DEFAULT_MONTHLY_LIMIT;
  if (!(await hitMonthly(env.DB, "voice:month", monthlyLimit)).ok) {
    return Response.json({ enabled: false, error: "Voice notes are paused for now. You can type instead." }, { status: 503, headers });
  }

  try {
    const text = await transcribeWav(bytes, { ai: env.AI, devUrl: env.TRANSCRIBE_DEV_URL });
    return Response.json({ text }, { headers });
  } catch (e) {
    console.error("transcription failed", e instanceof Error ? e.message : "unknown");
    return Response.json({ error: "We couldn't turn that into text just now. Try again, or type instead." }, { status: 502, headers });
  }
}
