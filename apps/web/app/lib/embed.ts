/**
 * Embeddable send forms (see docs/embed.md).
 *
 * A page is "embedded" when its URL carries `embed=1`. The style options ride
 * along in the query string, so every link and redirect inside the flow keeps
 * them (withEmbed). Shared by the server and the browser: no secrets here.
 */

export const EMBED_FONTS = ["site", "system", "sans", "serif"] as const;
export type EmbedFont = (typeof EMBED_FONTS)[number];
export const EMBED_BACKGROUNDS = ["white", "transparent"] as const;
export type EmbedBackground = (typeof EMBED_BACKGROUNDS)[number];

export interface EmbedOptions {
  /** Six-digit hex without the #, or null for the Democracy.io gradient. */
  accent: string | null;
  font: EmbedFont;
  bg: EmbedBackground;
  compact: boolean;
}

export const DEFAULT_EMBED: EmbedOptions = { accent: null, font: "site", bg: "white", compact: false };

/** Paths that may be shown inside another site's frame, when their URL says embed=1. */
export const FRAMEABLE_PATHS = ["/embed", "/write", "/sent"];

/** Where the flow starts: what the embedded form is about. */
export interface EmbedStart {
  c?: string | null;
  to?: string | null;
  topic?: string | null;
}

const SLUG = /^[\w-]{1,80}$/;

/** The embed options in a query string, or null when the page isn't embedded. */
export function readEmbed(search: URLSearchParams | string): EmbedOptions | null {
  const q = typeof search === "string" ? new URLSearchParams(search) : search;
  if (q.get("embed") !== "1") return null;
  const accent = (q.get("accent") ?? "").replace(/^#/, "").toLowerCase();
  const font = q.get("font") as EmbedFont;
  const bg = q.get("bg") as EmbedBackground;
  return {
    accent: /^[0-9a-f]{6}$/.test(accent) ? accent : /^[0-9a-f]{3}$/.test(accent) ? accent.replace(/./g, "$&$&") : null,
    font: EMBED_FONTS.includes(font) ? font : "site",
    bg: EMBED_BACKGROUNDS.includes(bg) ? bg : "white",
    compact: q.get("compact") === "1",
  };
}

/** The query string that carries these options (defaults left out), without a leading "?". */
export function embedQuery(o: EmbedOptions): string {
  const q = new URLSearchParams({ embed: "1" });
  if (o.accent) q.set("accent", o.accent);
  if (o.font !== "site") q.set("font", o.font);
  if (o.bg !== "white") q.set("bg", o.bg);
  if (o.compact) q.set("compact", "1");
  return q.toString();
}

/** `href` with the embed options added (before any #fragment). Unchanged when not embedded. */
export function withEmbed(href: string, o: EmbedOptions | null): string {
  if (!o) return href;
  const hash = href.indexOf("#");
  const base = hash === -1 ? href : href.slice(0, hash);
  const frag = hash === -1 ? "" : href.slice(hash);
  return `${base}${base.includes("?") ? "&" : "?"}${embedQuery(o)}${frag}`;
}

/** The start of an embedded flow: /embed, about a campaign, a legislator or a topic. */
export function embedStartHref(o: EmbedOptions, start: EmbedStart = {}): string {
  const q = new URLSearchParams();
  for (const k of ["c", "to", "topic"] as const) {
    const v = start[k];
    if (v && SLUG.test(v)) q.set(k, v);
  }
  const s = q.toString();
  return withEmbed(`/embed${s ? `?${s}` : ""}`, o);
}

const escapeAttr = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\s+/g, " ");

/** The iframe + embed.js code an embedder pastes into their page. `site` is this site's origin, without a trailing slash. */
export function embedSnippet(site: string, o: EmbedOptions, start: EmbedStart, title: string): string {
  return (
    `<iframe src="${escapeAttr(site + embedStartHref(o, start))}" title="${escapeAttr(title)}" ` +
    `style="width:100%;max-width:680px;height:${o.compact ? 560 : 720}px;border:0;color-scheme:light" allow="microphone; clipboard-write; web-share" loading="lazy"></iframe>\n` +
    `<script src="${escapeAttr(site)}/embed.js" async></script>`
  );
}

/** The iframe title for a campaign's form (screen readers announce it on the host page). */
export function campaignEmbedTitle(title: string): string {
  return `${title}: write to Congress (Democracy.io)`;
}

/** What a pasted Democracy.io link points at, as /embed parameters. `host` is this site's own host (staging, previews). */
export function startFromLink(raw: string, host: string): EmbedStart | null {
  let url: URL;
  try {
    const text = raw.trim();
    // "democracy.io/c/x" without https://, or a bare path.
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : text.startsWith("/") ? `https://democracy.io${text}` : `https://${text}`);
  } catch {
    return null;
  }
  const h = url.hostname.toLowerCase().replace(/^www\./, "");
  if (h !== "democracy.io" && !h.endsWith(".democracy.io") && h !== host.toLowerCase()) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  const q = (k: string) => {
    const v = url.searchParams.get(k);
    return v && SLUG.test(v) ? v : null;
  };
  // The home page or an embed link: /?topic=x, /embed?c=x
  if (parts.length === 0 || (parts.length === 1 && parts[0] === "embed")) {
    if (q("c")) return { c: q("c") };
    if (q("to")) return { to: q("to")!.toUpperCase() };
    if (q("topic")) return { topic: q("topic") };
    return parts.length === 0 ? {} : null;
  }
  const [kind, slug] = parts;
  if (parts.length !== 2 || !SLUG.test(slug)) return null;
  if (kind === "c") return { c: slug };
  if (kind === "topics") return { topic: slug };
  if (kind === "l") return { to: slug.toUpperCase() };
  if (kind === "senator" || kind === "representative") return { to: `slug:${slug}` };
  return null;
}

/** Whether a response for this URL may be framed by other sites. */
export function frameable(url: URL): boolean {
  // Some site builders add a trailing slash to pasted links.
  const path = url.pathname.replace(/(.)\/+$/, "$1");
  return FRAMEABLE_PATHS.includes(path) && url.searchParams.get("embed") === "1";
}

/**
 * Frame headers for a response. Only the embeddable send flow (/embed, /write
 * and /sent with embed=1) may be framed by other sites; embedded pages ignore
 * the sign-in cookie, so a frame can't act as a signed-in visitor. Only our
 * own pages may frame the empty visit counter. Everything else (sign-in,
 * account, the assistant confirm page, admin, campaign editing) refuses all frames.
 */
export function frameHeaders(url: URL): Record<string, string> {
  if (url.pathname === "/visits-frame") return { "X-Frame-Options": "SAMEORIGIN", "Content-Security-Policy": "frame-ancestors 'self'" };
  return frameable(url)
    ? { "Content-Security-Policy": "frame-ancestors *" }
    : { "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'" };
}

// ---- Colors -------------------------------------------------------------

const INK = "2b2b2e";
/** The darkest light surface an embed puts text on (--color-sand). */
const SAND = "f6f6f7";

function rgb(hex: string): [number, number, number] {
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

function hex([r, g, b]: [number, number, number]): string {
  return [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
}

function luminance(h: string): number {
  const [r, g, b] = rgb(h).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two six-digit hex colors. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The color, darkened in small steps until it reaches `ratio` against `bg` (white by default). */
export function darkenFor(h: string, ratio = 4.5, bg = "ffffff"): string {
  let c = rgb(h);
  for (let i = 0; i < 40 && contrast(hex(c), bg) < ratio; i++) c = c.map((v) => v * 0.93) as [number, number, number];
  return hex(c);
}

function mix(h: string, toward: string, amount: number): string {
  const a = rgb(h);
  const b = rgb(toward);
  return hex(a.map((v, i) => v + (b[i] - v) * amount) as [number, number, number]);
}

export interface AccentColors {
  /** Button and progress fill. */
  fill: string;
  /** The fill on hover: moves away from the text color, so it only gets more readable. */
  fillHover: string;
  /** Text on the fill: white or ink, whichever stays readable. */
  onFill: string;
  /** Links, checkboxes and small accent text on white. */
  link: string;
  linkHover: string;
}

/** Readable colors from an embedder's accent: every text pair passes WCAG AA (4.5:1). */
export function accentColors(accent: string): AccentColors {
  let fill = accent;
  let onFill = "ffffff";
  if (contrast(accent, "ffffff") < 4.5) {
    if (contrast(accent, INK) >= 4.5) onFill = INK;
    else fill = darkenFor(accent);
  }
  const fillHover = onFill === INK ? mix(fill, "ffffff", 0.3) : mix(fill, "000000", 0.15);
  // Links also sit on the light gray (sand) panels, so check them against that, not just white.
  const link = darkenFor(accent, 4.5, SAND);
  return { fill, fillHover, onFill, link, linkHover: mix(link, "000000", 0.2) };
}

/** CSS custom properties for the embed wrapper (see .dio-embed in app.css). */
export function embedStyle(o: EmbedOptions): Record<string, string> {
  const style: Record<string, string> = {};
  if (o.accent) {
    const c = accentColors(o.accent);
    style["--dio-fill"] = `#${c.fill}`;
    style["--dio-fill-hover"] = `#${c.fillHover}`;
    style["--dio-on-fill"] = `#${c.onFill}`;
    // A gradient, not a plain color: .capitol-top layers it over the card's white.
    style["--dio-bar"] = `linear-gradient(#${c.fill}, #${c.fill})`;
    style["--dio-ring"] = `color-mix(in srgb, #${c.fill} 18%, transparent)`;
    // Checkboxes and the wordmark use the link shade: they need contrast on white too.
    style["--dio-accent"] = `#${c.link}`;
    style["--color-link"] = `#${c.link}`;
    style["--color-link-hover"] = `#${c.linkHover}`;
    style["--color-tint"] = `color-mix(in srgb, #${c.fill} 9%, white)`;
  }
  if (o.font === "system") {
    style["--font-sans"] = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    style["--font-display"] = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  } else if (o.font === "sans") {
    style["--font-display"] = "var(--font-sans)";
  } else if (o.font === "serif") {
    style["--font-sans"] = 'Georgia, "Times New Roman", serif';
    style["--font-display"] = 'Georgia, "Times New Roman", serif';
  }
  return style;
}

// ---- Messages between the frame and embed.js ----------------------------

/** The frame reports its height; embed.js on the host page resizes the iframe. */
export const MSG_SENT = "democracy-io:sent";
export const MSG_HEIGHT = "democracy-io:height";
/** The frame moved to a new step; embed.js scrolls its top back into view. */
export const MSG_NAVIGATE = "democracy-io:navigate";
/** Something inside the frame (an error) needs to be seen: { top } is its offset in the frame. */
export const MSG_SCROLL = "democracy-io:scroll";
/** embed.js asks the frame for its height (it may have missed the first report). */
export const MSG_PING = "democracy-io:ping";
