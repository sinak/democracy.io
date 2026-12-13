// Wires held letters (lib/held-letters.server.ts) to the Worker's bindings, for the queue consumer, cron and admin page.
import { noFormOffice } from "@dio/core";
import { env, siteUrl } from "./config.server";
import { signValue } from "./crypto.server";
import { sendEmail } from "./email.server";
import { formsFor, recipientName, sessionSecret } from "./flow.server";
import type { HeldDeps, Office, QueuedResend } from "./held-letters.server";
import { getLegislatorData } from "./legislators.server";
import { COPY_LINK_TTL } from "./message-copy.server";
import { topicOptions } from "./potc.server";
import { topicFromForm } from "./topics.server";

/** How to reach an office ourselves: its phone, its own form unless it has none, else its website. */
export async function officeContact(bioguideId: string): Promise<Office | null> {
  const { index } = await getLegislatorData();
  const l = index.byBioguideId(bioguideId);
  if (!l) return null;
  const listed = noFormOffice(bioguideId);
  const contactUrl = listed ? (listed.reason === "unavailable" ? (listed.form_url ?? null) : null) : (l.contactUrl ?? null);
  return { name: recipientName(l), phone: l.phone ?? null, contactUrl, website: l.website ?? null };
}

/**
 * The topic to resend with: kept if the office's form still offers it, otherwise picked again
 * from the message. Undefined (keep what it has) when the form can't be read now.
 */
async function currentTopic(bioguideId: string, current: string | undefined, text: string): Promise<string | undefined> {
  const { forms, failed, cached } = await formsFor([bioguideId]);
  const form = forms.find((f) => f.bioguideId === bioguideId);
  if (!form || failed.includes(bioguideId) || cached.includes(bioguideId) || !form.supported) return undefined;
  const options = topicOptions(form);
  if (!options.length) return undefined;
  if (current && options.some((o) => o.value === current)) return current;
  return topicFromForm(options, text);
}

/** Null when SESSION_SECRET is missing: held letters can't be opened without it. */
export function heldDeps(): HeldDeps | null {
  if (!env.SESSION_SECRET) return null;
  return {
    db: env.DB,
    relay: { url: env.RELAY_URL, secret: env.RELAY_SECRET },
    secret: env.SESSION_SECRET,
    queue: env.DELIVERY_QUEUE ? { send: async (body: QueuedResend, opts) => void (await env.DELIVERY_QUEUE!.send(body, opts)) } : undefined,
    send: (m) => sendEmail(m),
    office: officeContact,
    copyLink: async (id) => `${siteUrl()}/copy?t=${encodeURIComponent(await signValue(sessionSecret(), { kind: "copy", ids: [id] }, COPY_LINK_TTL))}`,
    topicFor: currentTopic,
  };
}
