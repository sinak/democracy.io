// Wires held letters (lib/held-letters.server.ts) to the Worker's bindings, for the queue consumer, cron and admin page.
import { noFormOffice } from "@dio/core";
import { batchAlerts } from "./alerts.server";
import { env, siteUrl } from "./config.server";
import { sendEmail } from "./email.server";
import { formsFor, recipientName } from "./flow.server";
import type { HeldDeps, Office, QueuedResend } from "./held-letters.server";
import { getLegislatorData } from "./legislators.server";
import { relayConfig, topicOptions, type RelayConfig } from "./potc.server";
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
async function currentTopic(bioguideId: string, current: string | undefined, text: string, relay?: RelayConfig, fetchImpl?: typeof fetch): Promise<string | undefined> {
  const { forms, failed, cached } = await formsFor([bioguideId], relay, fetchImpl);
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
    relay: relayConfig(env),
    secret: env.SESSION_SECRET,
    queue: env.DELIVERY_QUEUE ? { send: async (body: QueuedResend, opts) => void (await env.DELIVERY_QUEUE!.send(body, opts)) } : undefined,
    site: siteUrl(),
    senateOffices: async () => (await getLegislatorData()).index.all.filter(l => l.chamber === "senate").map(l => l.bioguideId),
    batchAlerts: (unavailable, now) => batchAlerts(env, unavailable, now),
    send: env.EMAIL_MODE === "log" ? undefined : (m) => sendEmail(m),
    office: officeContact,
    topicFor: currentTopic,
  };
}
