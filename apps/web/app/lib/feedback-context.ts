// What the floating Feedback button (components/feedback-button.tsx) can attach
// to a report when "Include technical details" is on: the page (as a route
// template), the browser and screen, errors on the page, and the last few
// steps on this site (pages, which button or link was clicked, failed
// requests). Never text from the page or anything typed into a form: a click
// is recorded by element, id and destination, not by its label, since labels
// can show saved facts or addresses. The server cleans it again
// (feedback.server.ts, cleanDetails).
//
// Browser-only. installFeedbackContext() runs once, from root.tsx.
import { routeTemplate } from "./route-template";

export interface TrailItem {
  /** Seconds since the page first loaded. */
  t: number;
  type: "click" | "page" | "request" | "tab" | "net";
  text: string;
}

export interface TechnicalDetails {
  page: { path: string; seconds_on_site: number; came_from?: string };
  /** Offices that didn't accept a message (on /sent): bioguide ids only. */
  failed_offices?: string[];
  browser: {
    viewport: [number, number];
    screen: [number, number];
    pixel_ratio: number;
    language: string;
    online: boolean;
    touch: boolean;
    dark_mode: boolean;
    reduced_motion: boolean;
    connection?: string;
  };
  errors: string[];
  trail: TrailItem[];
  problem_shown: boolean;
}

export interface PageProblem {
  /** Whether the error was already recorded by the error tracker. */
  logged: boolean;
  /** Offices that didn't accept a message (on /sent). */
  offices?: string[];
}

const started = typeof performance !== "undefined" ? performance.timeOrigin || Date.now() : Date.now();
const trail: TrailItem[] = [];
const errors: string[] = [];
let problem: PageProblem | null = null;
const listeners = new Set<() => void>();

function clip(s: unknown, n: number): string {
  const v = String(s ?? "").replace(/\s+/g, " ").trim();
  return v.length > n ? `${v.slice(0, n - 1)}…` : v;
}
function seconds() {
  return Math.round((Date.now() - started) / 100) / 10;
}
function note(type: TrailItem["type"], text: string) {
  trail.push({ t: seconds(), type, text: clip(text, 120) });
  if (trail.length > 30) trail.shift();
}
function sameSite(url: string): URL | null {
  try {
    const u = new URL(url, location.href);
    return u.origin === location.origin ? u : null;
  } catch {
    return null;
  }
}

/** The failure the page is showing, if any; the button then says "Report a problem". */
/** Forgets the recent steps and errors (on sign-out), so the next person on this browser doesn't send them. */
export function resetFeedbackContext() {
  trail.length = 0;
  errors.length = 0;
}

export function currentProblem(): PageProblem | null {
  return problem;
}
export function onProblemChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function setProblem(p: PageProblem | null) {
  problem = p;
  listeners.forEach((fn) => fn());
}

/**
 * A page calls this when it shows the person an error (an error page, a failed
 * send), from an effect whose cleanup calls clearPageProblem, so the button
 * goes back to normal when that page goes away.
 */
export function notePageProblem(p: PageProblem) {
  note("page", "error shown");
  if (typeof navigator !== "undefined" && navigator.onLine === false) return; // their connection, not our bug
  setProblem(p);
}
/** Back to the plain "Feedback" button: after a report is sent, or when the page showing the error goes away. */
export function clearPageProblem() {
  if (problem) setProblem(null);
}

// Errors from browser extensions, ad blockers and the network aren't ours (as in feedback.server.ts).
const NOISE = /^(?:\w*Error: )?(?:Script error\.?$|ResizeObserver loop|Failed to fetch|NetworkError|Load failed|network error|Non-Error|Importing a module script failed|error loading dynamically imported module)/i;

/** Errors on this page, from the error reporter (report-error.ts): cleaned the way the server cleans them, roughly. */
export function noteError(message: string, stack?: string | null) {
  if (/extension:\/\//.test(`${message} ${stack ?? ""}`) || NOISE.test(message)) return;
  const m = clip(
    message
      .slice(0, 400)
      .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[link]")
      .replace(/(["'`]).{0,120}?\1/g, "<value>")
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
      .replace(/(^|[\s(])(\/[^\s)]*)/g, (_, pre: string, path: string) => pre + routeTemplate(path))
      .replace(/\d{5,}/g, "[number]"),
    200,
  );
  if (!m || errors.includes(m)) return;
  errors.push(m);
  if (errors.length > 5) errors.shift();
}

export function notePageChange(path: string) {
  note("page", routeTemplate(path));
}

/** Opens the panel from anywhere, e.g. the error page's "report the problem" link. */
export const OPEN_EVENT = "dio:open-feedback";
export interface OpenFeedbackDetail {
  kind?: "problem" | "idea" | "other";
  /** Offices that didn't accept a message, when opened from that office's line on /sent. */
  offices?: string[];
}
/** True if the panel opened; false if there's no panel on this page (follow the link instead). */
export function openFeedback(kind?: OpenFeedbackDetail["kind"], offices?: string[]): boolean {
  const ev = new CustomEvent<OpenFeedbackDetail>(OPEN_EVENT, { detail: { kind, offices }, cancelable: true });
  // The panel cancels the event to say it took it.
  return !window.dispatchEvent(ev);
}

/** A snapshot of the details. The panel takes one when it opens, shows it, and sends that same one. */
export function technicalDetails(): TechnicalDetails {
  const mm = (q: string) => (typeof matchMedia === "function" ? matchMedia(q).matches : false);
  const c = (navigator as Navigator & { connection?: { effectiveType?: string } }).connection;
  const ref = document.referrer ? sameSite(document.referrer) : null;
  return {
    page: { path: routeTemplate(location.pathname), seconds_on_site: Math.round(seconds()), ...(ref ? { came_from: routeTemplate(ref.pathname) } : {}) },
    browser: {
      viewport: [innerWidth, innerHeight],
      screen: [screen.width, screen.height],
      pixel_ratio: Math.round(devicePixelRatio * 100) / 100,
      language: navigator.language,
      online: navigator.onLine,
      touch: navigator.maxTouchPoints > 0,
      dark_mode: mm("(prefers-color-scheme: dark)"),
      reduced_motion: mm("(prefers-reduced-motion: reduce)"),
      ...(c?.effectiveType ? { connection: c.effectiveType } : {}),
    },
    errors: errors.slice(),
    trail: trail.map((t) => ({ ...t })),
    problem_shown: Boolean(problem),
  };
}

/** "button#send submit", "a → /topics/[slug]": which control, never its label or value. */
function describeClick(el: Element): string {
  const tag = el.tagName.toLowerCase();
  // Only plain word ids (like "find-reps"), never generated or data-derived ones.
  const id = el.id && /^[a-z][a-z-]{0,40}$/.test(el.id) ? `#${el.id}` : "";
  if (el instanceof HTMLAnchorElement) {
    const u = el.href ? sameSite(el.href) : null;
    return `${tag}${id} → ${u ? routeTemplate(u.pathname) : el.href ? "external" : "none"}`;
  }
  if (el instanceof HTMLButtonElement && el.type === "submit") return `${tag}${id} submit`;
  if (el instanceof HTMLInputElement) return `${tag}${id} ${el.type}`;
  return `${tag}${id}`;
}

let installed = false;
export function installFeedbackContext(): () => void {
  if (installed || typeof window === "undefined") return () => undefined;
  installed = true;
  const onClick = (ev: MouseEvent) => {
    const t = (ev.target as Element | null)?.closest?.('button, a, summary, [role="button"], input[type="checkbox"], input[type="radio"]');
    // Clicks on the feedback button and panel aren't part of the story.
    if (!t || t.closest("[data-feedback-ui]")) return;
    note("click", describeClick(t));
  };
  const onVisibility = () => note("tab", document.hidden ? "hidden" : "shown");
  const onOffline = () => note("net", "offline");
  const onOnline = () => note("net", "online");
  document.addEventListener("click", onClick, true);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("offline", onOffline);
  window.addEventListener("online", onOnline);

  // Requests to this site that failed or answered with an error: method, route and status only.
  const realFetch = window.fetch;
  window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const u = sameSite(url);
    const path = u ? routeTemplate(u.pathname) : "";
    // The error and feedback reports themselves would only add noise.
    const quiet = !u || path === "/api/errors" || path === "/api/diag" || path.startsWith("/feedback");
    return realFetch.call(window, input, init).then(
      (res) => {
        if (!quiet && res.status >= 400) note("request", `${method} ${path} ${res.status}`);
        return res;
      },
      (err: unknown) => {
        if (!quiet && (err as Error)?.name !== "AbortError") note("request", `${method} ${path} failed`);
        throw err;
      },
    );
  } as typeof fetch;

  return () => {
    installed = false;
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("online", onOnline);
    window.fetch = realFetch;
  };
}
