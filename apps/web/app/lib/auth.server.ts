// Email sign-in links and sessions, stored in D1. Tokens are random 256-bit
// values; only their SHA-256 hashes are stored, so a database leak can't be
// replayed. Sessions last 30 days and are revoked on sign-out or deletion.
import { createCookie, redirect } from "react-router";
import { randomToken, sha256Hex } from "./crypto.server";

export { SIGN_IN_TTL_MINUTES } from "./constants";
import { SIGN_IN_TTL_MINUTES } from "./constants";
export const SESSION_DAYS = 30;

export interface User {
  id: string;
  email: string;
}

export const sessionCookie = createCookie("dio_session", {
  httpOnly: true,
  sameSite: "lax",
  secure: true,
  path: "/",
  maxAge: SESSION_DAYS * 86400,
});

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Only same-site paths, so a sign-in link can't bounce people elsewhere. */
export function safeRedirect(to: string | null | undefined, fallback = "/account"): string {
  if (!to || !to.startsWith("/") || to.startsWith("//") || to.startsWith("/\\")) return fallback;
  return to;
}

export async function createSignInToken(db: D1Database, email: string, redirectTo: string | null, now = Date.now()): Promise<string> {
  const token = randomToken();
  await db
    .prepare("INSERT INTO sign_in_tokens (token_hash, email, redirect_to, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256Hex(token), normalizeEmail(email), safeRedirect(redirectTo), new Date(now + SIGN_IN_TTL_MINUTES * 60_000).toISOString())
    .run();
  return token;
}

/** Uses a sign-in token once. Creates the user on first sign-in. */
export async function consumeSignInToken(
  db: D1Database,
  token: string,
  now = Date.now(),
): Promise<{ user: User; isNew: boolean; redirectTo: string; sessionToken: string } | null> {
  const hash = await sha256Hex(token);
  const row = await db
    .prepare(
      `UPDATE sign_in_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?
       RETURNING email, redirect_to`,
    )
    .bind(new Date(now).toISOString(), hash, new Date(now).toISOString())
    .first<{ email: string; redirect_to: string | null }>();
  if (!row) return null;
  let user = await db.prepare("SELECT id, email FROM users WHERE email = ?").bind(row.email).first<User>();
  const isNew = !user;
  if (!user) {
    user = { id: crypto.randomUUID(), email: row.email };
    await db.batch([
      db.prepare("INSERT INTO users (id, email) VALUES (?, ?)").bind(user.id, user.email),
      db.prepare("INSERT INTO profiles (user_id) VALUES (?)").bind(user.id),
    ]);
  }
  await db.prepare("UPDATE users SET last_sign_in_at = ? WHERE id = ?").bind(new Date(now).toISOString(), user.id).run();
  const sessionToken = randomToken();
  await db
    .prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sha256Hex(sessionToken), user.id, new Date(now + SESSION_DAYS * 86400_000).toISOString())
    .run();
  return { user, isNew, redirectTo: safeRedirect(row.redirect_to), sessionToken };
}

export async function userFromSessionToken(db: D1Database, token: string | null | undefined, now = Date.now()): Promise<User | null> {
  if (!token) return null;
  return db
    .prepare(
      `SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .bind(await sha256Hex(token), new Date(now).toISOString())
    .first<User>();
}

export async function getUser(db: D1Database, request: Request): Promise<User | null> {
  const token = (await sessionCookie.parse(request.headers.get("Cookie"))) as string | null;
  return userFromSessionToken(db, token);
}

export async function requireUser(db: D1Database, request: Request): Promise<User> {
  const user = await getUser(db, request);
  if (!user) {
    const url = new URL(request.url);
    throw redirect(`/sign-in?next=${encodeURIComponent(url.pathname + url.search)}`);
  }
  return user;
}

export async function signOut(db: D1Database, request: Request): Promise<string> {
  const token = (await sessionCookie.parse(request.headers.get("Cookie"))) as string | null;
  if (token) await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  return sessionCookie.serialize("", { maxAge: 0 });
}

/** Deletes the account and everything tied to it. Sent messages stay as anonymous records. */
export async function deleteAccount(db: D1Database, userId: string): Promise<void> {
  const user = await db.prepare("SELECT email FROM users WHERE id = ?").bind(userId).first<{ email: string }>();
  const now = new Date().toISOString();
  await db.batch([
    db.prepare("UPDATE message_submissions SET user_id = NULL, is_public = 0, public_signature = NULL WHERE user_id = ?").bind(userId),
    // Campaigns that were public stay readable as archived; drafts that never went public stay private for good.
    db.prepare("UPDATE campaigns SET status = 'disabled', archived_at = ? WHERE organizer_user_id = ? AND first_published_at IS NULL").bind(now, userId),
    db.prepare("UPDATE campaigns SET status = 'archived', archived_at = ? WHERE organizer_user_id = ? AND status = 'published'").bind(now, userId),
    db.prepare("DELETE FROM campaign_followers WHERE lower(email) = lower(?)").bind(user?.email ?? ""),
    db.prepare("DELETE FROM sign_in_tokens WHERE lower(email) = lower(?)").bind(user?.email ?? ""),
    db.prepare("UPDATE campaigns SET organizer_email = '' WHERE organizer_user_id = ?").bind(userId),
    db.prepare("DELETE FROM feedback WHERE user_id = ? OR lower(reply_email) = lower(?)").bind(userId, user?.email ?? ""),
    db.prepare("DELETE FROM users WHERE id = ?").bind(userId),
  ]);
}
