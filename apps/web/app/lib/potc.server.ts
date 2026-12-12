// Calls to Action Network's Phantom of the Capitol (POTC), always through the
// fixed-IP relay with an HMAC signature. The Worker never talks to POTC directly.
import { parseFormElements, signRelayRequest, type FormElement, type NoFormReason, type POTCMessage } from "@dio/core";

export interface RelayConfig {
  url?: string;
  secret?: string;
}

export class RelayUnavailableError extends Error {
  constructor(message: string, readonly retryable = true) {
    super(message);
  }
}

async function relayPost(cfg: RelayConfig, path: string, body: unknown, fetchImpl: typeof fetch, timeoutMs = 95_000) {
  if (!cfg.url || !cfg.secret) throw new RelayUnavailableError("Delivery relay is not configured.", false);
  const text = JSON.stringify(body);
  const headers = await signRelayRequest(cfg.secret, "POST", path, text);
  let res: Response;
  try {
    res = await fetchImpl(new URL(path, cfg.url), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: text,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new RelayUnavailableError(`Relay unreachable: ${(err as Error).name}`);
  }
  if (res.status >= 500) throw new RelayUnavailableError(`Relay returned ${res.status}`);
  return res;
}

export interface LegislatorForm {
  bioguideId: string;
  /** false when POTC has no form for this office yet ("coming soon"). */
  supported: boolean;
  defunct: boolean;
  /** Set when the office is on our no-contact-form list (packages/core/src/no-form-offices.json). */
  noForm?: NoFormReason;
  contactUrl?: string;
  elements: FormElement[];
}

export async function getForms(cfg: RelayConfig, bioguideIds: string[], fetchImpl: typeof fetch = fetch): Promise<LegislatorForm[]> {
  const res = await relayPost(cfg, "/retrieve-form-elements", { bio_ids: bioguideIds }, fetchImpl, 20_000);
  if (!res.ok) throw new RelayUnavailableError(`Form lookup returned ${res.status}`);
  const data = (await res.json()) as Record<string, { defunct?: boolean; contact_url?: string; required_actions?: unknown[] }>;
  return bioguideIds.map((id) => {
    const entry = data[id];
    return {
      bioguideId: id,
      supported: Boolean(entry) && !entry?.defunct,
      defunct: entry?.defunct ?? false,
      contactUrl: entry?.contact_url,
      elements: entry ? parseFormElements(entry) : [],
    };
  });
}

/** Keeps the last form Phantom gave for each office, for when a later lookup fails. */
export interface FormCache {
  get(bioguideId: string): Promise<LegislatorForm | null>;
  put(bioguideId: string, form: LegislatorForm): Promise<void>;
}

/**
 * getForms, tried twice. If both tries fail, each office's last good form is used
 * when we have one: without it a send can't pick the topic an office requires.
 * `failed` lists the offices we have no form for at all.
 */
export async function getFormsResilient(
  cfg: RelayConfig,
  bioguideIds: string[],
  { cache, fetchImpl = fetch, log = console.warn }: { cache?: FormCache | null; fetchImpl?: typeof fetch; log?: (...a: unknown[]) => void } = {},
): Promise<{ forms: LegislatorForm[]; failed: string[] }> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const forms = await getForms(cfg, bioguideIds, fetchImpl);
      if (cache) await Promise.all(forms.filter((f) => f.elements.length).map((f) => cache.put(f.bioguideId, f).catch(() => undefined)));
      return { forms, failed: [] };
    } catch (err) {
      lastError = err;
      // A relay that isn't configured won't start working on a second try.
      if (err instanceof RelayUnavailableError && !err.retryable) break;
    }
  }
  log("Form lookup failed", { ids: bioguideIds, error: (lastError as Error)?.message });
  const failed: string[] = [];
  const forms = await Promise.all(
    bioguideIds.map(async (id) => {
      const cached = cache ? await cache.get(id).catch(() => null) : null;
      if (cached) return cached;
      failed.push(id);
      return { bioguideId: id, supported: true, defunct: false, elements: [] } satisfies LegislatorForm;
    }),
  );
  return { forms, failed };
}

export interface DeliveryResult {
  status: "success" | "captcha_needed" | "error";
  captchaUrl?: string;
  uid?: string;
  error?: string;
}

function toResult(raw: { status?: string; url?: string; uid?: string; message?: string; error?: string }): DeliveryResult {
  const status = (raw.status ?? "").toLowerCase();
  if (status === "success") return { status: "success" };
  if (status === "captcha_needed" || (raw.url && raw.uid)) return { status: "captcha_needed", captchaUrl: raw.url, uid: raw.uid };
  return { status: "error", error: (raw.message ?? raw.error ?? status) || "unknown" };
}

export async function fillOutForm(cfg: RelayConfig, msg: POTCMessage, fetchImpl: typeof fetch = fetch): Promise<DeliveryResult> {
  const res = await relayPost(cfg, "/fill-out-form", msg, fetchImpl);
  const raw = (await res.json().catch(() => ({}))) as Parameters<typeof toResult>[0];
  if (!res.ok) return { status: "error", error: raw.message ?? `HTTP ${res.status}` };
  return toResult(raw);
}

export async function fillOutCaptcha(
  cfg: RelayConfig,
  solution: { uid: string; answer: string },
  fetchImpl: typeof fetch = fetch,
): Promise<DeliveryResult> {
  const res = await relayPost(cfg, "/fill-out-captcha", solution, fetchImpl, 60_000);
  const raw = (await res.json().catch(() => ({}))) as Parameters<typeof toResult>[0];
  if (!res.ok) return { status: "error", error: raw.message ?? `HTTP ${res.status}` };
  return toResult(raw);
}

/** Topic options for an office's $TOPIC field, as [label, value] pairs. */
export function topicOptions(form: LegislatorForm): Array<{ label: string; value: string }> {
  const el = form.elements.find((e) => e.value === "$TOPIC");
  if (!el?.optionsHash) return [];
  if (Array.isArray(el.optionsHash)) return el.optionsHash.map((o) => ({ label: o, value: o }));
  return Object.entries(el.optionsHash).map(([label, value]) => ({ label, value }));
}

function officePrefixes(form: LegislatorForm): string[] | null {
  const el = form.elements.find((e) => e.value === "$NAME_PREFIX");
  if (!el?.optionsHash) return null;
  return Array.isArray(el.optionsHash) ? el.optionsHash : Object.keys(el.optionsHash);
}

/** Titles every selected office accepts (so one choice works for all of them). */
export function prefixOptions(forms: LegislatorForm[]): string[] {
  const lists = forms.map(officePrefixes).filter((l): l is string[] => Boolean(l));
  if (!lists.length) return ["Mr.", "Ms.", "Mrs.", "Mx.", "Dr."];
  const common = lists[0].filter((p) => lists.every((l) => l.includes(p)));
  return common.length ? common : [...new Set(lists.flat())];
}

/** Whether any of these offices requires a phone number. */
export function phoneRequired(forms: LegislatorForm[]): boolean {
  return forms.some((f) => f.elements.some((e) => e.value === "$PHONE" || e.value === "$PHONE_PARENTHESES"));
}

/**
 * Checks a message against each office's own form before anything is sent:
 * length (including the greeting we add), accepted titles and a required phone.
 */
export function officeErrors(
  forms: LegislatorForm[],
  offices: Array<{ bioguideId: string; name: string; greeting: string }>,
  message: string,
  sender: { namePrefix?: string; phone?: string },
  { checkPrefix = true }: { checkPrefix?: boolean } = {},
): string[] {
  const errors: string[] = [];
  for (const o of offices) {
    const form = forms.find((f) => f.bioguideId === o.bioguideId);
    if (!form) continue;
    if (form.noForm) {
      errors.push(
        form.noForm === "unavailable"
          ? `Democracy.io can't fill in ${o.name}'s contact form yet. Use the office's own form, or call the office.`
          : `${o.name}'s office doesn't have a web contact form right now, so Democracy.io can't deliver to it. You can call the office instead.`,
      );
      continue;
    }
    if (!form.supported) {
      errors.push(`${o.name}'s office can't receive messages through Democracy.io yet. Use their own contact form instead.`);
      continue;
    }
    const max = messageMaxLength([form]);
    const room = max === null ? null : max - o.greeting.length - 2;
    if (room !== null && message.length > room) errors.push(`${o.name}'s office accepts at most ${room.toLocaleString()} characters; this message has ${message.length.toLocaleString()}.`);
    const prefixes = officePrefixes(form);
    if (checkPrefix && prefixes && (!sender.namePrefix || !prefixes.includes(sender.namePrefix))) {
      errors.push(`${o.name}'s office needs one of these titles: ${prefixes.join(", ")}.`);
    }
    if (!sender.phone && form.elements.some((e) => e.value === "$PHONE" || e.value === "$PHONE_PARENTHESES")) {
      errors.push(`${o.name}'s office requires a phone number.`);
    }
  }
  return errors;
}

/** County options from the first office that asks for one, with the best match for the address. */
export function countyChoice(forms: LegislatorForm[], addressCounty: string | undefined): string | undefined {
  for (const f of forms) {
    const el = f.elements.find((e) => e.value === "$ADDRESS_COUNTY");
    if (!el?.optionsHash) continue;
    const options = Array.isArray(el.optionsHash) ? el.optionsHash : Object.keys(el.optionsHash);
    if (!addressCounty) return options[0];
    return options.find((o) => o === addressCounty || o.startsWith(addressCounty)) ?? options[0];
  }
  return addressCounty;
}

/** The longest message every selected office accepts, if any office sets a limit. */
export function messageMaxLength(forms: LegislatorForm[]): number | null {
  let max: number | null = null;
  for (const f of forms) {
    const el = f.elements.find((e) => e.value === "$MESSAGE");
    if (el?.maxLength) max = max === null ? el.maxLength : Math.min(max, el.maxLength);
  }
  return max;
}
