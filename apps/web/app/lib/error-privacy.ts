// Keeping personal details out of error reports. Used on the server (our own
// error_groups table, GitHub issues) and on everything sent to Sentry: in the
// browser before sending, again in the Worker's /api/diag tunnel, and in the
// Worker's own Sentry client (docs/feedback-loop.md, "Sentry"). Runs in both
// places, so nothing here may import a *.server module.
import type { Breadcrumb, Event, ExhaustiveDataCollection } from "@sentry/browser";
import { routeTemplate } from "./route-template";

/**
 * What the Sentry SDKs may collect, in the browser and the Worker: nothing about
 * the person, only the User-Agent header (so Sentry can tell browsers apart).
 * Every key is listed, so an SDK update that adds a new kind of data fails the
 * typecheck until someone decides on it.
 */
export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: { allow: ["user-agent"] }, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
} satisfies ExhaustiveDataCollection;

/** Where the browser sends Sentry reports: through our Worker, so Sentry never sees a visitor's IP address. */
export const SENTRY_TUNNEL_PATH = "/api/diag";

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

// Errors caused by browser extensions, ad blockers, old browsers or the network, not by our code.
export const CLIENT_NOISE = [
  /^Script error\.?$/i,
  /ResizeObserver loop/i,
  /extension:\/\//i,
  /Failed to fetch|NetworkError|Load failed|network error/i,
  /^Non-Error (promise rejection|thrown)/i,
  /Importing a module script failed|error loading dynamically imported module/i,
];

export function isClientNoise(message: string, stack?: string | null): boolean {
  return (stack ? /extension:\/\//.test(stack) : false) || CLIENT_NOISE.some((re) => re.test(message));
}

const OWN_HOST = /(?:^|\.)democracy\.io$|\.workers\.dev$|^localhost$|^127\.0\.0\.1$/i;

/**
 * A URL with no query string or fragment. Pages on this site become route
 * templates (/u/[handle]); other sites keep only their host and scrubbed path.
 * Anything that isn't a URL or a path is scrubbed text.
 */
export function cleanUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  const relative = raw.startsWith("/") && !raw.startsWith("//");
  if (!relative && !/^[a-z][a-z0-9+.-]*:/i.test(raw)) return scrub(raw.split(/[?#]/)[0]).slice(0, 200);
  try {
    const u = new URL(raw, "https://democracy.io");
    if (u.protocol !== "http:" && u.protocol !== "https:") return `${u.protocol}[other]`;
    const own = relative || OWN_HOST.test(u.hostname);
    const path = own ? routeTemplate(u.pathname) : scrub(u.pathname).slice(0, 200);
    return relative ? path : `${u.origin}${path}`;
  } catch {
    return "[other]";
  }
}

/**
 * A script's URL in a stack frame: our own built files keep their name (source
 * maps match them by it), anything else on this site (an inline script on a
 * page) becomes the page's route template. Never a query string.
 */
export function cleanFrameUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  if (!/^https?:\/\//i.test(raw) && !raw.startsWith("/")) return raw.split(/[?#]/)[0].slice(0, 300);
  try {
    const u = new URL(raw, "https://democracy.io");
    const own = raw.startsWith("/") || OWN_HOST.test(u.hostname);
    if (own && /^\/assets\/[\w.-]+\.m?js$/.test(u.pathname)) return raw.startsWith("/") ? u.pathname : `${u.origin}${u.pathname}`;
    return cleanUrl(raw);
  } catch {
    return "[other]";
  }
}

// Capitalised words that are code or ordinary error wording, not names.
const CODE_WORDS = new Set(
  (
    "React Response Request Promise Element Node Document Window Object Array Function Symbol Map Set Date Error Worker Chrome Safari Firefox Android " +
    "Type Range Reference Syntax Network Abort Timeout Invalid Failed Cannot Unexpected Uncaught Unhandled Minified Hydration Script Not No Missing Could " +
    "Can Unable Too Expected Received Value Property Undefined Null True False Maximum Internal Server Client Invariant Warning Text Content Rendered Route " +
    "Loader Action Fetch Load Queue Cron Relay Smarty Cloudflare Sentry Email Delivery Database Table Column Constraint Unique Foreign Key Unknown " +
    "Bad Gateway Service Unavailable Forbidden Unauthorized Found Method Allowed Many Requests The This That An In On At For With Of To By From Is Was " +
    "Must Should Only Already Validation Parse Missing Required Duplicate Header Body Stream Reader Writer Buffer Blob File Url Event Target Storage Local Session Cache"
  ).split(" "),
);

const QUOTES: Array<[string, string]> = [['"', '"'], ["'", "'"], ["`", "`"], ["“", "”"], ["‘", "’"]];

/**
 * Error text for Sentry. Links and our own paths lose query strings and names
 * (route templates); emails, phones, addresses, ZIP codes and IP addresses are
 * replaced; quoted values are kept only when they look like code ('map',
 * 'user.id'); and capitalised words after the first, which read like names or
 * places, become <name> unless they're common error wording.
 */
export function scrubErrorText(text: string): string {
  let out = String(text).slice(0, 4000);
  out = out
    .replace(/\bhttps?:\/\/[^\s"'`<>)\]]+/gi, (u) => cleanFrameUrl(u) ?? "[link]")
    .replace(/(^|[\s(=:,])(\/(?!\/)[^\s"'`<>)\],]*)/g, (_, pre: string, path: string) => pre + (/^\/assets\//.test(path) ? path.split(/[?#]/)[0] : routeTemplate(path)));
  out = scrub(out)
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]")
    .replace(/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, "[ip]");
  for (const [open, close] of QUOTES) {
    out = out.replace(new RegExp(`${open}([^${open}${close}]{0,2000})${close}`, "g"), (all, inner: string) =>
      /^[A-Za-z_$][\w$]{0,40}(?:\.[A-Za-z_$][\w$]{0,40}){0,4}(?:\(\))?$/.test(inner) && !/^[A-Z][a-z]+$/.test(inner) ? all : `${open}…${close}`,
    );
  }
  out = out.replace(/(?<=\S\s+)[A-Z][a-z]+(?:[ -][A-Z][a-z]+)*\b/g, (w) => (w.split(/[ -]/).every((p) => CODE_WORDS.has(p)) ? w : "<name>"));
  return out.slice(0, 2000);
}

/** A click's CSS selector as element names and safe ids only (no classes, attributes, or ids with numbers). */
function cleanSelector(text: string): string {
  return text
    .split(/\s*>\s*/)
    .slice(-4)
    .map((seg) => {
      const tag = /^[a-zA-Z][\w-]{0,20}/.exec(seg)?.[0] ?? "?";
      const id = /#([A-Za-z][\w-]{0,40})/.exec(seg)?.[1];
      return id && !/\d/.test(id) ? `${tag}#${id}` : tag;
    })
    .join(" > ");
}

/**
 * One breadcrumb (a step before the error), or null to drop it. Console output
 * and typing are dropped; requests are kept only when they failed (method,
 * cleaned URL and status); page changes become route templates; clicks keep
 * element names and safe ids; anything else keeps scrubbed text and no data.
 */
export function sanitizeBreadcrumb(b: Breadcrumb): Breadcrumb | null {
  const category = b.category ?? "";
  if (category === "console" || category === "ui.input") return null;
  const out: Breadcrumb = { type: b.type, category: b.category, level: b.level, timestamp: b.timestamp };
  const data = (b.data ?? {}) as Record<string, unknown>;
  if (category === "fetch" || category === "xhr" || category === "http") {
    const url = cleanUrl(data.url);
    const status = typeof data.status_code === "number" ? data.status_code : undefined;
    if ((url && url.endsWith(SENTRY_TUNNEL_PATH)) || (status !== undefined && status < 400)) return null;
    out.data = { method: typeof data.method === "string" ? data.method : undefined, url, status_code: status };
    return out;
  }
  if (category === "navigation") {
    out.data = { from: cleanUrl(data.from), to: cleanUrl(data.to) };
    return out;
  }
  if (b.message) out.message = category.startsWith("ui.") ? cleanSelector(b.message) : scrubErrorText(b.message);
  return out;
}

const KEEP_CONTEXTS: Record<string, string[]> = {
  trace: ["trace_id", "span_id"],
  runtime: ["name", "version"],
  cloud_resource: ["cloud.provider"],
  response: ["status_code"],
  os: ["name", "version"],
  browser: ["name", "version"],
};

/**
 * Everything Sentry gets about an error, cleaned: no user, cookies, headers
 * (but the User-Agent) or body, pages as route templates, scrubbed messages,
 * frames and breadcrumbs, and only a few known contexts (no time zone).
 * Safe to run twice (the browser runs it, then the /api/diag tunnel again).
 */
export function sanitizeEvent<E extends Event>(event: E): E {
  delete event.user;
  delete event.server_name;
  delete event.extra;
  delete event.modules;
  if (event.request) {
    const headers = (event.request.headers ?? {}) as Record<string, string>;
    const ua = headers["User-Agent"] ?? headers["user-agent"];
    event.request = { url: cleanUrl(event.request.url), method: event.request.method, ...(ua ? { headers: { "User-Agent": String(ua).slice(0, 400) } } : {}) };
  }
  if (event.transaction) {
    const m = /^([A-Z]+ )?(\/\S*|https?:\/\/\S+)$/.exec(event.transaction);
    event.transaction = m ? `${m[1] ?? ""}${cleanUrl(m[2]) ?? ""}` : scrubErrorText(event.transaction);
  }
  if (event.message) event.message = scrubErrorText(event.message);
  if (event.logentry) event.logentry = { message: event.logentry.message ? scrubErrorText(event.logentry.message) : undefined };
  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = scrubErrorText(ex.value);
    for (const frame of ex.stacktrace?.frames ?? []) {
      delete frame.vars;
      delete frame.pre_context;
      delete frame.context_line;
      delete frame.post_context;
      if (frame.filename) frame.filename = cleanFrameUrl(frame.filename);
      if (frame.abs_path) frame.abs_path = cleanFrameUrl(frame.abs_path);
    }
  }
  for (const image of (event.debug_meta?.images ?? []) as Array<{ code_file?: string }>) {
    if (image.code_file) image.code_file = cleanFrameUrl(image.code_file);
  }
  if (event.tags) {
    for (const [k, v] of Object.entries(event.tags)) {
      if (typeof v === "string") event.tags[k] = /url|path|route|page|transaction/i.test(k) ? (cleanUrl(v) ?? "") : scrubErrorText(v);
    }
  }
  if (event.contexts) {
    const kept: Record<string, Record<string, unknown>> = {};
    for (const [name, keys] of Object.entries(KEEP_CONTEXTS)) {
      const ctx = event.contexts[name] as Record<string, unknown> | undefined;
      if (!ctx) continue;
      const picked = Object.fromEntries(keys.filter((k) => ctx[k] !== undefined && typeof ctx[k] !== "object").map((k) => [k, ctx[k]]));
      if (Object.keys(picked).length) kept[name] = picked;
    }
    event.contexts = kept as E["contexts"];
  }
  if (event.breadcrumbs) event.breadcrumbs = event.breadcrumbs.map(sanitizeBreadcrumb).filter((b): b is Breadcrumb => b !== null);
  return event;
}
