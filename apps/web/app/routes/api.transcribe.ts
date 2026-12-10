// Voice notes: the write page sends one spoken phrase at a time as a small WAV file
// and gets the words back. Audio and text pass straight through; nothing is stored or logged.
import type { Route } from "./+types/api.transcribe";
import { env } from "~/lib/config.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp, readAddress } from "~/lib/flow.server";
import { hit, hitMonthly } from "~/lib/rate-limit.server";
import { MAX_WAV_BYTES, readCapped, transcribeWav, wavSeconds } from "~/lib/transcribe.server";

const headers = { "Cache-Control": "private, no-store" };

/**
 * Seconds of audio per calendar month (UTC), site-wide, so a flood can't run up the bill.
 * Whisper costs about $0.0005 a minute, so 1,000 hours is about $31. Most speech is heard twice
 * (phrase by phrase, then once more to fix punctuation), so that is ~500 hours of talking.
 * Change it with TRANSCRIBE_MONTHLY_SECONDS.
 */
export const DEFAULT_MONTHLY_SECONDS = 3_600_000;

export function loader() {
  return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
}

export async function action({ request }: Route.ActionArgs) {
  if (!env.AI && !env.TRANSCRIBE_DEV_URL) {
    return Response.json({ enabled: false, error: "Voice notes aren't available on this server. You can type instead." }, { status: 503, headers });
  }
  // Only people on the write page, with a verified address, can use it: it isn't a free speech-to-text service.
  if (!(await readAddress(request.headers.get("X-Address-Token")))) {
    return Response.json({ stop: true, error: "This page has expired. Reload it to use voice notes again; your notes stay in the box." }, { status: 401, headers });
  }
  // Rate limit before reading any audio. About 20 phrases a minute is fast talking, and each stretch of phrases is sent once more to fix its punctuation.
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  const id = ip || "no-ip";
  const burst = await hit(env.DB, `voice-min:${id}`, { limit: 60, windowSeconds: 60 });
  const hourly = burst.ok ? await hit(env.DB, `voice:${id}`, { limit: ip ? 300 : 100, windowSeconds: 3600 }) : burst;
  if (!hourly.ok) {
    return Response.json({ stop: true, error: "You've used voice notes a lot just now. Type for a bit, or try again later." }, { status: 429, headers });
  }
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_WAV_BYTES) {
    return Response.json({ error: "That phrase was too long to turn into text." }, { status: 413, headers });
  }
  const bytes = await readCapped(request, MAX_WAV_BYTES);
  if (!bytes) return Response.json({ error: "That phrase was too long to turn into text." }, { status: 413, headers });
  const seconds = wavSeconds(bytes);
  if (seconds === null) return Response.json({ error: "bad_request" }, { status: 400, headers });

  const monthlyLimit = Number(env.TRANSCRIBE_MONTHLY_SECONDS) > 0 ? Number(env.TRANSCRIBE_MONTHLY_SECONDS) : DEFAULT_MONTHLY_SECONDS;
  if (!(await hitMonthly(env.DB, "voice-seconds:month", monthlyLimit, Date.now(), Math.ceil(seconds))).ok) {
    return Response.json({ enabled: false, error: "Voice notes are paused for now. You can type instead." }, { status: 503, headers });
  }

  try {
    const text = await transcribeWav(bytes, { ai: env.AI, devUrl: env.TRANSCRIBE_DEV_URL });
    return Response.json({ text }, { headers });
  } catch (e) {
    // The name only: a provider's message could echo what was sent.
    console.error("transcription failed", e instanceof Error ? e.name : "unknown");
    return Response.json({ error: "We couldn't turn part of that into text. Try again, or type instead." }, { status: 502, headers });
  }
}
