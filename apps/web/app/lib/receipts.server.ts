import { createCookie } from "react-router";
import { normalizeEmail } from "./auth.server";
import { fingerprint, randomToken, signValue, verifyValue } from "./crypto.server";
import { sessionSecret } from "./flow.server";
import { heldStatusSql } from "./held-letters.server";
import { senderOutcome, type NOT_SENT } from "./message-copy";
import type { SendOutcome } from "./send.server";

const RECEIPT_TTL = 6 * 3600;
const CLAIM_GRACE = 3600;
const MAX_GUEST_SENDS = 10;
export const SAVE_PATH = /^\/account\?save=([0-9a-f]{32})$/;

export interface Outcome {
  id: string;
  name: string;
  status: SendOutcome["status"] | "cancelled" | "submitted_unconfirmed" | keyof typeof NOT_SENT;
  captchaUrl?: string;
  outage?: boolean;
  bioguideId: string;
  /** No record yet of how an earlier send of this letter ended. One can appear until this time (ms). */
  pendingUntil?: number;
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

/** The record of an earlier send can still arrive. */
export function mayStillSave({ pendingUntil }: Pick<SendOutcome, "pendingUntil">) {
  return pendingUntil !== undefined && pendingUntil > Date.now();
}

/** A signed-in person's letter that an earlier guest send started: the receipt offers to add it to their account. */
export function startedAsGuest(outcomes: SendOutcome[]) {
  return outcomes.some((o) => o.reused === "unowned" || mayStillSave(o));
}

export function newReceipt(outcomes: SendOutcome[], campaign: Receipt["campaign"], signedIn: boolean) {
  return signReceipt({
    outcomes: outcomes.map((o) => ({
      id: o.submissionId,
      name: o.recipientName,
      status: senderOutcome(o.error) ?? o.status,
      captchaUrl: o.captchaUrl,
      outage: o.outage,
      bioguideId: o.bioguideId,
      pendingUntil: o.pendingUntil,
    })),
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

export const guestSentCookie = createCookie("__Host-dio_guest_sent", {
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/",
});

interface GuestSend {
  ref: string;
  ids: string[];
  exp: number; // Offer deadline in Unix seconds, fixed when this batch was sent
  claimedBy?: string;
  /** The IDs an earlier send started, maybe in another browser: only an account with the letter's own email can save them. */
  repeats?: { ids: string[]; email: string };
}

const emailKey = (email: string) => fingerprint(sessionSecret(), "guest-email", normalizeEmail(email));

async function savableIds({ ids, repeats }: GuestSend, email: string) {
  if (!repeats || repeats.email === await emailKey(email)) return ids;
  return ids.filter((id) => !repeats.ids.includes(id));
}

export async function guestSends(request: Request, now = Date.now()): Promise<GuestSend[]> {
  const token = await guestSentCookie.parse(request.headers.get("Cookie"));
  if (typeof token !== "string") return [];
  const value = await verifyValue<{ kind: string; sends: GuestSend[] }>(sessionSecret(), token, now);
  if (value?.kind !== "guest-sent" || !Array.isArray(value.sends)) return [];
  return value.sends.filter((send) => send.exp + CLAIM_GRACE > now / 1000);
}

/** Welcome can finish a save already started, even after the sign-in offer expires. */
export async function pendingGuestSave(request: Request, next: string, step: "sign-in" | "welcome") {
  const ref = SAVE_PATH.exec(next)?.[1];
  if (!ref) return false;
  const now = Date.now();
  return (await guestSends(request, now)).some((send) =>
    send.ref === ref && send.ids.length > 0 && (step === "welcome" || send.exp > now / 1000));
}

async function serializeSends(sends: GuestSend[], now: number) {
  const maxAge = Math.max(...sends.map((send) => send.exp)) + CLAIM_GRACE - Math.floor(now / 1000);
  const token = await signValue(sessionSecret(), { kind: "guest-sent", sends }, maxAge, now);
  return guestSentCookie.serialize(token, { maxAge });
}

export async function guestSendHeaders(request: Request, outcomes: SendOutcome[], email: string) {
  if (!outcomes.some(({ status, error }) => status !== "error" || senderOutcome(error) === "submitted_unconfirmed")) return undefined;
  return { "Set-Cookie": await rememberGuestSend(request, outcomes, email) };
}

export async function rememberGuestSend(request: Request, outcomes: SendOutcome[], email: string) {
  const now = Date.now();
  const sends = await guestSends(request, now);
  const kept = outcomes.filter((o) => (!o.unsaved || mayStillSave(o)) && o.reused !== "owned");
  const repeats = kept.filter((o) => o.reused || o.pendingUntil).map((o) => o.submissionId);
  sends.push({
    ref: randomToken(16),
    ids: kept.map((o) => o.submissionId),
    exp: Math.floor(now / 1000) + RECEIPT_TTL,
    ...(repeats.length ? { repeats: { ids: repeats, email: await emailKey(email) } } : {}),
  });
  return serializeSends(sends.slice(-MAX_GUEST_SENDS), now);
}

/** With an account's email, only a send that account can save. */
export async function saveLettersRef(request: Request, outcomes: Outcome[], email?: string) {
  if (!outcomes.length) return null;
  const now = Date.now();
  const sends = await guestSends(request, now);
  // Sends can share a letter: match exactly these, newest first, so saving one doesn't add another's offices.
  const send = sends.reverse().find(({ ids, exp }) =>
    exp > now / 1000 && ids.length === outcomes.length && outcomes.every((o) => ids.includes(o.id)));
  if (!send || (email !== undefined && (await savableIds(send, email)).length !== send.ids.length)) return null;
  return send.ref;
}

/** Whether saving these to an account takes the email address on the letter. */
export async function saveNeedsEmail(request: Request, ref: string) {
  return (await guestSends(request)).some((send) => send.ref === ref && send.repeats);
}

/** Only a random reference travels through sign-in. The submission IDs stay in this browser. */
export function saveLettersHref(ref: string) {
  return "/sign-in?next=" + encodeURIComponent(`/account?save=${ref}`);
}

export async function claimGuestLetters(db: D1Database, request: Request, user: { id: string; email: string }, ref: string) {
  const now = Date.now();
  const userId = user.id;
  const sends = await guestSends(request, now);
  const send = sends.find((s) => s.ref === ref);
  if (send?.claimedBy === userId) return { saved: null, cookie: null };
  const ids = send ? await savableIds(send, user.email) : [];
  if (!send || !ids.length) return { saved: false, cookie: null };

  const placeholders = ids.map(() => "?").join(",");
  const cutoff = new Date(now - 7 * 3600_000).toISOString();
  const result = await db.prepare(
    `UPDATE message_submissions SET user_id = ?
     WHERE id IN (${placeholders}) AND user_id IS NULL AND submitted_at >= ?
       AND ${heldStatusSql("message_submissions.")} != 'cancelled'`,
  ).bind(userId, ...ids, cutoff).run();
  // A second tab can arrive with the same cookie after the first has saved the batch. Letters the
  // sender cancelled are never claimed, so they don't count against "already saved".
  let saved = result.meta.changes > 0;
  if (!saved) {
    const counts = await db.prepare(
      `SELECT coalesce(sum(user_id = ?), 0) AS owned,
              coalesce(sum(user_id IS NULL AND ${heldStatusSql("message_submissions.")} = 'cancelled'), 0) AS cancelled
       FROM message_submissions WHERE id IN (${placeholders})`,
    ).bind(userId, ...ids).first<{ owned: number; cancelled: number }>();
    saved = Boolean(counts && counts.owned > 0 && counts.owned + counts.cancelled === ids.length);
  }
  if (!saved) return { saved: false, cookie: null };
  // A later visit with the updated cookie needs no notice and no submission IDs.
  const updated = sends.map((s) => s === send ? { ref, claimedBy: userId, ids: [], exp: send.exp } : s);
  return { saved: true, cookie: await serializeSends(updated, now) };
}
