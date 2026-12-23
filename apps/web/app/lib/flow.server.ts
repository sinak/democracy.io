// Shared pieces of the address → write → send flow.
import { noFormOffice, type Legislator } from "@dio/core";
import type { VerifiedAddress } from "./address.server";
import { onCurrentMap, verifyAddress } from "./address.server";
import { env, required } from "./config.server";
import { signValue, verifyValue } from "./crypto.server";
import { getLegislatorData } from "./legislators.server";
import { relayConfig, d1FormCache, getFormsResilient, type LegislatorForm, type RelayConfig } from "./potc.server";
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

export async function lookupAddress(input: { street: string; secondary?: string; city?: string; zip: string }) {
  // The map has to be the one our members were elected on. If their data can't load, today's Congress is the best guess.
  // Loaded while Smarty answers, so a cold start doesn't wait for one and then the other.
  const congress = getLegislatorData().then(({ index }) => index.congress, () => undefined);
  return verifyAddress(input, {
    baseUrl: env.SMARTY_BASE_URL,
    authId: env.SMARTY_AUTH_ID,
    authToken: env.SMARTY_AUTH_TOKEN,
    census: env.CENSUS_GEOCODER_URL === "off" ? false : congress.then((c) => ({ baseUrl: env.CENSUS_GEOCODER_URL, congress: c })),
  });
}

/**
 * An address signed or stored earlier, with its district on the map our members are for
 * now. Use before legislatorsFor. If that takes a new lookup and it fails, the result has
 * `houseUnknown` set.
 */
export async function currentAddress(address: VerifiedAddress): Promise<VerifiedAddress> {
  if (env.CENSUS_GEOCODER_URL === "off") return address;
  const { index } = await getLegislatorData();
  return onCurrentMap(address, { baseUrl: env.CENSUS_GEOCODER_URL, congress: index.congress });
}

export async function legislatorsFor(address: VerifiedAddress): Promise<Legislator[]> {
  const { index } = await getLegislatorData();
  // A guess, or a number from another Congress's map, would pick a stranger: leave the House seat out.
  const unsure = address.houseUnknown || (address.congress !== undefined && address.congress !== index.congress);
  return index
    .forDistrict(address.state, address.district)
    .filter((l) => !(unsure && l.chamber === "house"))
    .sort((a, b) => (a.chamber === b.chamber ? a.lastName.localeCompare(b.lastName) : a.chamber === "house" ? -1 : 1));
}

/**
 * If a service is down we still let people write and queue letters.
 * A failed lookup falls back to each office's last known form (office_forms in D1),
 * so a send can still pick the topic an office requires. `failed` lists the offices
 * we have no form for at all; `relayDown` means there is at least one.
 * Offices on the no-contact-form list are never "supported", whatever Phantom says,
 * so every send path (write, confirm, assistants) refuses them.
 */
export async function formsFor(ids: string[], cfg: RelayConfig = relayConfig(env), fetchImpl?: typeof fetch): Promise<FormLookup> {
  const lookup = await getFormsResilient(cfg, ids, { cache: d1FormCache(env.DB), fetchImpl });
  return { ...lookup, forms: lookup.forms.map(withNoForm), relayDown: lookup.failed.length > 0 };
}

export interface FormLookup {
  forms: LegislatorForm[];
  relayDown: boolean;
  /** Offices we have no form for at all. */
  failed: string[];
  /** Offices whose form is a kept copy, because the live lookup failed. */
  cached: string[];
  /** False when the lookup failed in a way waiting won't fix (relay not configured, 4xx). */
  retryable: boolean;
  /** A mixed lookup can fail permanently for only some offices. */
  nonRetryable: string[];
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
