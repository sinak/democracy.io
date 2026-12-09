// A feedback report, posted by the /feedback form (routes/feedback.tsx) or by
// the floating Feedback button as JSON (routes/api.feedback.ts). One handler,
// so both get the same rate limit, size cap, cleaning and consent rules.
import { env } from "./config.server";
import { getUser } from "./auth.server";
import { hashIp } from "./crypto.server";
import { clientIp } from "./flow.server";
import { hit } from "./rate-limit.server";
import { cleanDetails, saveFeedback, validateFeedback } from "./feedback.server";
import { FEEDBACK_KINDS, MAX_FEEDBACK, type FeedbackKind } from "./constants";

const BIOGUIDE = /^[A-Z]\d{6}$/;

/** Offices a page can attach through the link, e.g. ?offices=S001150,P000197 from a failed send. */
export function officesFrom(params: URLSearchParams): string[] {
  return (params.get("offices") ?? "").split(",").filter((o) => BIOGUIDE.test(o)).slice(0, 5);
}

const MAX_BODY = 64_000;

/** The form, read with a hard byte cap (a request without Content-Length could otherwise be any size). Null if too big. */
async function readForm(request: Request): Promise<FormData | null> {
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY || !request.body) return request.body ? null : new FormData();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    body.set(c, at);
    at += c.byteLength;
  }
  return new Response(body, { headers: { "Content-Type": request.headers.get("Content-Type") ?? "" } }).formData();
}

export interface FeedbackValues {
  kind: FeedbackKind | null;
  message: string;
  page: string | null;
  replyEmail: string | null;
}
export type FeedbackResult = { sent: true; kind: FeedbackKind } | { sent: false; errors: string[]; values: FeedbackValues | null };

export async function handleFeedbackPost(request: Request): Promise<{ status: number; body: FeedbackResult }> {
  const fail = (status: number, errors: string[], values: FeedbackValues | null = null) => ({ status, body: { sent: false as const, errors, values } });
  // The rate limit comes first, before the body is read.
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (!(await hit(env.DB, ip ? `feedback:${ip}` : "feedback:no-ip", { limit: ip ? 10 : 50, windowSeconds: 3600 })).ok) {
    return fail(429, ["You've sent a lot of feedback this hour. Please try again later."]);
  }
  const form = await readForm(request).catch(() => null);
  if (!form) return fail(413, ["That's too long to send. Please shorten it."]);
  const input = {
    kind: String(form.get("kind") ?? ""),
    message: String(form.get("message") ?? ""),
    page: String(form.get("from") ?? "") || null,
    replyEmail: String(form.get("email") ?? "").trim() || null,
  };
  const errors = validateFeedback(input);
  const values: FeedbackValues = {
    ...input,
    kind: FEEDBACK_KINDS.includes(input.kind as FeedbackKind) ? (input.kind as FeedbackKind) : null,
    message: input.message.slice(0, MAX_FEEDBACK),
  };
  if (errors.length) return fail(400, errors, values);
  const user = await getUser(env.DB, request).catch(() => null);
  // From the floating Feedback button, when "Include technical details" is on.
  const technical = cleanDetails(form.get("details"));
  const offices = [...officesFrom(new URLSearchParams(String(form.get("context") ?? ""))), ...((technical?.failed_offices as string[] | undefined) ?? [])];
  try {
    await saveFeedback(env.DB, {
      ...input,
      userId: user?.id ?? null,
      ipHash: ip,
      userAgent: request.headers.get("User-Agent"),
      context: { ...(offices.length ? { failedOffices: [...new Set(offices)].slice(0, 5) } : {}), ...(technical ? { technical } : {}) },
      // Only forms whose copy says "we'll email you when it's fixed" send this; a form loaded
      // before that copy existed (email for replies only) doesn't, so its sender isn't signed up.
      notifyWhenFixed: form.get("notify_when_fixed") === "1",
      // Bots fill every field; people never see this one. Kept (as spam) rather than dropped, in case autofill filled it.
      spam: Boolean(String(form.get("dio_extra_field") ?? "")),
    });
  } catch {
    return fail(503, ["We couldn't save that just now. Please try again in a minute."], values);
  }
  return { status: 200, body: { sent: true, kind: input.kind as FeedbackKind } };
}
