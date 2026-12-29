// Each office uses one signed service, either our sender or the fixed-IP relay to Phantom.
import { OWN_SENDER_OFFICES, ownSenderOffice, phantomHandsOff, cleanFormField, hasLengthOption, parseFormElements, signRelayRequest, type FormElement, type NoFormReason, type POTCMessage } from "@dio/core";
import { fillFields, type OfficeFields } from "./office-fields";
import { MAX_MESSAGE, MAX_SUBJECT } from "./constants";
import { letterBody } from "./letter";
import { phantomReason } from "./phantom-error";
import type { AppEnv } from "./config.server";

export interface RelayConfig {
  sender?: { url?: string; secret?: string };
  ownOffices?: ReadonlySet<string>;
  url?: string;
  secret?: string;
}

export function relayConfig(env: Pick<AppEnv, "RELAY_URL" | "RELAY_SECRET" | "SENDER_URL" | "SENDER_SECRET">): RelayConfig {
  return {
    url: env.RELAY_URL,
    secret: env.RELAY_SECRET,
    sender: { url: env.SENDER_URL, secret: env.SENDER_SECRET },
  };
}

/** Only our sender can check its journal for a previous attempt. */
export function pinSender(cfg: RelayConfig, id: string): RelayConfig {
  return { ...cfg, ownOffices: new Set(cfg.ownOffices ?? OWN_SENDER_OFFICES).add(id) };
}

export class RelayUnavailableError extends Error {
  constructor(message: string, readonly retryable = true, readonly outage?: "unreachable" | "server") {
    super(message);
  }
}

const CONNECT_ERRORS = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "EHOSTDOWN", "ENETDOWN", "EADDRNOTAVAIL", "UND_ERR_CONNECT_TIMEOUT"]);

function timedOut(err: unknown) {
  const name = (err as Error)?.name;
  return name === "TimeoutError" || name === "AbortError";
}

async function readReply(res: Response) {
  return res.json().catch(err => {
    // A broken connection leaves the outcome unknown even after the headers arrived.
    return err instanceof SyntaxError ? null : undefined;
  });
}

function replyCode(text: string): string | undefined {
  try {
    return (JSON.parse(text) as { code?: string } | null)?.code;
  } catch {
    return undefined;
  }
}

async function relayPost(cfg: RelayConfig, own: boolean, path: string, body: unknown, fetchImpl: typeof fetch, timeoutMs = 95_000) {
  const service = own ? cfg.sender : cfg;
  const name = own ? "Sender" : "Relay";
  if (!service?.url || !service.secret || (own && service.secret.length < 32)) throw new RelayUnavailableError(own ? "Sender is not configured." : "Delivery relay is not configured.", false);
  const text = JSON.stringify(body);
  const headers = await signRelayRequest(service.secret, "POST", path, text);
  const fill = !own && path === "/fill-out-form";
  if (fill && (!URL.canParse(service.url) || !/^https?:\/\//i.test(service.url))) throw new RelayUnavailableError("Delivery relay is not configured.", false);
  let res: Response;
  try {
    res = await fetchImpl(new URL(path, service.url), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: text,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (fill && timedOut(err)) throw err;
    throw new RelayUnavailableError(`${name} unreachable: ${(err as Error).name}`, true, fill ? "server" : undefined);
  }
  if (fill) return res;
  if (res.status >= 500 || (own && !res.ok)) {
    const reason = own ? null : await res.text().then(phantomReason).catch(() => null);
    throw new RelayUnavailableError(`${name} returned ${res.status}${reason ? ` (${reason})` : ""}`, res.status >= 500 || res.status === 408 || res.status === 429);
  }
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

function byService(cfg: RelayConfig, ids: string[]) {
  const sender: string[] = [];
  const relay: string[] = [];
  for (const id of ids) (ownSenderOffice(id, cfg.ownOffices) ? sender : relay).push(id);
  return [relay, sender].filter((group) => group.length);
}

async function fetchServiceForms(cfg: RelayConfig, bioguideIds: string[], fetchImpl: typeof fetch) {
  const own = ownSenderOffice(bioguideIds[0], cfg.ownOffices);
  const res = await relayPost(cfg, own, "/retrieve-form-elements", { bio_ids: bioguideIds }, fetchImpl, FORM_LOOKUP_TIMEOUT_MS);
  // A 4xx (bad signature, bad request) won't fix itself on a second try; a timeout or rate limit may.
  if (!res.ok) throw new RelayUnavailableError(`Form lookup returned ${res.status}`, res.status >= 500 || res.status === 408 || res.status === 429);
  const data = await res.json().catch(() => null);
  // Anything but a map of bioguide ids is a failed lookup, never "no office has a form".
  if (!validFormsEnvelope(data)) throw new RelayUnavailableError(own ? "Sender returned malformed forms" : "Form lookup returned no forms");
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

export function validLetterTag(tag: unknown): tag is string {
  return typeof tag === "string" && /^[a-z0-9.-]{1,40}-[0-9a-f]{32}$/.test(tag);
}

export function newLetterTag(prefix = "democracy.io") {
  return `${/^[a-z0-9.-]{1,40}$/.test(prefix) ? prefix : "democracy.io"}-${crypto.randomUUID().replace(/-/g, "")}`;
}

/** Only a well-formed answer can mean no delivery. */
export async function letterStatus(cfg: RelayConfig, tag: string, office: string, fetchImpl: typeof fetch = fetch): Promise<boolean | null> {
  if (!validLetterTag(tag)) return null;
  try {
    const res = await relayPost(cfg, false, "/letter-status", { campaign_tag: tag }, fetchImpl, FORM_LOOKUP_TIMEOUT_MS);
    if (res.status !== 200) return null;
    const body = await res.json() as { successes?: unknown };
    const counts = body.successes;
    if (Object.keys(body).length !== 1 || !validFormsEnvelope(counts) ||
        !Object.values(counts).every(n => typeof n === "number" && Number.isSafeInteger(n) && n > 0)) return null;
    return Object.hasOwn(counts, office);
  } catch {
    return null;
  }
}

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

// Old entries and all current Phantom entries have no source marker.
type CachedForm = LegislatorForm & { source?: "sender" };

export interface FormCache {
  get(bioguideId: string): Promise<CachedForm | null>;
  /** Also kept when Phantom says the office has no form, so an outage can't bring the office back. */
  put(form: CachedForm): Promise<void>;
}

/**
 * Try each service up to twice. Use the last known form for offices in `cached`
 * so we can still pick a required topic. Offices in `failed` have no usable form.
 */
export async function getFormsResilient(
  cfg: RelayConfig,
  bioguideIds: string[],
  { cache, fetchImpl = fetch, log = console.warn }: { cache?: FormCache | null; fetchImpl?: typeof fetch; log?: (...a: unknown[]) => void } = {},
) {
  const live = new Map<string, LegislatorForm>();
  const nonRetryable: string[] = [];
  // A slow or misconfigured service mustn't consume the other service's second try.
  await Promise.all(byService(cfg, bioguideIds).map(async (ids) => {
    const own = ownSenderOffice(ids[0], cfg.ownOffices);
    let pending = ids;
    let lastError: unknown;
    for (let attempt = 0; attempt < 2 && pending.length; attempt++) {
      try {
        const { forms, bad } = await fetchServiceForms(cfg, pending, fetchImpl);
        const good = forms.filter((f) => !bad.includes(f.bioguideId));
        for (const f of good) live.set(f.bioguideId, f);
        if (cache) await Promise.all(good.map((f) => cache.put(own ? { ...f, source: "sender" } : f).catch(() => undefined)));
        pending = bad;
        if (bad.length) lastError = new RelayUnavailableError(`${own ? "Sender" : "Relay"} returned a malformed form for ${bad.join(", ")}`);
      } catch (err) {
        lastError = err;
        if (err instanceof RelayUnavailableError && !err.retryable) {
          nonRetryable.push(...pending);
          break;
        }
      }
    }
    if (pending.length) log("Form lookup failed", { ids: pending, error: (lastError as Error)?.message });
  }));

  const failed: string[] = [];
  const cached: string[] = [];
  const forms = await Promise.all(
    bioguideIds.map(async (id) => {
      const got = live.get(id);
      if (got) return got;
      const kept = cache ? await cache.get(id).catch(() => null) : null;
      if (kept && kept.source === (ownSenderOffice(id, cfg.ownOffices) ? "sender" : undefined)) {
        cached.push(id);
        return kept;
      }
      failed.push(id);
      return { bioguideId: id, supported: true, defunct: false, elements: [] } satisfies LegislatorForm;
    }),
  );
  return { forms, failed, cached, retryable: !nonRetryable.length, nonRetryable };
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
  /** queued_an is a handoff to Action Network. */
  status: "success" | "captcha_needed" | "queued_an" | "error";
  captchaUrl?: string;
  uid?: string;
  error?: string;
}

function toResult(raw: { status?: string; url?: string; uid?: string; message?: string; error?: string }): DeliveryResult {
  const status = String(raw.status ?? "").toLowerCase();
  if (status === "success") return { status: "success" };
  if (status === "captcha_needed" || (raw.url && raw.uid)) return { status: "captcha_needed", captchaUrl: raw.url, uid: raw.uid };
  return { status: "error", error: errorText(raw) ?? (status || "unknown") };
}

/** Phantom's answer isn't checked anywhere else, and the receipt treats this as text. */
function errorText(raw: { message?: unknown; error?: unknown } | null) {
  return [raw?.message, raw?.error].find((x): x is string => typeof x === "string" && x !== "");
}

async function deliveryResult(res: Response, bioguideId: string, ownOffices?: ReadonlySet<string>): Promise<DeliveryResult> {
  const own = ownSenderOffice(bioguideId, ownOffices);
  const reply = await readReply(res);
  if (!own && reply === undefined) return { status: "error", error: "submitted_unconfirmed" };
  const raw = (reply ?? {}) as Parameters<typeof toResult>[0];
  if (own) {
    if (raw?.status === "success") return { status: "success" };
    const message = raw?.message;
    if (raw?.status === "error" && typeof message === "string" && (
      ["An error has occurred while filling out the remote form", "submitted_unconfirmed", "captcha_required", "bot_wall", "no_form_definition"].includes(message) ||
      /^Missing parameters \(\$[A-Z0-9_]+(?:, \$[A-Z0-9_]+)*\)\.$/.test(message) ||
      /^over_limit \(\$[A-Z0-9_]+\)$/.test(message)
    )) return { status: "error", error: message };
    throw new RelayUnavailableError("Sender unreachable: Invalid response");
  }
  const result: DeliveryResult = res.ok ? toResult(raw) : { status: "error", error: errorText(raw) ?? `HTTP ${res.status}` };
  // An answer we can't read may have followed a submission.
  if (res.ok && result.error === "unknown") return { status: "error", error: "submitted_unconfirmed" };
  // Phantom gives no message only when Congress's own intake system (CWC) rejects the letter, so nothing was delivered.
  // It keeps the reason in its own log.
  if (res.ok && result.error === "error" && raw.message === undefined && raw.error === undefined) return { status: "error", error: "cwc_refused" };
  // Only infer a handoff where Phantom's history shows six-hour batches.
  // Keep the raw response for audit. Retrying here risks a duplicate.
  if (result.status === "error" && FORM_FILL_ERROR.test(result.error ?? "") && phantomHandsOff(bioguideId, ownOffices)) {
    return { status: "queued_an", error: AN_ASSUMED_PREFIX + result.error };
  }
  return result;
}

export async function fillOutForm(cfg: RelayConfig, msg: POTCMessage, submissionId: string, fetchImpl: typeof fetch = fetch): Promise<DeliveryResult> {
  const own = ownSenderOffice(msg.bio_id, cfg.ownOffices);
  const fields = { ...msg.fields };
  for (const [field, value] of Object.entries(fields)) {
    // The topic must still match the office's exact option value.
    if (field !== "$TOPIC" && typeof value === "string") fields[field] = cleanFormField(field, value);
  }
  const body = own ? { ...msg, fields, submission_id: submissionId } : { ...msg, fields };
  try {
    const res = await relayPost(cfg, own, "/fill-out-form", body, fetchImpl);
    if (!own && res.status >= 500) {
      // A gateway gave up waiting: the letter may have been submitted.
      if (res.status === 504 || res.status === 524) return { status: "error", error: "submitted_unconfirmed" };
      const text = await res.text().catch(() => undefined);
      // Phantom can return its own 502. Only a connection failure proves it never got the letter.
      const code = res.status === 502 && text ? replyCode(text) : undefined;
      const unreachable = res.status === 530 || CONNECT_ERRORS.has(code ?? "");
      if (text === undefined || (code != null && !unreachable)) return { status: "error", error: "submitted_unconfirmed" };
      const reason = phantomReason(text);
      throw new RelayUnavailableError(`Relay returned ${res.status}${reason ? ` (${reason})` : ""}`, true, unreachable ? "unreachable" : "server");
    }
    return await deliveryResult(res, msg.bio_id, cfg.ownOffices);
  } catch (err) {
    if (!own && timedOut(err)) return { status: "error", error: "submitted_unconfirmed" };
    throw err;
  }
}

export async function fillOutCaptcha(
  cfg: RelayConfig,
  { bioguideId, uid, answer }: { bioguideId: string; uid: string; answer: string },
  fetchImpl: typeof fetch = fetch,
): Promise<DeliveryResult> {
  if (ownSenderOffice(bioguideId, cfg.ownOffices)) return { status: "error", error: "captcha_required" };
  const res = await relayPost(cfg, false, "/fill-out-captcha", { uid, answer }, fetchImpl, 60_000);
  return deliveryResult(res, bioguideId, cfg.ownOffices);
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
    if (cleanFormField("$SUBJECT", fillFields(subject, o.fields)).length > limit) errors.push(`Shorten the subject for ${o.name} to ${limit} characters.`);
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
