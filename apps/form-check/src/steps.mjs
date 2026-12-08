// Pure helpers for reading contact-congress YAMLs: no browser needed.
// Schema: https://github.com/unitedstates/contact-congress/blob/master/documentation/schema.md
import { parse } from "yaml";

/** Plausible values for each $VARIABLE. Nothing is ever submitted. */
export const SAMPLE_VALUES = {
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
export function parseMember(text) {
  const doc = parse(text);
  if (!doc || typeof doc !== "object" || !doc.contact_form) throw new Error("Not a contact-congress member file (no contact_form).");
  const steps = [];
  for (const [i, raw] of (doc.contact_form.steps ?? []).entries()) {
    if (!raw || typeof raw !== "object") continue;
    const [kind, value] = Object.entries(raw)[0] ?? [];
    if (!kind) continue;
    if (kind === "visit") {
      steps.push({ index: i, kind, url: String(value) });
    } else {
      const items = Array.isArray(value) ? value : [value];
      steps.push({ index: i, kind, items: items.filter((x) => x && typeof x === "object") });
    }
  }
  return { bioguide: String(doc.bioguide ?? "").trim(), steps, success: doc.contact_form.success ?? null };
}

/** The first page this form starts on. */
export function startUrl(member) {
  return member.steps.find((s) => s.kind === "visit")?.url ?? null;
}

/**
 * Options the YAML says a select offers, as accepted labels/values.
 * A string (a constant like US_STATES) or DEPENDENT means "don't compare".
 */
export function expectedOptions(item) {
  const o = item.options;
  if (!o || typeof o === "string") return null;
  if (Array.isArray(o)) return o.map((x) => ({ label: String(x), value: String(x) }));
  if (typeof o === "object") return Object.entries(o).map(([label, value]) => ({ label: String(label), value: String(value) }));
  return null;
}

const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Compares the YAML's options with what the page's <select> offers. An option
 * matches when its value or label matches the page's option value or text
 * (Phantom selects by value, falling back to text).
 */
export function compareOptions(expected, pageOptions) {
  const values = new Set(pageOptions.map((p) => norm(p.value)));
  const texts = new Set(pageOptions.map((p) => norm(p.text)));
  const missing = expected.filter((e) => !values.has(norm(e.value)) && !texts.has(norm(e.value)) && !texts.has(norm(e.label)));
  const known = new Set(expected.flatMap((e) => [norm(e.value), norm(e.label)]));
  const added = pageOptions.filter((p) => norm(p.value) && !known.has(norm(p.value)) && !known.has(norm(p.text)) && !/^(-+|select|choose|please)/i.test(p.text.trim()));
  return { missing, added };
}

/** Value to type or pick for a field while checking. */
export function sampleValue(item) {
  const v = item.value;
  if (typeof v === "string" && v.startsWith("$")) {
    if (v in SAMPLE_VALUES) return SAMPLE_VALUES[v];
    const opts = expectedOptions(item);
    return opts?.[0]?.value ?? "";
  }
  return v == null ? "" : String(v);
}

/**
 * A missing field breaks delivery when Phantom will always touch it: required
 * fields, selects, checkboxes, radios and buttons. A missing optional text
 * field only breaks it for people who fill that field in.
 */
export function severityForMissing(kind, item) {
  if (kind === "fill_in" && !item.required && !["$MESSAGE", "$EMAIL", "$NAME_FIRST", "$NAME_LAST", "$SUBJECT"].includes(item.value)) return "warning";
  return "broken";
}

/** Overall status from a list of problems. */
export function statusFor(problems, { blocked = false } = {}) {
  if (blocked) return "blocked";
  if (problems.some((p) => p.severity === "broken")) return "broken";
  if (problems.some((p) => p.severity === "warning")) return "warning";
  return "ok";
}

/** Stable signature of a result's problems, so unchanged results aren't re-reported. */
export function problemSignature(problems) {
  return problems
    .filter((p) => p.severity === "broken")
    .map((p) => `${p.kind}|${p.selector ?? ""}|${(p.missing ?? []).join(",")}`)
    .sort()
    .join("\n");
}

const BLOCK_PAGE = /just a moment|attention required|access denied|request rejected|are you a robot|captcha check|forbidden/i;

/** Whether a response is a bot wall rather than the office's page. */
export function looksBlocked(status, title) {
  return status === 403 || status === 429 || (status === 503 && BLOCK_PAGE.test(title ?? "")) || BLOCK_PAGE.test(title ?? "");
}
