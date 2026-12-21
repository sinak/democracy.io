// Keeping personal details out of error reports. scrub() is for our own
// error_groups table and GitHub issues. The rest is for everything sent to
// Sentry: in the browser before sending, again in the Worker's /api/diag
// tunnel, and in the Worker's own Sentry client (docs/feedback-loop.md,
// "Sentry"). Runs in both places, so nothing here may import a *.server module.
// Only the lazily loaded Sentry chunk and the server import it.
import type { Breadcrumb, Event, ExhaustiveDataCollection } from "@sentry/browser";
import { routeTemplate } from "./route-template";
export { CLIENT_NOISE, isClientNoise } from "./client-noise";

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

// This site's own hosts, exactly: democracy.io and its subdomains, the production and staging
// Workers (with their preview prefixes) and local development.
const OWN_HOST = /^(?:[a-z0-9-]{1,30}\.)?democracy\.io$|^(?:(?:pr-\d{1,5}|[0-9a-f]{8})-)?democracy-io(?:-staging)?\.waveform\.workers\.dev$|^localhost$|^127\.0\.0\.1$/i;
// The other hosts our code calls, exactly. Any other host becomes [external]: a host name can name a person.
const KNOWN_EXTERNAL = new Set(["us-street.api.smarty.com", "geocoding.geo.census.gov", "autocomplete.search.hereapi.com", "openrouter.ai", "api.github.com", "github.com", "theunitedstates.io"]);

// Files our build makes (Vite names end in an 8-character hash), by the path the browser loads
// them from or the module name the Worker reports. Kept as they are, so source maps match them.
const BUILD_FILE = /^\/?(?:index\.js|embed\.js|voice-worklet\.js|assets\/[\w.-]{1,80}-[\w-]{8}\.m?js)$/;

/**
 * A URL with no query string or fragment. Pages on this site become route
 * templates (/u/[handle]); the services we call keep only their host; any
 * other site is [external]. Other schemes keep just the scheme. Anything that
 * isn't a URL or a path: [other].
 */
export function cleanUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  if (raw === "[other]" || raw === "[external]" || raw === "[signed-in]") return raw;
  const relative = raw.startsWith("/") && !raw.startsWith("//");
  if (!relative && !/^[a-z][a-z0-9+.-]{0,20}:/i.test(raw)) return "[other]";
  try {
    const u = new URL(raw.slice(0, 4000), "https://democracy.io");
    if (u.protocol !== "http:" && u.protocol !== "https:") return `${u.protocol}[other]`;
    if (relative) return routeTemplate(u.pathname);
    if (u.port) return "[external]";
    if (OWN_HOST.test(u.hostname)) {
      const path = routeTemplate(u.pathname);
      return `${u.origin}${path.startsWith("/") ? path : `/${path}`}`;
    }
    return KNOWN_EXTERNAL.has(u.hostname.toLowerCase()) ? u.origin : "[external]";
  } catch {
    return "[other]";
  }
}

/**
 * A script's name in a stack frame: our own built files keep their name (source
 * maps match them by it), and so do runtime modules (node:…, cloudflare:…);
 * anything else is cleaned like a URL ([external], a route template, or just
 * the scheme for file:, blob: and the like).
 */
export function cleanFrameUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  if (raw === "<anonymous>" || raw === "native" || raw === "[native code]" || raw === "[other]" || raw === "[external]") return raw;
  if (/^(?:node|cloudflare):[\w/.-]{1,100}$/.test(raw)) return raw;
  if (BUILD_FILE.test(raw)) return raw;
  if (/^https?:\/\//i.test(raw) || (raw.startsWith("/") && !raw.startsWith("//"))) {
    try {
      const u = new URL(raw.slice(0, 4000), "https://democracy.io");
      const own = raw.startsWith("/") || OWN_HOST.test(u.hostname);
      if (own && !u.port && BUILD_FILE.test(u.pathname)) return raw.startsWith("/") ? u.pathname : `${u.origin}${u.pathname}`;
    } catch {
      return "[other]";
    }
    return cleanUrl(raw);
  }
  const scheme = /^([a-z][a-z0-9+.-]{0,20}):/i.exec(raw)?.[1];
  return scheme ? `${scheme.toLowerCase()}:[other]` : "[other]";
}

// Error messages Sentry may see: the common ones from browsers, React, the Workers runtime and our
// own tests. Each keeps only its fixed wording, plus the code name it mentions where it has one.
// Any other message is withheld: messages can quote what someone typed, and no word list can tell
// letter text apart from error wording. Our own error_groups table (admin/feedback) keeps a
// scrubbed copy of every message, so nothing is lost for debugging.
const IDENT = String.raw`(?:[A-Za-z_$][\w$]{0,40}|\[name\])(?:\??\.(?:[A-Za-z_$][\w$]{0,40}|\[name\])){0,4}`;
const TEMPLATES: Array<[RegExp, (m: RegExpExecArray) => string]> = [
  [new RegExp(String.raw`^Cannot (read|set) propert(?:y|ies) of (undefined|null) \((reading|setting) '(${IDENT})'\)`), (m) => `Cannot ${m[1]} properties of ${m[2]} (${m[3]} '${codeName(m[4])}')`],
  [new RegExp(String.raw`^Cannot read property '(${IDENT})' of (undefined|null)`), (m) => `Cannot read property '${codeName(m[1])}' of ${m[2]}`],
  [new RegExp(String.raw`^(undefined|null) is not an object \(evaluating '(${IDENT})'\)`), (m) => `${m[1]} is not an object (evaluating '${codeName(m[2])}')`],
  [new RegExp(String.raw`^(${IDENT}) is not (a function|defined|iterable|a constructor|an object)\b`), (m) => `${codeName(m[1])} is not ${m[2]}`],
  [new RegExp(String.raw`^(${IDENT}) (is undefined|is null|has no properties)$`), (m) => `${codeName(m[1])} ${m[2]}`],
  [new RegExp(String.raw`^Can't find variable: (${IDENT})$`), (m) => `Can't find variable: ${codeName(m[1])}`],
  [/^Minified React error #(\d{1,4})\b/, (m) => `Minified React error #${m[1]}`],
  [/^Sentry test from \/admin\/feedback \((Worker|browser), ([0-9a-f]{6})\)$/, (m) => m[0]],
];
const FIXED_PREFIXES = [
  "Maximum call stack size exceeded", "Load failed", "Failed to fetch dynamically imported module", "Failed to fetch", "fetch failed",
  "Network request failed", "NetworkError when attempting to fetch resource", "Network connection lost", "The network connection was lost",
  "The operation was aborted", "The user aborted a request", "signal is aborted without reason", "This operation was aborted",
  "Illegal invocation", "Assignment to constant variable", "Too many re-renders", "Hydration failed", "There was an error while hydrating",
  "Text content does not match server-rendered HTML", "Invalid hook call", "Rendered more hooks than", "Rendered fewer hooks than expected",
  "Unexpected end of JSON input", "Unexpected token", "JSON.parse: unexpected", "Unexpected Server Error", "Importing a module script failed",
  "error loading dynamically imported module", "ResizeObserver loop", "Script error", "out of memory", "Out of memory", "Permission denied",
  "The request is not allowed by the user agent", "Too many subrequests", "The script will never generate a response",
  "Worker exceeded CPU time limit", "Failed to load", "Unable to preload CSS", "No transcription backend", "Request timed out", "timeout",
  "Invalid URL", "Invalid time value", "Invalid Date", "Invalid array length", "The object can not be cloned", "Body is unusable",
  "Body has already been used", "Response body object should not be disturbed or locked", "D1_ERROR", "D1_EXEC_ERROR", "SQLITE_BUSY",
];

/**
 * An error message as Sentry may see it: one of the known messages above in
 * its fixed wording, or "[message withheld]". Also used for logentries.
 */
/** A code name from a message, with any capitalised part (which could be a name someone typed, used as a key) replaced. */
function codeName(name: string): string {
  return name.replace(/(^|\.|\?\.)([A-Z][\w$]*)/g, (_, dot: string) => `${dot}[name]`);
}

export function safeErrorMessage(text: unknown): string {
  if (typeof text !== "string" || !text) return "[message withheld]";
  const t = text.slice(0, 500).trim();
  for (const [re, keep] of TEMPLATES) {
    const m = re.exec(t);
    if (m) return keep(m);
  }
  const prefix = FIXED_PREFIXES.find((p) => t.startsWith(p));
  return prefix ?? "[message withheld]";
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
/** A string that matches `re` and is at most `max` long, or undefined. */
const pick = (v: unknown, re: RegExp, max = 100): string | undefined => (typeof v === "string" && v.length <= max && re.test(v) ? v : undefined);
const int = (v: unknown, max = 1e9): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const LEVELS = new Set(["fatal", "error", "warning", "log", "info", "debug"]);
const level = (v: unknown) => (typeof v === "string" && LEVELS.has(v) ? (v as Breadcrumb["level"]) : undefined);
const NAME = /^[\w.:-]+$/;
/** Drops keys whose value is undefined, so the result stays the same when cleaned again. */
function compact<T extends Obj>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

/**
 * One breadcrumb (a step before the error), or null to drop it. Only two kinds
 * are kept: requests that failed (method, cleaned URL and status) and page
 * changes (route templates), neither showing pages behind sign-in. Console output, clicks and typing (a button's
 * label can hold someone's text) and anything else are dropped.
 */
// Pages only a signed-in person (or an admin) sees. Steps there would show what someone did in
// their account, so requests to them are dropped and page changes say only "[signed-in]".
const SIGNED_IN = /^(?:https?:\/\/[^/]+)?\/(?:account|admin|welcome|campaigns\/new|c\/\[campaign\]\/(?:edit|stats)|auth)(?:[/.]|$)/;
const signedIn = (url: string | undefined) => (url && SIGNED_IN.test(url) ? "[signed-in]" : url);

export function sanitizeBreadcrumb(b: Breadcrumb | unknown): Breadcrumb | null {
  if (!isObj(b)) return null;
  const category = pick(b.category, NAME, 40) ?? "";
  const out: Breadcrumb = compact({ type: pick(b.type, NAME, 40), category, level: level(b.level), timestamp: num(b.timestamp) });
  const data = isObj(b.data) ? b.data : {};
  if (category === "fetch" || category === "xhr" || category === "http") {
    const url = cleanUrl(data.url);
    const status = int(data.status_code, 999);
    if ((url && url.endsWith(SENTRY_TUNNEL_PATH)) || (status !== undefined && status < 400) || signedIn(url) !== url) return null;
    out.data = compact({ method: pick(data.method, /^[A-Z]{3,7}$/), url, status_code: status });
    return out;
  }
  if (category === "navigation") {
    out.data = compact({ from: signedIn(cleanUrl(data.from)), to: signedIn(cleanUrl(data.to)) });
    return out;
  }
  return null;
}

/** Browser and OS names and versions, worked out from a User-Agent, which itself is never sent. */
export function userAgentContexts(ua: string): { browser?: Obj; os?: Obj } {
  const browsers: Array<[RegExp, string]> = [
    [/Edg(?:e|A|iOS)?\/(\d{1,4})/, "Edge"],
    [/OPR\/(\d{1,4})/, "Opera"],
    [/SamsungBrowser\/(\d{1,4})/, "Samsung Internet"],
    [/(?:Firefox|FxiOS)\/(\d{1,4})/, "Firefox"],
    [/(?:Chrome|CriOS)\/(\d{1,4})/, "Chrome"],
    [/Version\/(\d{1,4}(?:\.\d{1,4})?) [^]{0,200}Safari\//, "Safari"],
  ];
  const oses: Array<[RegExp, string]> = [
    [/Windows NT (\d{1,3}\.\d{1,3})/, "Windows"],
    [/(?:iPhone|iPad|iPod)[^)]{0,100} OS (\d{1,3})(?:_(\d{1,3}))?/, "iOS"],
    [/Android (\d{1,3}(?:\.\d{1,3})?)/, "Android"],
    [/CrOS/, "Chrome OS"],
    [/Mac OS X (\d{1,3})[._](\d{1,3})/, "Mac OS X"],
    [/Linux/, "Linux"],
  ];
  const out: { browser?: Obj; os?: Obj } = {};
  for (const [re, name] of browsers) {
    const m = re.exec(ua);
    if (m) {
      out.browser = { name, version: m[1] };
      break;
    }
  }
  for (const [re, name] of oses) {
    const m = re.exec(ua);
    if (m) {
      out.os = compact({ name, version: m[1] ? (m[2] ? `${m[1]}.${m[2]}` : m[1]) : undefined });
      break;
    }
  }
  return out;
}

const VERSION = /^\d{1,4}(?:\.\d{1,6}){0,3}$/;
const BROWSERS = /^(?:Chrome|Chrome Mobile|Chrome Mobile iOS|Firefox|Firefox Mobile|Firefox iOS|Safari|Mobile Safari|Edge|Opera|Samsung Internet|Brave|Vivaldi|Yandex Browser|UC Browser|DuckDuckGo|Chrome Mobile WebView|WebKit)$/;
const OSES = /^(?:Windows|iOS|iPadOS|Android|Chrome OS|ChromeOS|Mac OS X|macOS|Linux|Ubuntu|Fedora)$/;
const KEEP_CONTEXTS: Record<string, Record<string, RegExp>> = {
  trace: { trace_id: /^[0-9a-f]{32}$/, span_id: /^[0-9a-f]{16}$/ },
  runtime: { name: /^(?:cloudflare|workerd|node|v8|browser)$/i, version: VERSION },
  cloud_resource: { "cloud.provider": /^cloudflare$/ },
  os: { name: OSES, version: VERSION },
  browser: { name: BROWSERS, version: VERSION },
};
// Tags our own code sets, with values our code chooses (route and page are cleaned like URLs).
const KEEP_TAGS: Record<string, RegExp | "url"> = {
  source: /^[a-z][a-z-]{0,30}$/,
  step: /^[A-Za-z][\w-]{0,40}$/,
  cron: /^[\d*/, -]{1,40}$/,
  route: "url",
  page: "url",
};
// Exception types: JavaScript's own, the platform's (DOMException names) and ours.
const EXCEPTION_TYPE = /^(?:[A-Z][A-Za-z]{0,40}(?:Error|Exception)|Error|DOMException|ChunkLoadError|AbortError|TimeoutError)$/;

function cleanFrame(f: unknown): Obj | null {
  if (!isObj(f)) return null;
  // No function names (source maps recover them from the position) and nothing else from the frame.
  return compact({
    filename: cleanFrameUrl(f.filename),
    abs_path: cleanFrameUrl(f.abs_path),
    lineno: int(f.lineno),
    colno: int(f.colno),
    in_app: typeof f.in_app === "boolean" ? f.in_app : undefined,
  });
}

function cleanException(ex: unknown): Obj | null {
  if (!isObj(ex)) return null;
  const mech = isObj(ex.mechanism) ? ex.mechanism : null;
  const frames = isObj(ex.stacktrace) && Array.isArray(ex.stacktrace.frames) ? ex.stacktrace.frames.slice(-100).map(cleanFrame).filter((f): f is Obj => f !== null) : null;
  return compact({
    type: pick(ex.type, EXCEPTION_TYPE, 60) ?? (ex.type === undefined ? undefined : "Error"),
    value: ex.value === undefined ? undefined : safeErrorMessage(ex.value),
    mechanism: mech
      ? compact({
          type: pick(mech.type, /^[a-z][\w.]{0,40}$/),
          handled: typeof mech.handled === "boolean" ? mech.handled : undefined,
          synthetic: typeof mech.synthetic === "boolean" ? mech.synthetic : undefined,
          source: pick(mech.source, /^(?:cause|errors\[\d{1,3}\])$/),
          exception_id: int(mech.exception_id, 1000),
          parent_id: int(mech.parent_id, 1000),
          is_exception_group: typeof mech.is_exception_group === "boolean" ? mech.is_exception_group : undefined,
        })
      : undefined,
    stacktrace: frames ? { frames } : undefined,
  });
}

/**
 * Everything Sentry gets about an error, rebuilt from a strict list of fields:
 * exception types, known messages only (safeErrorMessage), frames with only
 * file and position, the page as a route template, browser and OS names (never
 * the User-Agent), a few known contexts and tags, and failed-request and
 * page-change steps. Anything else (user, headers, threads, spans, extra data,
 * fingerprints) is left out. Never throws on malformed input, and cleaning
 * twice gives the same result.
 */
export function sanitizeEvent<E extends Event>(input: E): E {
  const e: Obj = isObj(input) ? input : {};
  const out: Obj = {};
  out.event_id = pick(e.event_id, /^[0-9a-f]{32}$/i);
  out.timestamp = num(e.timestamp);
  out.platform = pick(e.platform, /^[a-z]{1,20}$/);
  out.level = level(e.level);
  out.environment = pick(e.environment, /^[a-z][\w-]{0,30}$/);
  out.release = pick(e.release, /^[0-9a-f]{7,40}$/);
  if (isObj(e.sdk)) out.sdk = compact({ name: pick(e.sdk.name, /^sentry\.javascript\.(?:browser|cloudflare)$/), version: pick(e.sdk.version, /^\d{1,3}\.\d{1,3}\.\d{1,3}$/) });
  if (typeof e.transaction === "string") {
    const m = /^([A-Z]{3,7} )?(\/\S{0,2000}|https?:\/\/\S{1,2000})$/.exec(e.transaction);
    if (m) out.transaction = `${m[1] ?? ""}${cleanUrl(m[2]) ?? ""}`;
  }
  if (e.message !== undefined) out.message = safeErrorMessage(e.message);
  if (isObj(e.logentry)) out.logentry = { message: safeErrorMessage(e.logentry.message) };
  if (isObj(e.exception) && Array.isArray(e.exception.values)) {
    out.exception = { values: e.exception.values.slice(-10).map(cleanException).filter((x): x is Obj => x !== null) };
  }
  if (isObj(e.debug_meta) && Array.isArray(e.debug_meta.images)) {
    const images = e.debug_meta.images
      .slice(0, 50)
      .filter(isObj)
      .map((i) => compact({ type: pick(i.type, /^sourcemap$/), code_file: cleanFrameUrl(i.code_file), debug_id: pick(i.debug_id, /^[0-9a-f-]{32,40}$/i, 40) }))
      .filter((i) => i.type && i.code_file && i.debug_id);
    if (images.length) out.debug_meta = { images };
  }
  if (isObj(e.tags)) {
    const tags: Obj = {};
    for (const [k, v] of Object.entries(e.tags)) {
      const rule = KEEP_TAGS[k];
      if (!rule || typeof v !== "string") continue;
      const value = rule === "url" ? cleanUrl(v) : pick(v, rule, 60);
      if (value) tags[k] = value;
    }
    if (Object.keys(tags).length) out.tags = tags;
  }
  const contexts: Record<string, Obj> = {};
  const given = isObj(e.contexts) ? e.contexts : {};
  for (const [name, keys] of Object.entries(KEEP_CONTEXTS)) {
    const ctx = given[name];
    if (!isObj(ctx)) continue;
    const picked = compact(Object.fromEntries(Object.entries(keys).map(([k, re]) => [k, pick(ctx[k], re, 60)])));
    if (Object.keys(picked).length) contexts[name] = picked;
  }
  const status = isObj(given.response) ? int(given.response.status_code, 999) : undefined;
  if (status !== undefined) contexts.response = { status_code: status };
  if (isObj(e.request)) {
    const headers = isObj(e.request.headers) ? e.request.headers : {};
    const ua = headers["User-Agent"] ?? headers["user-agent"];
    if (typeof ua === "string") {
      const fromUa = userAgentContexts(ua.slice(0, 1000));
      if (fromUa.browser && !contexts.browser) contexts.browser = fromUa.browser;
      if (fromUa.os && !contexts.os) contexts.os = fromUa.os;
    }
    out.request = compact({ url: cleanUrl(e.request.url), method: pick(e.request.method, /^[A-Z]{3,7}$/) });
  }
  if (Object.keys(contexts).length) out.contexts = contexts;
  const crumbs = Array.isArray(e.breadcrumbs) ? e.breadcrumbs : isObj(e.breadcrumbs) && Array.isArray(e.breadcrumbs.values) ? e.breadcrumbs.values : null;
  if (crumbs) out.breadcrumbs = crumbs.slice(-30).map(sanitizeBreadcrumb).filter((b): b is Breadcrumb => b !== null);
  return compact(out) as E;
}
