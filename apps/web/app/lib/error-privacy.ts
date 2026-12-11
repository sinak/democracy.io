// Keeping personal details out of error reports. Used on the server (our own
// error_groups table, GitHub issues) and in the browser and the Worker on
// everything sent to Sentry (docs/feedback-loop.md, "Sentry"). Runs in both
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

const QUOTES: Array<[string, string]> = [['"', '"'], ["'", "'"], ["`", "`"], ["“", "”"], ["‘", "’"]];

/**
 * Error text for Sentry: scrubbed, and quoted text with a space in it (which reads
 * like something a person typed, not an identifier like 'map') replaced.
 */
export function scrubErrorText(text: string): string {
  let out = scrub(String(text).slice(0, 4000));
  for (const [open, close] of QUOTES) {
    out = out.replace(new RegExp(`${open}([^${open}${close}\\n]{0,500})${close}`, "g"), (all, inner: string) => (/\s/.test(inner) ? `${open}…${close}` : all));
  }
  return out.slice(0, 2000);
}

const OWN_HOST = /(?:^|\.)democracy\.io$|\.workers\.dev$|^localhost$|^127\.0\.0\.1$/i;

/**
 * A URL with no query string or fragment. Pages on this site become route
 * templates (/u/[handle]); other sites keep only their host and scrubbed path.
 */
export function cleanUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  const relative = raw.startsWith("/") && !raw.startsWith("//");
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

/** A request path or "GET /path" transaction name, with the path as a route template. */
function cleanTransaction(name: string): string {
  const m = /^([A-Z]+ )?(\/\S*)$/.exec(name);
  return m ? `${m[1] ?? ""}${routeTemplate(m[2])}` : scrubErrorText(name);
}

/** CSS selectors from click breadcrumbs, without attribute values (a title or alt text can show anything). */
function cleanSelector(text: string): string {
  return scrub(text.replace(/\[([\w-]+)=(?:"[^"]*"|'[^']*'|[^\]]*)\]/g, (all, name: string) => (name === "type" || name === "name" ? all : `[${name}]`))).slice(0, 500);
}

/**
 * One breadcrumb (a step before the error), or null to drop it. Console output
 * is dropped (it can print anything); requests keep only method, cleaned URL and
 * status; page changes become route templates; anything else keeps no data.
 */
export function sanitizeBreadcrumb(b: Breadcrumb): Breadcrumb | null {
  const category = b.category ?? "";
  if (category === "console") return null;
  const out: Breadcrumb = { type: b.type, category: b.category, level: b.level, timestamp: b.timestamp };
  const data = (b.data ?? {}) as Record<string, unknown>;
  if (category === "fetch" || category === "xhr" || category === "http") {
    const url = cleanUrl(data.url);
    if (url && url.endsWith(SENTRY_TUNNEL_PATH)) return null;
    out.data = { method: typeof data.method === "string" ? data.method : undefined, url, status_code: typeof data.status_code === "number" ? data.status_code : undefined };
    return out;
  }
  if (category === "navigation") {
    out.data = { from: cleanUrl(data.from), to: cleanUrl(data.to) };
    return out;
  }
  if (b.message) out.message = category.startsWith("ui.") ? cleanSelector(b.message) : scrubErrorText(b.message);
  return out;
}

/**
 * Everything Sentry gets about an error, cleaned: no user, no cookies, headers
 * or body, the page as a route template, scrubbed messages and breadcrumbs.
 */
export function sanitizeEvent<E extends Event>(event: E): E {
  delete event.user;
  delete event.server_name;
  if (event.request) {
    const headers = (event.request.headers ?? {}) as Record<string, string>;
    const ua = headers["User-Agent"] ?? headers["user-agent"];
    event.request = { url: cleanUrl(event.request.url), method: event.request.method, ...(ua ? { headers: { "User-Agent": ua } } : {}) };
  }
  if (event.transaction) event.transaction = cleanTransaction(event.transaction);
  if (event.message) event.message = scrubErrorText(event.message);
  if (event.logentry) event.logentry = { message: event.logentry.message ? scrubErrorText(event.logentry.message) : undefined };
  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = scrubErrorText(ex.value);
    for (const frame of ex.stacktrace?.frames ?? []) delete frame.vars;
  }
  if (event.tags) {
    for (const [k, v] of Object.entries(event.tags)) if (typeof v === "string") event.tags[k] = /url|path|route|transaction/i.test(k) ? (cleanUrl(v) ?? "") : scrubErrorText(v);
  }
  delete event.extra;
  if (event.breadcrumbs) event.breadcrumbs = event.breadcrumbs.map(sanitizeBreadcrumb).filter((b): b is Breadcrumb => b !== null);
  return event;
}
