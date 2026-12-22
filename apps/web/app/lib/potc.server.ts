// Calls to Action Network's Phantom of the Capitol (POTC), always through the
// fixed-IP relay with an HMAC signature. The Worker never talks to POTC directly.
import { RECAPTCHA_OFFICES, hasLengthOption, parseFormElements, signRelayRequest, type FormElement, type NoFormReason, type POTCMessage } from "@dio/core";
import { fillFields, type OfficeFields } from "./office-fields";
import { MAX_MESSAGE, MAX_SUBJECT } from "./constants";
import { letterBody } from "./letter";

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

/** Per try; a lookup is tried twice, and a send can do one before it starts. */
const FORM_LOOKUP_TIMEOUT_MS = 10_000;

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
  const { forms, bad } = await getFormsChecked(cfg, bioguideIds, fetchImpl);
  if (bad.length) throw new RelayUnavailableError(`Form lookup returned a malformed form for ${bad.join(", ")}`);
  return forms;
}

/** getForms, but an office whose entry is malformed is listed in `bad` instead of failing the others. */
export async function getFormsChecked(
  cfg: RelayConfig,
  bioguideIds: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<{ forms: LegislatorForm[]; bad: string[] }> {
  const res = await relayPost(cfg, "/retrieve-form-elements", { bio_ids: bioguideIds }, fetchImpl, FORM_LOOKUP_TIMEOUT_MS);
  // A 4xx (bad signature, bad request) won't fix itself on a second try; a timeout or rate limit may.
  if (!res.ok) throw new RelayUnavailableError(`Form lookup returned ${res.status}`, res.status >= 500 || res.status === 408 || res.status === 429);
  const data = await res.json().catch(() => null);
  // Anything but a map of bioguide ids is a failed lookup, never "no office has a form".
  if (!validFormsEnvelope(data)) throw new RelayUnavailableError("Form lookup returned no forms");
  const bad = bioguideIds.filter((id) => id in data && !validFormEntry(data[id]));
  const forms = bioguideIds.map((id) => {
    const entry = data[id] as FormEntry | undefined;
    return {
      bioguideId: id,
      supported: Boolean(entry) && !entry?.defunct,
      defunct: entry?.defunct ?? false,
      contactUrl: entry?.contact_url,
      // A defunct office has no form to fill, whatever else its entry holds.
      elements: entry && !entry.defunct && !bad.includes(id) ? parseFormElements(entry) : [],
    };
  });
  return { forms, bad };
}

type FormEntry = { defunct?: boolean; contact_url?: string; required_actions?: unknown[] };

const BIOGUIDE_ID = /^[A-Z]\d{6}$/;

/** A map keyed by bioguide ids (an error body like {"status":"error"} isn't one). */
export function validFormsEnvelope(data: unknown): data is Record<string, unknown> {
  return Boolean(data) && typeof data === "object" && !Array.isArray(data) && Object.keys(data as object).every((k) => BIOGUIDE_ID.test(k));
}

/** Raw forms can include metadata or a named option set. Cached options are always choices. */
function validOptions(o: unknown, field?: string): boolean {
  if (o == null) return true;
  if (field === "$ADDRESS_STATE_POSTAL_ABBREV" && o === "US_STATES") return true;
  if (Array.isArray(o)) return o.every((x) => typeof x === "string");
  if (hasLengthOption(field, o)) {
    return Object.keys(o).length === 1 && typeof o.max_length === "number" && Number.isSafeInteger(o.max_length) && o.max_length > 0;
  }
  return typeof o === "object" && Object.values(o as object).every((x) => typeof x === "string");
}

/** Defunct, or carrying its form steps, each with a field name and well-formed options. */
export function validFormEntry(v: unknown): boolean {
  if (!v || typeof v !== "object") return false;
  const e = v as FormEntry;
  if (e.defunct !== undefined && typeof e.defunct !== "boolean") return false;
  if (e.defunct === true) return true;
  return (
    Array.isArray(e.required_actions) &&
    e.required_actions.every((a) => {
      const x = a as { value?: unknown; options_hash?: unknown; maxlength?: unknown } | null;
      return (
        Boolean(x) &&
        typeof x!.value === "string" &&
        validOptions(x!.options_hash, x!.value) &&
        (x!.maxlength == null || (typeof x!.maxlength === "number" && x!.maxlength > 0))
      );
    })
  );
}

function validCachedForm(v: unknown, id: string): v is LegislatorForm {
  const f = v as LegislatorForm | null;
  return (
    Boolean(f) &&
    f!.bioguideId === id &&
    typeof f!.supported === "boolean" &&
    Array.isArray(f!.elements) &&
    f!.elements.every((e) => Boolean(e) && typeof e.value === "string" && validOptions(e.optionsHash) && (e.maxLength == null || typeof e.maxLength === "number"))
  );
}

/** Keeps the last form Phantom gave for each office, for when a later lookup fails. */
export interface FormCache {
  get(bioguideId: string): Promise<LegislatorForm | null>;
  /** Also kept when Phantom says the office has no form, so an outage can't bring the office back. */
  put(form: LegislatorForm): Promise<void>;
}

/**
 * getForms, tried twice. If both tries fail, each office's last known form is used
 * when we have one (`cached` lists those): without it a send can't pick the topic an
 * office requires. `failed` lists the offices we have no form for at all.
 */
export async function getFormsResilient(
  cfg: RelayConfig,
  bioguideIds: string[],
  { cache, fetchImpl = fetch, log = console.warn }: { cache?: FormCache | null; fetchImpl?: typeof fetch; log?: (...a: unknown[]) => void } = {},
): Promise<{ forms: LegislatorForm[]; failed: string[]; cached: string[]; retryable: boolean }> {
  const live = new Map<string, LegislatorForm>();
  let pending = bioguideIds;
  let lastError: unknown;
  for (let attempt = 0; attempt < 2 && pending.length; attempt++) {
    try {
      const { forms, bad } = await getFormsChecked(cfg, pending, fetchImpl);
      const good = forms.filter((f) => !bad.includes(f.bioguideId));
      for (const f of good) live.set(f.bioguideId, f);
      if (cache) await Promise.all(good.map((f) => cache.put(f).catch(() => undefined)));
      if (bad.length) lastError = new RelayUnavailableError(`Malformed form for ${bad.join(", ")}`);
      pending = bad;
    } catch (err) {
      lastError = err;
      if (err instanceof RelayUnavailableError && !err.retryable) break;
    }
  }
  if (!pending.length) return { forms: bioguideIds.map((id) => live.get(id)!), failed: [], cached: [], retryable: true };
  log("Form lookup failed", { ids: pending, error: (lastError as Error)?.message });
  const failed: string[] = [];
  const cached: string[] = [];
  const forms = await Promise.all(
    bioguideIds.map(async (id) => {
      const got = live.get(id);
      if (got) return got;
      const kept = cache ? await cache.get(id).catch(() => null) : null;
      if (kept) {
        cached.push(id);
        return kept;
      }
      failed.push(id);
      return { bioguideId: id, supported: true, defunct: false, elements: [] } satisfies LegislatorForm;
    }),
  );
  // A relay that isn't configured or refuses us (4xx) won't recover by waiting.
  const retryable = !(lastError instanceof RelayUnavailableError && !lastError.retryable);
  return { forms, failed, cached, retryable };
}

/** A kept form older than this isn't trusted for a send. */
const FORM_KEEP_DAYS = 30;
/** An unchanged form is re-confirmed at most this often, to keep writes down. */
const FORM_TOUCH_HOURS = 24;

/** Last good office forms, in D1 (shared by every data center and the queue consumer). */
export function d1FormCache(db: D1Database, now = () => new Date()): FormCache {
  const ago = (ms: number) => new Date(now().getTime() - ms).toISOString();
  return {
    async get(id) {
      const row = await db
        .prepare("SELECT form FROM office_forms WHERE bioguide_id = ? AND updated_at >= ?")
        .bind(id, ago(FORM_KEEP_DAYS * 86400_000))
        .first<{ form: string }>();
      if (!row) return null;
      const form: unknown = JSON.parse(row.form);
      return validCachedForm(form, id) ? form : null;
    },
    async put(form) {
      await db
        .prepare(
          `INSERT INTO office_forms (bioguide_id, form, updated_at) VALUES (?, ?, ?)
           ON CONFLICT (bioguide_id) DO UPDATE SET form = excluded.form, updated_at = excluded.updated_at
           WHERE office_forms.form IS NOT excluded.form OR office_forms.updated_at < ?`,
        )
        .bind(form.bioguideId, JSON.stringify(form), now().toISOString(), ago(FORM_TOUCH_HOURS * 3600_000))
        .run();
    },
  };
}

export const AN_ASSUMED_PREFIX = "an_assumed: ";
export const FORM_FILL_ERROR = /error has occurred while filling out the remote form/i;

export interface DeliveryResult {
  /** queued_an is a handoff to Action Network. We get no later delivery confirmation. */
  status: "success" | "captcha_needed" | "queued_an" | "error";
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

async function deliveryResult(res: Response, bioguideId: string): Promise<DeliveryResult> {
  const raw = (await res.json().catch(() => ({}))) as Parameters<typeof toResult>[0];
  const result: DeliveryResult = res.ok ? toResult(raw) : { status: "error", error: raw.message ?? `HTTP ${res.status}` };
  // Only infer a handoff where Phantom's history shows six-hour batches.
  // Keep the raw response for audit. Retrying here risks a duplicate.
  if (result.status === "error" && FORM_FILL_ERROR.test(result.error ?? "") && RECAPTCHA_OFFICES.includes(bioguideId)) {
    return { status: "queued_an", error: AN_ASSUMED_PREFIX + result.error };
  }
  return result;
}

export async function fillOutForm(cfg: RelayConfig, msg: POTCMessage, fetchImpl: typeof fetch = fetch): Promise<DeliveryResult> {
  const res = await relayPost(cfg, "/fill-out-form", msg, fetchImpl);
  return deliveryResult(res, msg.bio_id);
}

export async function fillOutCaptcha(
  cfg: RelayConfig,
  { bioguideId, uid, answer }: { bioguideId: string; uid: string; answer: string },
  fetchImpl: typeof fetch = fetch,
): Promise<DeliveryResult> {
  const res = await relayPost(cfg, "/fill-out-captcha", { uid, answer }, fetchImpl, 60_000);
  return deliveryResult(res, bioguideId);
}

/** Topic options for an office's $TOPIC field, as [label, value] pairs. */
export function topicOptions(form: LegislatorForm): Array<{ label: string; value: string }> {
  const el = form.elements.find((e) => e.value === "$TOPIC");
  if (!el?.optionsHash) return [];
  // A blank value is a "Please select" placeholder, never a topic.
  const all = Array.isArray(el.optionsHash) ? el.optionsHash.map((o) => ({ label: o, value: o })) : Object.entries(el.optionsHash).map(([label, value]) => ({ label, value }));
  return all.filter((o) => typeof o.value === "string" && o.value.trim() !== "");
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
 * length (including the greeting and signature we add), accepted titles and a required phone.
 * `place` is the sender's "City, ST", which the signature ends with.
 */
export function officeErrors(
  forms: LegislatorForm[],
  offices: Array<{ bioguideId: string; name: string; greeting: string; fields?: OfficeFields }>,
  message: string,
  sender: { namePrefix?: string; phone?: string; firstName?: string; lastName?: string },
  { checkPrefix = true, place = "", subject = "" }: { checkPrefix?: boolean; place?: string; subject?: string } = {},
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
    const filled = fillFields(message, o.fields).trim();
    if (filled.length > MAX_MESSAGE) errors.push(`Shorten the message for ${o.name} to ${MAX_MESSAGE.toLocaleString("en-US")} characters after fields are filled in.`);
    const subjectLimit = form.elements.find((e) => e.value === "$SUBJECT")?.maxLength;
    const limit = Math.min(MAX_SUBJECT, subjectLimit ?? MAX_SUBJECT);
    if (fillFields(subject, o.fields).length > limit) errors.push(`Shorten the subject for ${o.name} to ${limit} characters.`);
    const max = messageMaxLength([form]);
    if (max !== null) {
      // What the office gets is longer than what they wrote: the greeting and signature count too.
      const added = letterBody(o.greeting, filled, { firstName: sender.firstName ?? "", lastName: sender.lastName ?? "" }, place).length - filled.length;
      const room = max - added;
      if (filled.length > room) errors.push(`${o.name}'s office accepts at most ${Math.max(0, room).toLocaleString("en-US")} characters; this message has ${filled.length.toLocaleString("en-US")}.`);
    }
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
    if (el?.maxLength != null) max = max === null ? el.maxLength : Math.min(max, el.maxLength);
  }
  return max;
}
