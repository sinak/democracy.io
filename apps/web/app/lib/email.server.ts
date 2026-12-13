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
  await env.EMAIL.send({ from: senderAddress(env.EMAIL_FROM ?? "Democracy.io <hello@democracy.io>"), ...msg });
}

export { escapeHtml, simpleHtml } from "./email-html";
