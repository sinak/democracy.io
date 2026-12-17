import { createCookie } from "react-router";
import { signValue, verifyValue } from "./crypto.server";
import { sessionSecret } from "./flow.server";
import type { SendOutcome } from "./send.server";

const RECEIPT_TTL = 6 * 3600;
const MAX_GUEST_IDS = 30;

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
  maxAge: RECEIPT_TTL,
});

async function signedIds(token: unknown, kind: "guest-sent" | "save-letters"): Promise<string[]> {
  if (typeof token !== "string") return [];
  const value = await verifyValue<{ kind: string; ids: string[] }>(sessionSecret(), token);
  if (value?.kind !== kind || !Array.isArray(value.ids) || value.ids.length > MAX_GUEST_IDS || !value.ids.every((id) => typeof id === "string")) return [];
  return value.ids;
}

async function guestIds(request: Request) {
  return signedIds(await guestSentCookie.parse(request.headers.get("Cookie")), "guest-sent");
}

export async function rememberGuestSend(request: Request, outcomes: SendOutcome[]) {
  const previous = await guestIds(request);
  const ids = previous.concat(outcomes.map((o) => o.submissionId)).slice(-MAX_GUEST_IDS);
  const token = await signValue(sessionSecret(), { kind: "guest-sent", ids }, RECEIPT_TTL);
  return guestSentCookie.serialize(token);
}

/** A receipt URL alone must never grant the right to save someone's letters. */
export async function saveLettersHref(request: Request, outcomes: Outcome[]) {
  const browser = await guestIds(request);
  const ids = outcomes.map((o) => o.id).filter((id) => browser.includes(id));
  if (!ids.length) return null;
  const token = await signValue(sessionSecret(), { kind: "save-letters", ids }, RECEIPT_TTL);
  return "/sign-in?next=" + encodeURIComponent(`/account?save=${token}`);
}

export async function claimGuestLetters(db: D1Database, userId: string, token: string) {
  const ids = await signedIds(token, "save-letters");
  if (!ids.length) return false;
  // Allow an extra hour to finish email sign-in after opening a six-hour receipt.
  const cutoff = new Date(Date.now() - 7 * 3600_000).toISOString();
  const result = await db.prepare(
    `UPDATE message_submissions SET user_id = ?
     WHERE id IN (${ids.map(() => "?").join(",")}) AND user_id IS NULL AND submitted_at >= ?`,
  ).bind(userId, ...ids, cutoff).run();
  return result.meta.changes > 0;
}
