// "Email me a copy of my message" (routes/write.tsx).
// Signed in: the copy goes to the account's email, which the sign-in link already proved.
// Guests: the email address is only typed, so anyone could type someone else's. Their email
// holds no text they wrote, only a link to view the copy (/copy), so the box can't be used to
// send strangers arbitrary words from hello@democracy.io.
import { noFormOffice, ownSenderOffice } from "@dio/core";
import { env, siteUrl } from "./config.server";
import { signValue, verifyValue } from "./crypto.server";
import { escapeHtml, sendEmail, simpleHtml } from "./email.server";
import { heldStatusSql } from "./held-letters.server";
import { relayOutage, notSentStatus, otherOffices, fullCopyEmail, linkCopyEmail, type CopyRequest } from "./message-copy";
import { getLegislatorData } from "./legislators.server";
import { sessionSecret } from "./flow.server";

/** How long a guest's copy link works. */
export const COPY_LINK_TTL = 30 * 24 * 3600;

export async function sendCopy(i: CopyRequest & { user: { email: string } | null; typedEmail: string; submissionIds: string[] }) {
  let to = i.typedEmail;
  let mail;
  if (i.user) {
    to = i.user.email;
    mail = fullCopyEmail(i);
  } else {
    const token = await signValue(sessionSecret(), { kind: "copy", ids: i.submissionIds }, COPY_LINK_TTL);
    mail = linkCopyEmail(i, `${siteUrl()}/copy?t=${encodeURIComponent(token)}`);
  }
  let html = simpleHtml(mail.paragraphs, mail.button).replace(/\r?\n/g, "<br>");
  if (mail.footnote) html = html.replace("</body>", `<p style="font-size:14px;color:#5A5F6B">${escapeHtml(mail.footnote)}</p></body>`);
  if (env.EMAIL_MODE === "log") return; // A copy contains private text or a key to it.
  await sendEmail({ to, subject: mail.subject, text: mail.text, html });
}

export interface MessageCopy {
  subject: string;
  body: string;
  note: string;
  /** Each office and where its delivery stands now. */
  offices: Array<{ name: string; status: string; outage?: boolean; phone?: string; contactUrl?: string }>;
  sentAt: string;
}

/** The message behind a copy link: null when the link is bad or expired, "missing" when we have no record of the message (yet). */
export async function readCopy(token: string | null): Promise<MessageCopy | "missing" | null> {
  const v = await verifyValue<{ kind?: unknown; ids?: unknown }>(sessionSecret(), token);
  // Other signed values (an address, a receipt) share the secret: only a copy link opens this page.
  if (v?.kind !== "copy") return null;
  const ids = Array.isArray(v.ids) ? v.ids.filter((x): x is string => typeof x === "string").slice(0, 10) : [];
  if (!ids.length) return null;
  const rows = (
    await env.DB.prepare(
      `SELECT id, bioguide_id, recipient_name, subject, message_body, submitted_at, delivery_error,
              ${heldStatusSql("m.")} AS delivery_status
       FROM message_submissions m WHERE m.id IN (${ids.map(() => "?").join(",")})`,
    )
      .bind(...ids)
      .all<{ id: string; bioguide_id: string; recipient_name: string | null; subject: string | null; message_body: string | null; submitted_at: string; delivery_error: string | null; delivery_status: string }>()
  ).results;
  // Parallel inserts may finish out of order. The token preserves the sender's recipient order.
  rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  const first = rows.find((r) => r.message_body);
  if (!first) return "missing";
  for (const r of rows) {
    if (r.delivery_status !== "captcha_needed") continue;
    if (noFormOffice(r.bioguide_id)) r.delivery_status = "error";
    else if (ownSenderOffice(r.bioguide_id)) r.delivery_status = "captcha_required";
  }
  const needsContact = rows.some((r) => r.delivery_status === "submitted_unconfirmed" || notSentStatus(r.delivery_status));
  const members = needsContact ? await getLegislatorData().catch(() => null) : null;
  // Keep the original list for ordinary Phantom form errors.
  const hasSenderResult = needsContact || rows.some((r) => r.delivery_status === "error" &&
    (r.delivery_error === "no_form_definition" || r.delivery_error?.startsWith("Sender ") || ownSenderOffice(r.bioguide_id)));
  return {
    subject: first.subject ?? "",
    body: first.message_body!,
    note: otherOffices(
      rows.filter((r) => r !== first && r.delivery_status !== "cancelled" && !relayOutage(r.delivery_error)
        && (!hasSenderResult || ["success", "queued", "queued_an", "held", "captcha_needed"].includes(r.delivery_status)))
        .map((r) => /^Dear ([^\n]+),\n/.exec(r.message_body ?? "")?.[1] ?? r.recipient_name ?? "")
        .filter(Boolean),
    ),
    offices: rows
      .filter((r) => r.recipient_name)
      .map((r) => {
        const l = members?.index.byBioguideId(r.bioguide_id);
        return { name: r.recipient_name!, phone: l?.phone, contactUrl: l?.contactUrl ?? l?.website, status: r.delivery_status, outage: relayOutage(r.delivery_error) };
      }),
    sentAt: first.submitted_at,
  };
}
