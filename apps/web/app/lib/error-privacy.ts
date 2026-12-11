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

// Files our build makes, by the path they're served from (browser) or the module name the Worker
// reports (index.js and its chunks). Kept as they are, so Sentry can match them to their source maps.
const BUILD_FILE = /^\/?(?:index\.js|embed\.js|voice-worklet\.js|assets\/[\w.-]{1,120}\.m?js)$/;

/**
 * A URL with no query string or fragment. Pages on this site become route
 * templates (/u/[handle]); other sites keep only their host, and only when no
 * part of it has a digit (a host can carry an IP or an encoded value). Other
 * schemes keep just the scheme. Anything that isn't a URL or a path: [other].
 */
export function cleanUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  if (raw === "[other]" || raw === "[external]") return raw;
  const relative = raw.startsWith("/") && !raw.startsWith("//");
  if (!relative && !/^[a-z][a-z0-9+.-]{0,20}:/i.test(raw)) return "[other]";
  try {
    const u = new URL(raw, "https://democracy.io");
    if (u.protocol !== "http:" && u.protocol !== "https:") return `${u.protocol}[other]`;
    if (relative) return routeTemplate(u.pathname);
    if (OWN_HOST.test(u.hostname)) return `${u.origin}${routeTemplate(u.pathname)}`;
    return /\d/.test(u.hostname) || u.port ? "[external]" : u.origin;
  } catch {
    return "[other]";
  }
}

/**
 * A script's name in a stack frame. Our own built files keep their name (source
 * maps match them by it); other pages on this site (an inline script) become
 * route templates; other sites become their host; file:, blob:, eval and other
 * schemes keep only the scheme (a local file path names the computer's user).
 */
export function cleanFrameUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  if (raw === "<anonymous>" || raw === "native" || raw === "[native code]" || raw === "[other]" || raw === "[external]") return raw;
  if (/^(?:node|cloudflare):[\w/.-]{1,100}$/.test(raw)) return raw;
  if (BUILD_FILE.test(raw)) return raw;
  if (/^https?:\/\//i.test(raw) || (raw.startsWith("/") && !raw.startsWith("//"))) {
    try {
      const u = new URL(raw, "https://democracy.io");
      const own = raw.startsWith("/") || OWN_HOST.test(u.hostname);
      if (own && BUILD_FILE.test(u.pathname)) return raw.startsWith("/") ? u.pathname : `${u.origin}${u.pathname}`;
    } catch {
      return "[other]";
    }
    return cleanUrl(raw);
  }
  const scheme = /^([a-z][a-z0-9+.-]{0,20}):/i.exec(raw)?.[1];
  return scheme ? `${scheme.toLowerCase()}:[other]` : "[other]";
}

// Capitalised words that are code or ordinary error wording, not names. Any other capitalised
// word (a name, a place, a street) becomes <name>.
const CODE_WORDS = new Set(
  (
    "React Response Request Promise Element Node Document Window Object Array Function Symbol Map Set Date Error Errors Worker Chrome Safari Firefox Android " +
    "Type Range Reference Syntax Network Abort Aborted Timeout Invalid Failed Failure Cannot Unexpected Uncaught Unhandled Minified Hydration Hydrating Script Not No Missing Could " +
    "Can Unable Too Expected Received Value Property Undefined Null True False Maximum Internal Server Client Invariant Warning Text Content Rendered Render Rendering Route " +
    "Loader Action Fetch Fetching Load Loading Queue Cron Relay Smarty Cloudflare Sentry Email Delivery Database Table Column Constraint Unique Foreign Key Unknown " +
    "Bad Gateway Service Unavailable Forbidden Unauthorized Found Method Allowed Many Requests The This That An In On At For With Of To By From Is Was " +
    "Must Should Only Already Validation Parse Required Duplicate Header Body Stream Reader Writer Buffer Blob File Url Event Target Storage Local Session Cache " +
    "Something Went Wrong Try Again Later Please Our Your We You It Its Has Have Had Been Are Be Did Does Do Will Would If When While After Before Because But And Or " +
    "Use Using Get Post Put Delete Patch Head Options Access Denied Permission Permissions Connection Refused Reset Closed Open Out Memory Quota Exceeded Limit Rate " +
    "Retry Attempt Large Empty Ready Done Exception Status Code Message Name Result Data Form Field Input Output Button Link Page Path Query Token Cookie Sign User " +
    "Admin Campaign Topic Letter Send Sent Member Legislator Senate House Congress Representative Senator Address Zip Phone Voice Audio Recording Media Device " +
    "Operation Illegal Invocation Assignment Constant Variable Stack Call Size Visit Full Matching Param Count Suspense Boundary Component Hook State Effect Context " +
    "Provider Mismatch Attribute Child Children Parent Root Module Import Imported Export Default Chunk Dynamic Dynamically Time Timed Number String Boolean Integer " +
    "Security Origin Cross Frame Navigation History Location Navigator Clipboard Notification Speech Recognition Microphone Transaction Version Upgrade Id Ids Js Css Html Json"
  ).split(" "),
);

const QUOTES: Array<[string, string]> = [['"', '"'], ["'", "'"], ["`", "`"], ["“", "”"], ["‘", "’"]];

// An IPv6 address, full or shortened (fe80::1, ::1, 2601:647:4100::1234), maybe ending in IPv4.
const IPV6_CANDIDATE = /(?<![\w:.])(?:[0-9a-f]{0,4}:){2,7}(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]{1,4})?(?![\w:.])/gi;

/**
 * Error text for Sentry. Links and our own paths lose query strings and names
 * (route templates); emails, phones, addresses, ZIP codes and IP addresses are
 * replaced; quoted values are kept only when they look like code ('map',
 * 'user.id'); and capitalised words, which read like names or places, become
 * <name> unless they're common error wording. Lowercase free text can't be told
 * apart from code wording, so messages are also kept short.
 */
export function scrubErrorText(text: string): string {
  let out = String(text).slice(0, 4000);
  out = out
    .replace(/\bhttps?:\/\/[^\s"'`<>)\]]+/gi, (u) => cleanFrameUrl(u) ?? "[link]")
    .replace(/\b(?:file|blob|data|chrome-extension|moz-extension|webkit-masked-url):[^\s"'`<>)\]]*/gi, (u) => `${u.split(":")[0].toLowerCase()}:[other]`)
    .replace(/(^|[\s(=:,])(\/(?!\/)[^\s"'`<>)\],]*)/g, (_, pre: string, path: string) => pre + (BUILD_FILE.test(path.split(/[?#:]/)[0]) ? path.split(/[?#]/)[0] : routeTemplate(path)));
  out = out.replace(IPV6_CANDIDATE, (m) => (m.includes("::") && /[0-9a-f]/i.test(m)) || (m.match(/:/g) ?? []).length >= 5 ? "[ip]" : m);
  out = scrub(out).replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]");
  for (const [open, close] of QUOTES) {
    out = out.replace(new RegExp(`${open}([^${open}${close}]{0,2000})${close}`, "g"), (all, inner: string) =>
      /^[A-Za-z_$][\w$]{0,40}(?:\.[A-Za-z_$][\w$]{0,40}){0,4}(?:\(\))?$/.test(inner) && !/^[A-Z][a-z]+$/.test(inner) ? all : `${open}…${close}`,
    );
  }
  // Runs of capitalised words ("Jane Doe", "New York") go as one, wherever they are.
  out = out.replace(/\b[A-Z][a-z]+(?:[ -][A-Z][a-z]+)*\b/g, (w) => (w.split(/[ -]/).every((p) => CODE_WORDS.has(p)) ? w : "<name>"));
  return out.slice(0, 1000);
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
 * One breadcrumb (a step before the error), or null to drop it. Console output
 * and typing are dropped; requests are kept only when they failed (method,
 * cleaned URL and status); page changes become route templates; clicks keep
 * element names and safe ids; anything else keeps scrubbed text and no data.
 */
export function sanitizeBreadcrumb(b: Breadcrumb | unknown): Breadcrumb | null {
  if (!isObj(b)) return null;
  const category = pick(b.category, NAME, 40) ?? "";
  if (category === "console" || category === "ui.input") return null;
  const out: Breadcrumb = compact({ type: pick(b.type, NAME, 40), category: category || undefined, level: level(b.level), timestamp: num(b.timestamp) });
  const data = isObj(b.data) ? b.data : {};
  if (category === "fetch" || category === "xhr" || category === "http") {
    const url = cleanUrl(data.url);
    const status = int(data.status_code, 999);
    if ((url && url.endsWith(SENTRY_TUNNEL_PATH)) || (status !== undefined && status < 400)) return null;
    out.data = compact({ method: pick(data.method, /^[A-Z]{3,7}$/), url, status_code: status });
    return out;
  }
  if (category === "navigation") {
    out.data = compact({ from: cleanUrl(data.from), to: cleanUrl(data.to) });
    return out;
  }
  if (typeof b.message === "string" && b.message) out.message = category.startsWith("ui.") ? cleanSelector(b.message) : scrubErrorText(b.message);
  return out;
}

/** Browser and OS names and versions, worked out from a User-Agent, which itself is never sent. */
export function userAgentContexts(ua: string): { browser?: Obj; os?: Obj } {
  const browsers: Array<[RegExp, string]> = [
    [/Edg(?:e|A|iOS)?\/(\d+)/, "Edge"],
    [/OPR\/(\d+)/, "Opera"],
    [/SamsungBrowser\/(\d+)/, "Samsung Internet"],
    [/(?:Firefox|FxiOS)\/(\d+)/, "Firefox"],
    [/(?:Chrome|CriOS)\/(\d+)/, "Chrome"],
    [/Version\/(\d+(?:\.\d+)?).*Safari\//, "Safari"],
  ];
  const oses: Array<[RegExp, string]> = [
    [/Windows NT (\d+\.\d+)/, "Windows"],
    [/(?:iPhone|iPad|iPod).*? OS (\d+)(?:_(\d+))?/, "iOS"],
    [/Android (\d+(?:\.\d+)?)/, "Android"],
    [/CrOS/, "Chrome OS"],
    [/Mac OS X (\d+)[._](\d+)/, "Mac OS X"],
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

const SAFE_TEXT = /^[\w .()+-]+$/;
const KEEP_CONTEXTS: Record<string, Record<string, RegExp>> = {
  trace: { trace_id: /^[0-9a-f]{32}$/, span_id: /^[0-9a-f]{16}$/ },
  runtime: { name: SAFE_TEXT, version: SAFE_TEXT },
  cloud_resource: { "cloud.provider": SAFE_TEXT },
  os: { name: SAFE_TEXT, version: SAFE_TEXT },
  browser: { name: SAFE_TEXT, version: SAFE_TEXT },
};
const KEEP_TAGS = new Set(["source", "route", "page", "step", "cron"]);

function cleanFrame(f: unknown): Obj | null {
  if (!isObj(f)) return null;
  return compact({
    filename: cleanFrameUrl(f.filename),
    abs_path: cleanFrameUrl(f.abs_path),
    function: pick(f.function, /^[\w$.<>[\]\s/:#@-]+$/, 200),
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
    type: pick(ex.type, /^[\w$.:-]+$/),
    value: typeof ex.value === "string" ? scrubErrorText(ex.value) : undefined,
    mechanism: mech
      ? compact({
          type: pick(mech.type, NAME, 60),
          handled: typeof mech.handled === "boolean" ? mech.handled : undefined,
          synthetic: typeof mech.synthetic === "boolean" ? mech.synthetic : undefined,
          source: pick(mech.source, /^[\w.[\]]+$/, 60),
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
 * scrubbed messages and exceptions, frames with only file, function and
 * position, the page as a route template, browser and OS names (never the
 * User-Agent), a few known contexts and tags, and cleaned breadcrumbs. Anything
 * else (user, headers, threads, spans, extra data, fingerprints) is left out.
 * Never throws on malformed input, and cleaning twice gives the same result.
 */
export function sanitizeEvent<E extends Event>(input: E): E {
  const e: Obj = isObj(input) ? input : {};
  const out: Obj = {};
  out.event_id = pick(e.event_id, /^[0-9a-f]{32}$/i);
  out.timestamp = num(e.timestamp);
  out.platform = pick(e.platform, /^[a-z]{1,20}$/);
  out.level = level(e.level);
  out.environment = pick(e.environment, /^[\w.@+:/-]+$/);
  out.release = pick(e.release, /^[\w.@+:/-]+$/);
  if (isObj(e.sdk)) out.sdk = compact({ name: pick(e.sdk.name, /^[\w.:/-]+$/), version: pick(e.sdk.version, /^[\w.+-]+$/, 40) });
  if (typeof e.transaction === "string") {
    const m = /^([A-Z]{3,7} )?(\/\S*|https?:\/\/\S+)$/.exec(e.transaction);
    out.transaction = m ? `${m[1] ?? ""}${cleanUrl(m[2]) ?? ""}` : scrubErrorText(e.transaction);
  }
  if (typeof e.message === "string") out.message = scrubErrorText(e.message);
  if (isObj(e.logentry) && typeof e.logentry.message === "string") out.logentry = { message: scrubErrorText(e.logentry.message) };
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
      if (KEEP_TAGS.has(k) && typeof v === "string") tags[k] = k === "route" || k === "page" ? (cleanUrl(v) ?? "") : scrubErrorText(v).slice(0, 100);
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
