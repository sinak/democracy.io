// Shared pieces of the address → write → send flow.
import { noFormOffice, type Legislator } from "@dio/core";
import type { VerifiedAddress } from "./address.server";
import { verifyAddress } from "./address.server";
import { env, required } from "./config.server";
import { signValue, verifyValue } from "./crypto.server";
import { getLegislatorData } from "./legislators.server";
import { getFormsResilient, type FormCache, type LegislatorForm } from "./potc.server";
import { honorific } from "./legislator-page";

export const ADDRESS_TTL = 6 * 3600;

export function sessionSecret(): string {
  return required("SESSION_SECRET");
}

export async function signAddress(a: VerifiedAddress) {
  return signValue(sessionSecret(), a, ADDRESS_TTL);
}

export async function readAddress(token: string | null): Promise<VerifiedAddress | null> {
  const v = await verifyValue<VerifiedAddress & { mcp?: unknown }>(sessionSecret(), token);
  // Tokens handed to assistants are wrapped ({ mcp: address }) and never work here.
  return v && typeof v.state === "string" && !("mcp" in v) ? v : null;
}

/** Address tokens for assistants: only prepare_message accepts them, never the web send flow. */
export async function signMcpAddress(a: VerifiedAddress) {
  return signValue(sessionSecret(), { mcp: a }, ADDRESS_TTL);
}

export async function readMcpAddress(token: string | null): Promise<VerifiedAddress | null> {
  const v = await verifyValue<{ mcp?: VerifiedAddress }>(sessionSecret(), token);
  return v?.mcp && typeof v.mcp.state === "string" ? v.mcp : null;
}

export function lookupAddress(input: { street: string; secondary?: string; city?: string; zip: string }) {
  return verifyAddress(input, { baseUrl: env.SMARTY_BASE_URL, authId: env.SMARTY_AUTH_ID, authToken: env.SMARTY_AUTH_TOKEN });
}

export async function legislatorsFor(address: VerifiedAddress): Promise<Legislator[]> {
  const { index } = await getLegislatorData();
  return index
    .forDistrict(address.state, address.district)
    .sort((a, b) => (a.chamber === b.chamber ? a.lastName.localeCompare(b.lastName) : a.chamber === "house" ? -1 : 1));
}

/**
 * Office forms from Phantom; if the relay is down we still let people write (and queue).
 * A failed lookup falls back to each office's last good form (kept in the Cache API),
 * so a send can still pick the topic an office requires. `relayDown` means at least
 * one office has no form at all.
 * Offices on the no-contact-form list are never "supported", whatever Phantom says,
 * so every send path (write, confirm, assistants) refuses them.
 */
export async function formsFor(ids: string[]): Promise<{ forms: LegislatorForm[]; relayDown: boolean; failed: string[] }> {
  const { forms, failed } = await getFormsResilient({ url: env.RELAY_URL, secret: env.RELAY_SECRET }, ids, { cache: formCache() });
  return { forms: forms.map(withNoForm), relayDown: failed.length > 0, failed };
}

const FORM_CACHE_SECONDS = 7 * 86400;

/** Last good office forms, in this data center's cache. Null outside the Workers runtime. */
function formCache(): FormCache | null {
  const c = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  if (!c) return null;
  const key = (id: string) => new Request(`https://democracy.io/__office-forms/${encodeURIComponent(id)}`);
  return {
    async get(id) {
      const res = await c.match(key(id));
      return res ? ((await res.json()) as LegislatorForm) : null;
    },
    async put(id, form) {
      await c.put(key(id), new Response(JSON.stringify(form), { headers: { "content-type": "application/json", "cache-control": `max-age=${FORM_CACHE_SECONDS}` } }));
    },
  };
}

function withNoForm(form: LegislatorForm): LegislatorForm {
  const listed = noFormOffice(form.bioguideId);
  // Drop Phantom's old form too, so a disabled office can't ask the sender for a phone, title or topic.
  return listed ? { ...form, supported: false, noForm: listed.reason, elements: [] } : form;
}

export function greetingFor(l: Legislator): string {
  return `Dear ${honorific(l)} ${l.lastName},`;
}

export function recipientName(l: Legislator): string {
  return `${l.chamber === "senate" ? "Sen." : "Rep."} ${l.firstName} ${l.lastName}`;
}

export function districtLabel(l: Legislator): string {
  return l.chamber === "senate" ? l.state : `${l.state}-${l.district === 0 ? "AL" : l.district}`;
}

export function clientIp(request: Request): string | null {
  return request.headers.get("CF-Connecting-IP");
}
