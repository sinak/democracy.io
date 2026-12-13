// Wires held letters (lib/held-letters.server.ts) to the Worker's bindings, for the queue consumer, cron and admin page.
import { noFormOffice } from "@dio/core";
import { env } from "./config.server";
import { pickTopicFromForm } from "./deliver.server";
import { sendEmail } from "./email.server";
import type { HeldDeps, Office, QueuedResend } from "./held-letters.server";
import { getLegislatorData } from "./legislators.server";
import { recipientName } from "./flow.server";

/** How to reach an office ourselves: its phone, and its own form unless it has none. */
export async function officeContact(bioguideId: string): Promise<Office | null> {
  const { index } = await getLegislatorData();
  const l = index.byBioguideId(bioguideId);
  if (!l) return null;
  const listed = noFormOffice(bioguideId);
  const contactUrl = listed ? (listed.reason === "unavailable" ? (listed.form_url ?? null) : null) : (l.contactUrl ?? l.website ?? null);
  return { name: recipientName(l), phone: l.phone ?? null, contactUrl };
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
    topicFor: pickTopicFromForm,
  };
}
