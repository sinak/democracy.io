// Calls to Action Network's Phantom of the Capitol (POTC), always through the
// fixed-IP relay with an HMAC signature. The Worker never talks to POTC directly.
import { parseFormElements, signRelayRequest, type FormElement, type POTCMessage } from "@dio/core";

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

export function prefixOptions(forms: LegislatorForm[]): string[] {
  const set = new Set<string>();
  for (const f of forms) {
    const el = f.elements.find((e) => e.value === "$NAME_PREFIX");
    if (el?.optionsHash) for (const o of Array.isArray(el.optionsHash) ? el.optionsHash : Object.keys(el.optionsHash)) set.add(o);
  }
  return set.size ? [...set] : ["Mr.", "Ms.", "Mrs.", "Mx.", "Dr."];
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
