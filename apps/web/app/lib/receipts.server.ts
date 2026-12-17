import { createCookie } from "react-router";
import { randomToken, signValue, verifyValue } from "./crypto.server";
import { sessionSecret } from "./flow.server";
import type { SendOutcome } from "./send.server";

const RECEIPT_TTL = 6 * 3600;
const MAX_GUEST_SENDS = 10;

export interface Outcome {
  id: string;
  name: string;
  status: SendOutcome["status"] | "cancelled";
  captchaUrl?: string;
  bioguideId: string;
}

interface Receipt {
  outcomes: Outcome[];
  campaign: { slug: string; title: string } | null;
  signedIn: boolean;
}

export function signReceipt({ outcomes, campaign, signedIn }: Receipt) {
  return signValue(sessionSecret(), {
    kind: "receipt",
    outcomes,
    campaign: campaign && { slug: campaign.slug, title: campaign.title },
    signedIn,
  }, RECEIPT_TTL);
}

export function newReceipt(outcomes: SendOutcome[], campaign: Receipt["campaign"], signedIn: boolean) {
  return signReceipt({
    outcomes: outcomes.map((o) => ({ id: o.submissionId, name: o.recipientName, status: o.status, captchaUrl: o.captchaUrl, bioguideId: o.bioguideId })),
    campaign,
    signedIn,
  });
}

export async function readReceipt(token: string | null): Promise<Receipt | null> {
  const result = await verifyValue<Receipt & { kind?: string }>(sessionSecret(), token);
  // Allow outstanding receipts from before the kind field. Only receipts have outcomes.
  if (!result || (result.kind !== "receipt" && result.kind !== undefined) || !Array.isArray(result.outcomes)) return null;
  return { outcomes: result.outcomes, campaign: result.campaign, signedIn: result.signedIn };
}

export const guestSentCookie = createCookie("dio_guest_sent", {
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/",
});

interface GuestSend {
  ref: string;
  ids: string[];
  exp: number; // Unix seconds, fixed when this batch was sent
}

export async function guestSends(request: Request, now = Date.now()): Promise<GuestSend[]> {
  const token = await guestSentCookie.parse(request.headers.get("Cookie"));
  if (typeof token !== "string") return [];
  const value = await verifyValue<{ kind: string; sends: GuestSend[] }>(sessionSecret(), token, now);
  if (value?.kind !== "guest-sent" || !Array.isArray(value.sends)) return [];
  return value.sends.filter((send) => send.exp > now / 1000);
}

async function serializeSends(sends: GuestSend[], now: number) {
  if (!sends.length) return guestSentCookie.serialize("", { maxAge: 0 });
  const maxAge = Math.max(...sends.map((send) => send.exp)) - Math.floor(now / 1000);
  const token = await signValue(sessionSecret(), { kind: "guest-sent", sends }, maxAge, now);
  return guestSentCookie.serialize(token, { maxAge });
}

export async function rememberGuestSend(request: Request, outcomes: SendOutcome[]) {
  const now = Date.now();
  const sends = await guestSends(request, now);
  sends.push({
    ref: randomToken(16),
    ids: outcomes.map((o) => o.submissionId),
    exp: Math.floor(now / 1000) + RECEIPT_TTL,
  });
  return serializeSends(sends.slice(-MAX_GUEST_SENDS), now);
}

/** Only a random reference travels through sign-in. The submission IDs stay in this browser. */
export async function saveLettersHref(request: Request, outcomes: Outcome[], signedIn: boolean) {
  const sends = await guestSends(request);
  const send = sends.find(({ ids }) => outcomes.every((o) => ids.includes(o.id)));
  if (!send) return null;
  const path = `/account?save=${send.ref}`;
  return signedIn ? path : "/sign-in?next=" + encodeURIComponent(path);
}

export async function claimGuestLetters(db: D1Database, request: Request, userId: string, ref: string) {
  const now = Date.now();
  const sends = await guestSends(request, now);
  const send = sends.find((s) => s.ref === ref);
  if (!send) return { saved: false, cookie: null };

  const { ids } = send;
  const placeholders = ids.map(() => "?").join(",");
  const cutoff = new Date(now - 7 * 3600_000).toISOString();
  const result = await db.prepare(
    `UPDATE message_submissions SET user_id = ?
     WHERE id IN (${placeholders}) AND user_id IS NULL AND submitted_at >= ?`,
  ).bind(userId, ...ids, cutoff).run();
  // A second tab can arrive with the same cookie after the first has saved the whole batch.
  const saved = result.meta.changes > 0 || await db.prepare(
    `SELECT count(*) AS owned FROM message_submissions WHERE user_id = ? AND id IN (${placeholders})`,
  ).bind(userId, ...ids).first<number>("owned") === ids.length;
  return { saved, cookie: await serializeSends(sends.filter((s) => s !== send), now) };
}
