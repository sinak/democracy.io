// Pure helpers for reading contact-congress YAMLs: no browser needed.
// Schema: https://github.com/unitedstates/contact-congress/blob/master/documentation/schema.md
import { parse } from "yaml";

export interface Item {
  selector?: string;
  within_frame?: string;
  value?: unknown;
  required?: boolean;
  options?: string | unknown[] | Record<string, unknown>;
}

export interface Step {
  index: number;
  kind: string;
  url?: string;
  items: Item[];
}

export interface Member {
  bioguide: string;
  steps: Step[];
  success: { body?: { contains?: string } } | null;
}

interface Problem {
  severity: string;
  kind: string;
  selector?: string;
  missing?: string[];
}

export function option(item: Item, key: string) {
  const options = item.options;
  return options && typeof options === "object" && !Array.isArray(options) ? options[key] : undefined;
}

/** Plausible values for each $VARIABLE. Nothing is ever submitted. */
export const SAMPLE_VALUES: Record<string, string> = {
  $NAME_PREFIX: "Mr.",
  $NAME_FIRST: "Test",
  $NAME_LAST: "Check",
  $NAME_FULL: "Test Check",
  $ADDRESS_STREET: "1600 Pennsylvania Avenue NW",
  $ADDRESS_STREET_2: "",
  $ADDRESS_CITY: "Washington",
  $ADDRESS_STATE_POSTAL_ABBREV: "DC",
  $ADDRESS_STATE_FULL: "District of Columbia",
  $ADDRESS_COUNTY: "District of Columbia",
  $ADDRESS_ZIP5: "20500",
  $ADDRESS_ZIP4: "0003",
  $ADDRESS_ZIP_PLUS_4: "20500-0003",
  $PHONE: "202-555-0123",
  $PHONE_PARENTHESES: "(202) 555-0123",
  $EMAIL: "form-check@example.com",
  $SUBJECT: "Form check",
  $MESSAGE: "This is an automated check that this form still matches its description. It is never submitted.",
};

/** Step kinds that read or change form fields. */
export const FIELD_STEPS = new Set(["fill_in", "select", "check", "uncheck", "choose"]);

/** Parses a member YAML into its bioguide id and a flat list of steps. */
export function parseMember(text: string): Member {
  const doc = parse(text);
  if (!doc || typeof doc !== "object" || !doc.contact_form) throw new Error("Not a contact-congress member file (no contact_form).");
  const steps: Step[] = [];
  for (const [i, raw] of (doc.contact_form.steps ?? []).entries()) {
    if (!raw || typeof raw !== "object") continue;
    const [kind, value] = Object.entries(raw)[0] ?? [];
    if (!kind) continue;
    if (kind === "visit") {
      steps.push({ index: i, kind, url: String(value), items: [] });
    } else {
      const items = (Array.isArray(value) ? value : [value]).filter((x) => x !== null && x !== undefined);
      // Scalars (e.g. "- wait: 5") become { value }.
      steps.push({ index: i, kind, items: items.map((x) => (typeof x === "object" ? x : { value: x })) });
    }
  }
  return { bioguide: String(doc.bioguide ?? "").trim(), steps, success: doc.contact_form.success ?? null };
}

export const BIOGUIDE = /^[A-Z]\d{6}$/;

/** A Senate YAML is only a candidate. House messages go through CWC. */
export function recaptchaCandidate(path: string, yaml: string) {
  if (!/^members\/[A-Z]\d{6}\.yaml$/.test(path)) return null;
  const member = parseMember(yaml);
  if (path !== `members/${member.bioguide}.yaml`) return null;
  const url = URL.parse(startUrl(member) ?? "");
  if (!url || !/^https?:$/.test(url.protocol) || !/(^|\.)senate\.gov$/.test(url.hostname)) return null;
  return member.steps.some((s) => s.kind === "recaptcha") ? member.bioguide : null;
}

/** YAMLs for offices that take messages through the House's CWC API have a placeholder instead of a URL. */
export function isStub(member: Member) {
  const url = member.steps.find((s) => s.kind === "visit")?.url ?? "";
  return !/^https?:\/\//i.test(url);
}

/** Only real office websites are visited: https on senate.gov or house.gov (plus hosts allowed for tests). */
export function allowedUrl(url: string, allowHosts: string[] = [], senateOnly = false) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (allowHosts.includes(u.host) && /^https?:$/.test(u.protocol)) return true;
  if (senateOnly) return u.protocol === "https:" && /(^|\.)senate\.gov$/i.test(u.hostname);
  return u.protocol === "https:" && /(^|\.)(senate|house)\.gov$/i.test(u.hostname);
}

/** A javascript step that clicks or submits is treated like click_on: the check stops before it. */
export const SUBMITS = /\.click\s*\(|\bsubmit\s*\(|requestSubmit|dispatchEvent|\$\([^)]*\)\.trigger\s*\(|\.trigger\s*\(\s*["']click/i;

export function submitCount(member: Member) {
  let count = 0;
  for (const step of member.steps) {
    if (step.kind === "click_on") count++;
    if (step.kind === "javascript") count += step.items.filter((item) => SUBMITS.test(String(item.value))).length;
  }
  return count;
}

/** The first page this form starts on. */
export function startUrl(member: Member) {
  return member.steps.find((s) => s.kind === "visit")?.url ?? null;
}

/**
 * Options the YAML says a select offers, as accepted labels/values.
 * A string (a constant like US_STATES) or DEPENDENT means "don't compare".
 */
export function expectedOptions(item: Item) {
  const o = item.options;
  if (!o || typeof o === "string") return null;
  if (Array.isArray(o)) return o.map((x) => ({ label: String(x), value: String(x) }));
  if (typeof o === "object") return Object.entries(o).map(([label, value]) => ({ label: String(label), value: String(value) }));
  return null;
}

const norm = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Compares the YAML's options with what the page's <select> offers. An option
 * matches when its value is the page option's value or text, as Phantom selects.
 */
export function compareOptions(expected: { label: string; value: string }[], pageOptions: { text: string; value: string }[]) {
  const values = new Set(pageOptions.map((p) => norm(p.value)));
  const texts = new Set(pageOptions.map((p) => norm(p.text)));
  // Phantom picks the option whose value is the YAML value, else the one whose text is the YAML value.
  // A matching label with a changed value still fails, so it counts as missing.
  const missing = expected.filter((e) => !values.has(norm(e.value)) && !texts.has(norm(e.value)));
  const known = new Set(expected.flatMap((e) => [norm(e.value), norm(e.label)]));
  const added = pageOptions.filter((p) => norm(p.value) && !known.has(norm(p.value)) && !known.has(norm(p.text)) && !/^(-+|select|choose|please)/i.test(p.text.trim()));
  return { missing, added };
}

/** Value to type or pick for a field while checking. */
export function sampleValue(item: Item) {
  const v = item.value;
  if (typeof v === "string" && v.startsWith("$")) {
    if (v in SAMPLE_VALUES) return SAMPLE_VALUES[v];
    const opts = expectedOptions(item) ?? [];
    // Pick a neutral choice: some forms hide the contact fields for "Academy Nominations" and the like.
    const neutral = opts.find((o) => /^(other|general|comments?|opinion|issue)/i.test(o.label));
    return (neutral ?? opts[0])?.value ?? "";
  }
  return v == null ? "" : String(v);
}

/**
 * A missing field breaks delivery when Phantom will always touch it: required
 * fields, selects, checkboxes, radios and buttons. A missing optional text
 * field only breaks it for people who fill that field in.
 */
export function severityForMissing(kind: string, item: Item) {
  if (kind === "fill_in" && !item.required && !["$MESSAGE", "$EMAIL", "$NAME_FIRST", "$NAME_LAST", "$SUBJECT"].includes(String(item.value))) return "warning";
  return "broken";
}

/**
 * Overall status from a list of problems. "incomplete" means part of the form
 * couldn't be checked (a multi-step form, an unknown step), so it neither
 * opens nor closes issues on its own.
 */
export function statusFor(problems: Problem[], { blocked = false, incomplete = false } = {}) {
  if (blocked) return "blocked";
  if (problems.some((p) => p.severity === "broken")) return "broken";
  if (incomplete) return "incomplete";
  if (problems.some((p) => p.severity === "warning")) return "warning";
  return "ok";
}

/** Stable signature of a result's problems, so unchanged results aren't re-reported. */
export function problemSignature(problems: Problem[]) {
  return problems
    .filter((p) => p.severity === "broken")
    .map((p) => `${p.kind}|${p.selector ?? ""}|${(p.missing ?? []).join(",")}`)
    .sort()
    .join("\n");
}

const BLOCK_PAGE = /just a moment|attention required|access denied|request rejected|are you a robot|captcha check|forbidden/i;

/** Whether a response is a bot wall rather than the office's page. */
export function looksBlocked(status: number, title: string) {
  return status === 403 || status === 429 || (status === 503 && BLOCK_PAGE.test(title ?? "")) || BLOCK_PAGE.test(title ?? "");
}
