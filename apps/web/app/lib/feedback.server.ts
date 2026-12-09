// Feedback from people (problems, ideas) and errors from browsers and the
// Worker. Both are kept privately in D1. The hourly triage job (triage.server.ts)
// redacts them and files GitHub issues that the AI fixer works through.
import { sha256Hex } from "./crypto.server";
import { routeTemplate } from "./route-template";

import { FEEDBACK_KINDS, MAX_FEEDBACK, type FeedbackKind } from "./constants";
export { FEEDBACK_KINDS, MAX_FEEDBACK, type FeedbackKind };

/**
 * Strips things that identify a person from free text: emails, phone numbers,
 * street addresses, long digit runs and URL query strings. Used on error
 * messages and stacks before they're stored, and on anything sent to GitHub.
 */
export function scrub(text: string): string {
  const street = "(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Ct|Court|Way|Pl|Place|Ter|Terrace|Pkwy|Parkway|Cir|Circle|Hwy|Highway|Sq|Square|Trl|Trail|Loop|Run|Row)";
  return (
    text
      // Query strings and fragments, on full or relative URLs, can carry tokens and form values.
      .replace(/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi, "$1?…")
      .replace(/(\/[\w./-]*)\?[^\s"'<>]*=[^\s"'<>]*/g, "$1?…")
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
      .replace(/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, "[phone]")
      .replace(/\bP\.?\s?O\.?\s*Box\s+\d+/gi, "[address]")
      .replace(
        new RegExp(`\\b\\d{1,6}[A-Z]?\\s+(?:[NSEW]{1,2}\\.?\\s+)?(?:[A-Za-z0-9][\\w'.-]*\\s+){0,4}${street}\\b\\.?(?:\\s+[NSEW]{1,2}\\b\\.?)?(?:,?\\s*(?:Apt|Unit|Suite|Ste|#)\\.?\\s*[\\w-]+)?`, "gi"),
        "[address]",
      )
      .replace(/\b\d{5}(?:-\d{4})?\b/g, "[zip]")
      .replace(/\b\d{7,}\b/g, "[number]")
  );
}

/** "Safari on iOS", "Chrome on Windows"; never the full user agent. */
export function browserLabel(ua: string | null | undefined): string | null {
  if (!ua) return null;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /CriOS|Chrome\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : "Other browser";
  const os = /iPhone|iPad|iPod/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Mac OS X|Macintosh/.test(ua)
        ? "macOS"
        : /Windows/.test(ua)
          ? "Windows"
          : /Linux/.test(ua)
            ? "Linux"
            : "other OS";
  return `${browser} on ${os}`;
}

/** A path on this site, without query string, or null. */
export function safePage(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (!s.startsWith("/") || s.startsWith("//") || s.includes("\\")) return null;
  return s.split(/[?#]/)[0].slice(0, 200);
}

const MAX_DETAILS = 12_000;

/** A same-site path as a route template (no handles, draft slugs, tokens or query strings), or undefined. */
function templated(raw: unknown): string | undefined {
  const p = safePage(raw);
  return p ? routeTemplate(p) : undefined;
}

/** Error text from a browser: links, paths, quoted values and personal details out, length capped. */
const CODE_WORDS = /^(?:React|Response|Request|Promise|Element|Node|Document|Window|Object|Array|Function|Symbol|Map|Set|Date|Error|Worker|Chrome|Safari|Firefox|Android|Error|Type|Range|Reference|Syntax|Network|Abort|Timeout|Invalid|Failed|Cannot|Unexpected|Uncaught|Minified|Hydration|Script)$/;

export function cleanErrorText(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  // Cut before scrubbing, so a huge string can't make the regexes slow.
  const s = raw.slice(0, 400).replace(/\s+/g, " ").trim();
  if (!s || isClientNoise(s)) return undefined;
  return scrub(
    s
      .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[link]")
      // Quoted values can be anything a person typed.
      .replace(/(["'`]).{0,120}?\1/g, "<value>")
      // A capitalised word after the first reads like a name or a place (error text from code
      // rarely has one), except a few that are code. Runs of them become one <name>.
      .replace(/(?<=\S\s+)[A-Z][a-z]+(?:[ -][A-Z][a-z]+)*\b/g, (w) => (CODE_WORDS.test(w) ? w : "<name>"))
      .replace(/(^|[\s(])(\/[^\s)]*)/g, (_, pre: string, path: string) => pre + routeTemplate(path)),
  )
    .replace(/@(?=\w)/g, "@​")
    .slice(0, 200);
}

const CLICK = /^(a|button|summary|input|div|span|label|li)(#[a-z][a-z-]{0,40})?( submit| checkbox| radio)?( → (?:external|none|\[other\]|\/[\w/.[\]-]{0,120}))?$/;
const REQUEST = /^(GET|POST|PUT|PATCH|DELETE) (\/\S{0,120}) (\d{3}|failed)$/;

/** One step of the trail, if it's in the exact shape the browser makes; anything else is dropped. */
function cleanStep(raw: unknown): { t?: number; type: string; text: string } | null {
  const item = (raw ?? {}) as Record<string, unknown>;
  const text = typeof item.text === "string" ? item.text.slice(0, 200) : "";
  const t = typeof item.t === "number" && Number.isFinite(item.t) ? Math.round(item.t * 10) / 10 : undefined;
  let out: string | undefined;
  switch (item.type) {
    case "click": {
      const m = CLICK.exec(text);
      if (m) out = m[4]?.includes("/") ? text.replace(/ → (\/\S*)$/, (_, p: string) => ` → ${routeTemplate(p)}`) : text;
      break;
    }
    case "page":
      out = text === "error shown" ? text : templated(text);
      break;
    case "request": {
      const m = REQUEST.exec(text);
      if (m) out = `${m[1]} ${routeTemplate(m[2])} ${m[3]}`;
      break;
    }
    case "tab":
      out = text === "hidden" || text === "shown" ? text : undefined;
      break;
    case "net":
      out = text === "online" || text === "offline" ? text : undefined;
      break;
  }
  return out ? { t, type: item.type as string, text: out } : null;
}

/**
 * The technical details the Feedback button attaches (lib/feedback-context.ts),
 * rebuilt from known fields in known shapes only: anything else is dropped,
 * paths become route templates, error text is scrubbed and clipped. Null if
 * nothing usable.
 */
export function cleanDetails(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_DETAILS * 2) return null;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : undefined);
  const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
  const pair = (v: unknown) => (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? v.map(Math.round) : undefined);
  const page = (d.page ?? {}) as Record<string, unknown>;
  const b = (d.browser ?? {}) as Record<string, unknown>;
  const out = {
    page: { path: templated(page.path), seconds_on_site: num(page.seconds_on_site), came_from: templated(page.came_from) },
    browser: {
      viewport: pair(b.viewport),
      screen: pair(b.screen),
      pixel_ratio: num(b.pixel_ratio),
      language: typeof b.language === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/.test(b.language) ? b.language : undefined,
      online: bool(b.online),
      touch: bool(b.touch),
      dark_mode: bool(b.dark_mode),
      reduced_motion: bool(b.reduced_motion),
      connection: typeof b.connection === "string" && /^(slow-2g|2g|3g|4g)$/.test(b.connection) ? b.connection : undefined,
    },
    errors: (Array.isArray(d.errors) ? d.errors : []).slice(-5).map(cleanErrorText).filter((e): e is string => Boolean(e)),
    trail: (Array.isArray(d.trail) ? d.trail : []).slice(-30).map(cleanStep).filter((t) => t !== null),
    problem_shown: bool(d.problem_shown),
    failed_offices: Array.isArray(d.failed_offices)
      ? d.failed_offices.filter((o): o is string => typeof o === "string" && /^[A-Z]\d{6}$/.test(o)).slice(0, 5)
      : undefined,
  };
  const known = Object.values(out.page).some((v) => v !== undefined) || Object.values(out.browser).some((v) => v !== undefined) || out.errors.length || out.trail.length;
  return known ? out : null;
}

export interface FeedbackInput {
  kind: string;
  message: string;
  page?: string | null;
  replyEmail?: string | null;
  userId?: string | null;
  ipHash?: string | null;
  userAgent?: string | null;
  context?: Record<string, unknown> | null;
  /** They left an email with a problem or idea, where the form says we'll email them when it's fixed. */
  notifyWhenFixed?: boolean;
  spam?: boolean;
}

export function validateFeedback(i: FeedbackInput): string[] {
  const errors: string[] = [];
  if (!FEEDBACK_KINDS.includes(i.kind as FeedbackKind)) errors.push("Choose what kind of feedback this is.");
  if (i.message.trim().length < 5) errors.push("Tell us a little more: what happened, or what you'd like to see.");
  if (i.message.length > MAX_FEEDBACK) errors.push(`Keep it under ${MAX_FEEDBACK.toLocaleString()} characters.`);
  if (i.replyEmail && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(i.replyEmail) || i.replyEmail.length > 254)) {
    errors.push("That email address doesn't look right. Leave it blank if you don't need a reply.");
  }
  return errors;
}

export async function saveFeedback(db: D1Database, i: FeedbackInput): Promise<string> {
  const id = crypto.randomUUID();
  // Small context from the page (failed offices) plus the technical details, each already capped.
  const json = i.context && Object.keys(i.context).length ? JSON.stringify(i.context) : null;
  const context = json && json.length <= MAX_DETAILS + 2000 ? json : null;
  await db
    .prepare(
      `INSERT INTO feedback (id, kind, message, page, reply_email, user_id, ip_hash, browser, context, status, notify_when_fixed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      i.kind,
      i.message.trim(),
      // As a route template, so a profile handle or draft campaign isn't kept or filed.
      safePage(i.page) ? routeTemplate(safePage(i.page)!) : null,
      i.replyEmail?.trim().toLowerCase() || null,
      i.userId ?? null,
      i.ipHash ?? null,
      browserLabel(i.userAgent),
      context,
      i.spam ? "spam" : "new",
      i.notifyWhenFixed && i.replyEmail?.trim() && (i.kind === "problem" || i.kind === "idea") ? 1 : 0,
    )
    .run();
  return id;
}

export type ErrorSource = "client" | "server" | "queue" | "cron";

export interface ErrorReport {
  source: ErrorSource;
  name?: string | null;
  message: string;
  stack?: string | null;
  route?: string | null;
  userAgent?: string | null;
}

/** Message with ids, numbers and quoted values replaced, so repeats group together. */
export function normalizeMessage(message: string): string {
  const ids = message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
    // Tokens that mix letters and digits (hashes, slugs with ids).
    .replace(/\b(?=[a-z_-]*\d)(?=\d*[a-z])[0-9a-z_-]{8,}\b/gi, "<id>");
  return scrub(ids)
    .replace(/(["'`]).{0,80}?\1/g, "<str>")
    .replace(/\d+/g, "<n>")
    .slice(0, 300);
}

/** The first stack frame that points at our own code, without line/column numbers. */
export function topFrame(stack: string | null | undefined): string {
  if (!stack) return "";
  const lines = stack.split("\n").map((l) => l.trim()).filter((l) => /^at\s|@/.test(l));
  const ours = lines.find((l) => !/node_modules|chunk-|react-dom|<anonymous>/.test(l)) ?? lines[0] ?? "";
  return ours.replace(/:\d+:\d+\)?$/, "").replace(/\?[^\s)]*/, "").replace(/-[A-Za-z0-9_-]{8}\.js/, ".js");
}

export async function errorFingerprint(r: Pick<ErrorReport, "source" | "name" | "message" | "stack">): Promise<string> {
  return (await sha256Hex(`${r.source}|${r.name ?? ""}|${normalizeMessage(r.message)}|${topFrame(r.stack)}`)).slice(0, 32);
}

/** Records one occurrence of an error, grouped by fingerprint. Never throws. */
export async function recordError(db: D1Database, r: ErrorReport, now = new Date().toISOString()): Promise<string | null> {
  try {
    const message = scrub(String(r.message || "Unknown error")).slice(0, 1000);
    const stack = r.stack ? scrub(String(r.stack)).slice(0, 4000) : null;
    const fp = await errorFingerprint({ ...r, message });
    const name = r.name ? scrub(String(r.name)).slice(0, 100) : null;
    await db
      .prepare(
        `INSERT INTO error_groups (fingerprint, source, name, message, stack, route, browser, first_seen, last_seen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (fingerprint) DO UPDATE SET
           count = count + 1, last_seen = excluded.last_seen,
           route = coalesce(excluded.route, route), browser = coalesce(excluded.browser, browser),
           stack = coalesce(stack, excluded.stack)`,
      )
      .bind(fp, r.source, name, message, stack, safePage(r.route), browserLabel(r.userAgent), now, now)
      .run();
    return fp;
  } catch {
    return null;
  }
}

/** Server-side errors that are expected and not bugs (bad requests, 404s, aborted connections). */
export function isNoise(error: unknown): boolean {
  if (error instanceof Response) return true;
  if (error && typeof error === "object" && "status" in error && typeof (error as { status: unknown }).status === "number") {
    return (error as { status: number }).status < 500;
  }
  const name = (error as Error)?.name;
  return name === "AbortError" || name === "TimeoutError";
}

// Errors caused by browser extensions, ad blockers, old browsers or the network, not by our code.
const NOISE = [
  /^Script error\.?$/i,
  /ResizeObserver loop/i,
  /extension:\/\//i,
  /Failed to fetch|NetworkError|Load failed|network error/i,
  /^Non-Error (promise rejection|thrown)/i,
  /Importing a module script failed|error loading dynamically imported module/i,
];

export function isClientNoise(message: string, stack?: string | null): boolean {
  return (stack ? /extension:\/\//.test(stack) : false) || NOISE.some((re) => re.test(message));
}
