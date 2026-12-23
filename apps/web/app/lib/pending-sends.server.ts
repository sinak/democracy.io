// Messages an assistant prepared over MCP. Nothing is sent until the person
// clicks the emailed link and presses Send, so an assistant can't mass-send.
// The payload holds personal details: it is deleted once used or expired.
import type { VerifiedAddress } from "./address.server";
import { randomToken, sha256Hex } from "./crypto.server";

export const PENDING_TTL_HOURS = 24;

export interface PendingPayload {
  address: VerifiedAddress;
  bioguideIds: string[];
  subject: string;
  message: string;
  campaignSlug: string | null;
  /** The letter version the person will review; sending is refused if the organizer changes it. */
  campaignVersionId?: string | null;
  templateHash?: string;
  sender: { namePrefix?: string; firstName: string; lastName: string; email: string; phone?: string };
  /** The assistant's self-reported name, shown on the confirmation page. */
  client: string | null;
}

export async function emailKey(email: string) {
  return sha256Hex(`email:${email.trim().toLowerCase()}`);
}

export async function createPendingSend(db: D1Database, payload: PendingPayload, now = Date.now()) {
  const token = randomToken(32);
  const id = crypto.randomUUID();
  const expiresAt = new Date(now + PENDING_TTL_HOURS * 3600_000).toISOString();
  await db
    .prepare("INSERT INTO pending_sends (id, token_hash, email_hash, payload, source, expires_at) VALUES (?, ?, ?, ?, 'mcp', ?)")
    .bind(id, await sha256Hex(token), await emailKey(payload.sender.email), JSON.stringify(payload), expiresAt)
    .run();
  return { id, token, expiresAt };
}

export type PendingState = { status: "ready"; id: string; payload: PendingPayload; expiresAt: string } | { status: "used" | "expired" | "missing" };

/** Looks at a pending send without using it up. */
export async function readPendingSend(db: D1Database, token: string | null, now = Date.now()): Promise<PendingState> {
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return { status: "missing" };
  const row = await db
    .prepare("SELECT id, payload, expires_at, confirmed_at FROM pending_sends WHERE token_hash = ?")
    .bind(await sha256Hex(token))
    .first<{ id: string; payload: string; expires_at: string; confirmed_at: string | null }>();
  if (!row) return { status: "missing" };
  if (row.confirmed_at) return { status: "used" };
  if (row.expires_at < new Date(now).toISOString()) return { status: "expired" };
  return { status: "ready", id: row.id, payload: JSON.parse(row.payload) as PendingPayload, expiresAt: row.expires_at };
}

/**
 * Atomically marks the send as in use and returns it, or null if it was already
 * used, cancelled or expired. Call finishPendingSend once delivery is recorded,
 * or releasePendingSend if delivery failed before anything was sent.
 */
export async function claimPendingSend(db: D1Database, token: string, now = Date.now()): Promise<{ id: string; payload: PendingPayload } | null> {
  const state = await readPendingSend(db, token, now);
  if (state.status !== "ready") return null;
  // Only one request can flip confirmed_at; a double click or replay gets nothing.
  const r = await db
    .prepare("UPDATE pending_sends SET confirmed_at = ? WHERE id = ? AND confirmed_at IS NULL")
    .bind(new Date(now).toISOString(), state.id)
    .run();
  return r.meta.changes === 1 ? { id: state.id, payload: state.payload } : null;
}

/** Delivery is recorded in message_submissions: drop the personal details. */
export async function finishPendingSend(db: D1Database, id: string) {
  await db.prepare("UPDATE pending_sends SET payload = '{}' WHERE id = ?").bind(id).run();
}

/** Nothing was sent: make the link usable again. */
export async function releasePendingSend(db: D1Database, id: string) {
  await db.prepare("UPDATE pending_sends SET confirmed_at = NULL WHERE id = ?").bind(id).run();
}

/**
 * Cancelling keeps the row (without its payload) so the link then says "already used"; the hourly cleanup deletes it.
 * False if there was nothing left to cancel: another tab may have sent it.
 */
export async function cancelPendingSend(db: D1Database, token: string, now = Date.now()) {
  const r = await db
    .prepare("UPDATE pending_sends SET confirmed_at = ?, payload = '{}' WHERE token_hash = ? AND confirmed_at IS NULL")
    .bind(new Date(now).toISOString(), await sha256Hex(token))
    .run();
  return r.meta.changes === 1;
}
