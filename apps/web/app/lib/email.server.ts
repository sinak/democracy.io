// Outgoing email through Cloudflare Email Sending. Locally (EMAIL_MODE=log) the
// message is printed instead, so sign-in links can be clicked from the console.
import { env } from "./config.server";
import { senderAddress } from "./email-address";

export interface Email {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export class EmailUnavailableError extends Error {}

/** Test hook: when set, emails are pushed here instead of being sent. */
export const outbox: { messages: Email[] | null } = { messages: null };

export async function sendEmail(msg: Email): Promise<void> {
  if (outbox.messages) {
    outbox.messages.push(msg);
    return;
  }
  if (env.EMAIL_MODE === "log") {
    // Local development only (set in .dev.vars), so sign-in links can be clicked from the console.
    console.log(`[email] to=${msg.to} subject=${msg.subject}\n${msg.text}`);
    return;
  }
  // Never fall back to logging: the text holds personal details and live sign-in links.
  if (!env.EMAIL) throw new EmailUnavailableError("Email sending is not configured.");
  await env.EMAIL.send({ from: senderAddress(env.EMAIL_FROM ?? "democracy.io <hello@democracy.io>"), ...msg });
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** A plain, accessible HTML version of a short transactional email. */
export function simpleHtml(paragraphs: string[], button?: { label: string; url: string }): string {
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.5">${escapeHtml(p)}</p>`).join("");
  const btn = button
    ? `<p style="margin:24px 0"><a href="${escapeHtml(button.url)}" style="background:#D23C17;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600">${escapeHtml(button.label)}</a></p>`
    : "";
  return `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#15171C;max-width:560px;margin:0 auto;padding:24px">${body}${btn}<p style="font-size:13px;color:#5A5F6B">democracy.io · free and nonpartisan</p></body></html>`;
}
