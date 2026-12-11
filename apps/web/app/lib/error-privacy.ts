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

// This site's own hosts, exactly: democracy.io and its subdomains, the production and staging
// Workers (with their preview prefixes) and local development.
const OWN_HOST = /^(?:[a-z0-9-]+\.)?democracy\.io$|^(?:(?:pr-\d{1,5}|[0-9a-f]{8})-)?democracy-io(?:-staging)?\.waveform\.workers\.dev$|^localhost$|^127\.0\.0\.1$/i;
// Services our code calls. Any other host becomes [external]: a host name can name a person.
const KNOWN_EXTERNAL = /(?:^|\.)(?:smarty\.com|hereapi\.com|openrouter\.ai|github\.com|githubusercontent\.com|theunitedstates\.io|sentry\.io|cloudflare\.com|cloudflareinsights\.com|googleapis\.com|gstatic\.com)$/i;

// Files our build makes, by the path they're served from (browser) or the module name the Worker
// reports (index.js and its chunks). Kept as they are, so Sentry can match them to their source maps.
const BUILD_FILE = /^\/?(?:index\.js|embed\.js|voice-worklet\.js|assets\/[\w.-]{1,120}\.m?js)$/;

/**
 * A URL with no query string or fragment. Pages on this site become route
 * templates (/u/[handle]); services we call keep only their host; any other
 * site is [external] (a host name can name a person or carry an IP). Other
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
    if (u.hostname.startsWith("[") || u.port) return "[external]";
    if (OWN_HOST.test(u.hostname)) return `${u.origin}${routeTemplate(u.pathname)}`;
    return KNOWN_EXTERNAL.test(u.hostname) ? u.origin : "[external]";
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

// Words that make up error messages (engines', React's, the platform's and our own). Any other
// word is replaced with "…": a message can quote what someone typed, and lowercase letter text
// can't be told apart from error wording any other way. Placeholders, numbers and code-like
// tokens (x.foo, useEffect, TypeError, 'map') are kept too.
const VOCAB = new Set(
  (
    "a an the of to in on at by for with from into onto as is are was were be been being has have had do does did not no nor can cannot could would should must may might will " +
    "can't couldn't won't wouldn't shouldn't isn't aren't wasn't weren't doesn't don't didn't hasn't haven't it's its it this that these those which what when where while " +
    "after before because but and or if then else than so only also already still yet just more less most any all each every some none other another same such own new old " +
    "first last next previous here there out over under up down off via per without within between through during until once again later now never always too very " +
    "error errors exception failed failure fail fails cannot unexpected uncaught unhandled invalid missing required unknown undefined null true false nan infinity " +
    "read reading write writing set setting get getting properties property value values object objects array arrays function functions method methods class instance " +
    "constructor callable iterable defined declared initialization initialize initialized assign assignment constant variable reference type range syntax token tokens " +
    "end input output json parse parsing position line column character string number boolean bigint symbol integer length size maximum minimum call stack exceeded " +
    "limit limits rate quota memory storage key keys found match matches mismatch matching expected received got returned return returns empty null-ish ready done " +
    "network fetch fetching load loading loaded request requests response responses status code message name result results data body header headers stream " +
    "timeout timed time aborted abort operation signal reason user permission permissions denied allowed access forbidden unauthorized bad gateway service unavailable " +
    "internal server client offline online connection refused reset closed open failed-to-fetch blocked cors origin cross security policy content insecure mixed " +
    "module modules script scripts import imported importing dynamically dynamic chunk mime resize observer loop completed undelivered notifications illegal invocation " +
    "minified react visit full use non-minified dev environment helpful warnings hydration hydrating hydrate rendered render rendering re-renders renders prevent infinite " +
    "initial ui does what text component components hook hooks effect state context provider suspense boundary root switched fall back fails due attributes attribute " +
    "html element elements node nodes document window event events target listener handler child children parent removechild insertbefore " +
    "route routes loader action actions navigation navigate redirect page pages link form field fields button submit submitted send sent sending queue queued cron " +
    "relay delivery deliver database table column constraint unique foreign duplicate row rows query sql d1 worker workers isolate cpu exceeded subrequest subrequests " +
    "smarty here openrouter github sentry cloudflare congress senate house member members legislator legislators office offices campaign campaigns topic topics letter letters " +
    "address addresses zip phone email voice audio microphone mic recording media device devices speech recognition transcribe transcription upload uploaded file files blob " +
    "session sessions cookie cookies sign signed signin sign-in csrf auth verify verification expired admin account feedback report retry retrying attempt attempts " +
    "too large small long short many few slow fast step steps validation validate validated duplicate cache cached storage local localstorage indexeddb transaction version " +
    "upgrade blocked quotaexceedederror something went wrong try please again later our your we you i me my something's success ok okay warning info debug fatal " +
    "unable able parse parsed abort aborterror typeerror rangeerror referenceerror syntaxerror securityerror notallowederror notfounderror networkerror domexception " +
    "chrome safari firefox edge android ios mac windows linux browser extension extensions resizeobserver promise rejection rejected resolve resolved thrown non-error"
  ).split(/\s+/),
);

const PLACEHOLDER = /^(?:\[(?:email|phone|address|zip|number|ip|other|external|link)\]|<name>|…|["'`“‘]…["'`”’])$/;
const LEAD = /^[("'`“‘[{<]+/;
const TRAIL = /[)"'`”’\]}>,.;:!?]+$/;
// One straight or curly quote mark on each side.
const QUOTED = /^["'`“‘][^"'`“”‘’]*["'`”’]$/;

/** Whether one word of an error message is safe to keep (see VOCAB). */
function keepWord(token: string): boolean {
  if (PLACEHOLDER.test(token.replace(/^[("'`“‘{]+/, "").replace(/[)"'`”’},.;:!?]+$/, ""))) return true;
  const core = token.replace(LEAD, "").replace(TRAIL, "");
  if (!core || core.includes("\u0001")) return true;
  if (/^#?\d{1,6}$|^0x[0-9a-f]{1,16}$|^\d{1,6}(?:[:.-]\d{1,6}){1,3}$/i.test(core)) return true;
  if (VOCAB.has(core.toLowerCase())) return true;
  // Code: dotted names (x.foo, a.b()), camelCase or snake_case, PascalCase with two humps (TypeError), CONSTANTS, calls.
  if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$#][\w$]*)+(?:\(\))?$/.test(core)) return true;
  if (/^[a-z_$][a-z0-9_$]*(?:[A-Z_][a-z0-9_$]*)+$/.test(core) && /[A-Z_]/.test(core)) return true;
  if (/^[A-Z][A-Za-z0-9]*[a-z0-9][A-Z][A-Za-z0-9]*$/.test(core)) return true;
  if (/^[A-Z][A-Z0-9_]{1,30}$/.test(core)) return true;
  if (/^[A-Za-z_$][\w$]{0,40}\(\)$/.test(core)) return true;
  // An identifier in quotes, as engines print them ('map', "user_id"): not a capitalised word, which reads like a name.
  const bare = token.replace(/^[(\[{]+/, "").replace(/[)\]},.;:!?]+$/, "");
  if (QUOTED.test(bare) && /^[a-z_$][\w$]{0,40}$/.test(core)) return true;
  return false;
}

// An IPv6 address, full or shortened (fe80::1, ::1, 2601:647:4100::1234), maybe ending in IPv4.
const IPV6_CANDIDATE = /(?<![\w:.])(?:[0-9a-f]{0,4}:){2,7}(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]{1,4})?(?![\w:]|\.\d)/gi;

/**
 * Error text for Sentry. Links and our own paths lose query strings and names
 * (route templates; other sites become [external]); emails, phones, addresses,
 * ZIP codes and IP addresses are replaced; then every word that isn't common
 * error wording, a number or code-like becomes "…". So a message that quotes
 * a letter or a name keeps its shape ("Invalid value … for …") and nothing else.
 */
export function scrubErrorText(text: string): string {
  const kept: string[] = [];
  const hold = (v: string) => `\u0001${kept.push(v) - 1}\u0001`;
  let out = String(text).slice(0, 2000).replace(/\u0001/g, "");
  out = out
    .replace(/\bhttps?:\/\/[^\s"'`<>)]+/gi, (u) => {
      // Trailing punctuation, or a "]" that closes something around the link, isn't part of it.
      let end = u.length;
      while (end > 0 && /[.,;:!?\]]/.test(u[end - 1]) && (u[end - 1] !== "]" || u.slice(0, end).split("[").length < u.slice(0, end).split("]").length)) end--;
      return hold(cleanFrameUrl(u.slice(0, end)) ?? "[link]") + u.slice(end);
    })
    .replace(/\b(?:file|blob|data|chrome-extension|moz-extension|webkit-masked-url):[^\s"'`<>)\]]*/gi, (u) => hold(`${u.split(":")[0].toLowerCase()}:[other]`))
    .replace(/(^|[\s(=:,[])(\/(?!\/)[^\s"'`<>)\],]*)/g, (_, pre: string, path: string) =>
      pre + hold(BUILD_FILE.test(path.split(/[?#:]/)[0]) ? path.split(/[?#]/)[0] : routeTemplate(path)),
    );
  out = out.replace(IPV6_CANDIDATE, (m) => ((m.includes("::") && /[0-9a-f]/i.test(m)) || (m.match(/:/g) ?? []).length >= 5 ? "[ip]" : m));
  out = scrub(out).replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]");
  // Quoted text of more than one word is what someone typed: gone whole. A quote mark between two
  // letters is an apostrophe (can't, O'Brien), not the start or end of a quote.
  out = out
    .replace(/"[^"]*\s[^"]*"/g, '"…"')
    .replace(/“[^”]*\s[^”]*”/g, "“…”")
    .replace(/`[^`]*\s[^`]*`/g, "`…`")
    .replace(/(?<![A-Za-z])'((?:[^']|'(?=[A-Za-z]))*?\s(?:[^']|'(?=[A-Za-z]))*?)'(?![A-Za-z])/g, "'…'")
    .replace(/(?<![A-Za-z])‘((?:[^’]|’(?=[A-Za-z]))*?\s(?:[^’]|’(?=[A-Za-z]))*?)’(?![A-Za-z])/g, "‘…’");
  out = out
    .split(/(\s+)/)
    .map((t) => (/^\s*$/.test(t) || keepWord(t) ? t : "…"))
    .join("")
    .replace(/…(?:\s+…)+/g, "…");
  out = out.replace(/\u0001(\d+)\u0001/g, (_, i: string) => kept[Number(i)] ?? "");
  return out.slice(0, 1000);
}

/**
 * A click's CSS selector (Sentry writes tag#id.class[attr="…"] segments) as
 * element names and plain ids only: no classes or attributes (an aria-label can
 * hold someone's text), and ids only if lowercase words (not generated or typed).
 */
function cleanSelector(text: string): string {
  return text
    .slice(-1024)
    .split(">")
    .slice(-4)
    .map((seg) => {
      const head = seg.trim().split("[")[0];
      const m = /^([a-zA-Z][\w-]{0,20})(?:#([a-z][a-z-]{0,30})(?=$|\.))?/.exec(head);
      if (!m) return "?";
      return m[2] ? `${m[1]}#${m[2]}` : m[1];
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
  if (typeof b.message === "string" && b.message) out.message = category.startsWith("ui.") ? cleanSelector(b.message) : scrubErrorText(b.message.slice(0, 2000));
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
const KEEP_TAGS = new Set(["source", "route", "page", "step", "cron"]);

function cleanFrame(f: unknown): Obj | null {
  if (!isObj(f)) return null;
  return compact({
    filename: cleanFrameUrl(f.filename),
    abs_path: cleanFrameUrl(f.abs_path),
    // Code names only (source maps recover the rest): Foo.bar, new Foo, async x, Object.<anonymous>.
    function: pick(f.function, /^(?:(?:new|async) )?[A-Za-z_$][\w$]{0,80}(?:\.(?:[A-Za-z_$][\w$]{0,80}|<anonymous>)){0,5}$|^<anonymous>$/, 200),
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
  if (isObj(e.sdk)) out.sdk = compact({ name: pick(e.sdk.name, /^sentry\.javascript\.(?:browser|cloudflare)$/), version: pick(e.sdk.version, /^\d{1,3}\.\d{1,3}\.\d{1,3}$/) });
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
      if (KEEP_TAGS.has(k) && typeof v === "string") tags[k] = k === "route" || k === "page" ? (cleanUrl(v) ?? "") : scrubErrorText(v.slice(0, 200)).slice(0, 100);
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
