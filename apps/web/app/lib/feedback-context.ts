// What the floating Feedback button (components/feedback-button.tsx) can attach
// to a report when "Include technical details" is on: the page, the browser and
// screen, errors on this page, and the last few clicks, page changes and failed
// requests. Never anything typed into a form, cookies or storage, and never a
// query string. The server cleans it again (feedback.server.ts, cleanDetails).
//
// Browser-only. installFeedbackContext() runs once, from root.tsx.

export interface TrailItem {
  /** Seconds since the page first loaded. */
  t: number;
  type: "click" | "page" | "request" | "tab" | "net";
  text: string;
}

export interface TechnicalDetails {
  page: { path: string; title: string; seconds_on_site: number; came_from?: string };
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

const started = typeof performance !== "undefined" ? performance.timeOrigin || Date.now() : Date.now();
const trail: TrailItem[] = [];
const errors: string[] = [];
let problemShown = false;
let firstPath = "";
const listeners = new Set<() => void>();

function clip(s: unknown, n: number): string {
  const v = String(s ?? "").replace(/\s+/g, " ").trim();
  return v.length > n ? `${v.slice(0, n - 1)}…` : v;
}
function seconds() {
  return Math.round((Date.now() - started) / 100) / 10;
}
function push<T>(list: T[], item: T, max: number) {
  list.push(item);
  if (list.length > max) list.shift();
}
function note(type: TrailItem["type"], text: string) {
  push(trail, { t: seconds(), type, text: clip(text, 120) }, 30);
}
/** A same-site path without its query string, or the other site's host. */
function pathOf(url: string): string {
  try {
    const u = new URL(url, location.href);
    return u.origin === location.origin ? u.pathname : u.host;
  } catch {
    return "";
  }
}

/** Whether a failure the page showed the person is on screen; the button then says "Report a problem". */
export function isProblemShown() {
  return problemShown;
}
export function onProblemChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function setProblem(on: boolean) {
  if (problemShown === on) return;
  problemShown = on;
  listeners.forEach((fn) => fn());
}

/** A page calls this when it shows the person an error (an error page, a failed send). */
export function notePageProblem(message: string) {
  note("page", `shown: ${message}`);
  if (typeof navigator !== "undefined" && navigator.onLine === false) return; // their connection, not our bug
  setProblem(true);
}
/** Back to the plain "Feedback" button: after a report is sent, or on moving to another page. */
export function clearPageProblem() {
  setProblem(false);
}

/** Errors on this page, from the error reporter (report-error.ts). */
export function noteError(message: string) {
  const m = clip(message, 200);
  if (m && !errors.includes(m)) push(errors, m, 5);
}

export function notePageChange(path: string) {
  if (!firstPath) firstPath = path;
  note("page", path);
}

/** Opens the panel from anywhere, e.g. the error page's "report the problem" link. */
export const OPEN_EVENT = "dio:open-feedback";
/** True if the panel opened; false if there's no panel on this page (follow the link instead). */
export function openFeedback(kind?: "problem" | "idea" | "other"): boolean {
  const ev = new CustomEvent(OPEN_EVENT, { detail: { kind }, cancelable: true });
  // The panel cancels the event to say it took it.
  return !window.dispatchEvent(ev);
}

export function technicalDetails(): TechnicalDetails {
  const mm = (q: string) => (typeof matchMedia === "function" ? matchMedia(q).matches : false);
  const c = (navigator as Navigator & { connection?: { effectiveType?: string } }).connection;
  let cameFrom: string | undefined;
  try {
    if (document.referrer && new URL(document.referrer).origin === location.origin) cameFrom = pathOf(document.referrer);
  } catch {
    /* no referrer */
  }
  return {
    page: { path: location.pathname, title: clip(document.title, 120), seconds_on_site: Math.round(seconds()), ...(cameFrom ? { came_from: cameFrom } : {}) },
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
    trail: trail.slice(),
    problem_shown: problemShown,
  };
}

/** The label a person would read on a button or link: never a field's value. */
function labelOf(el: Element): string {
  const aria = el.getAttribute("aria-label");
  if (aria) return aria;
  if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
    const label = el.labels?.[0]?.textContent ?? el.name;
    return `${label} ${el.checked ? "on" : "off"}`;
  }
  return el.textContent ?? "";
}

let installed = false;
export function installFeedbackContext(): () => void {
  if (installed || typeof window === "undefined") return () => undefined;
  installed = true;
  const onClick = (ev: MouseEvent) => {
    const t = (ev.target as Element | null)?.closest?.('button, a, summary, [role="button"], input[type="checkbox"], input[type="radio"]');
    // Clicks inside the feedback panel itself aren't part of the story.
    if (!t || t.closest("[data-feedback-ui]")) return;
    note("click", `${t.tagName.toLowerCase()} ${clip(labelOf(t), 60)}`);
  };
  const onVisibility = () => note("tab", document.hidden ? "hidden" : "shown");
  const onOffline = () => note("net", "offline");
  const onOnline = () => note("net", "online");
  document.addEventListener("click", onClick, true);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("offline", onOffline);
  window.addEventListener("online", onOnline);

  // Requests to this site that failed or answered with an error: method, path and status only.
  const realFetch = window.fetch;
  window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const path = pathOf(url);
    const mine = (() => {
      try {
        return new URL(url, location.href).origin === location.origin;
      } catch {
        return false;
      }
    })();
    // The error and feedback reports themselves would only add noise.
    const quiet = path === "/api/errors" || path === "/feedback" || path === "/feedback.data";
    return realFetch.call(window, input, init).then(
      (res) => {
        if (mine && !quiet && res.status >= 400) note("request", `${method} ${path} ${res.status}`);
        return res;
      },
      (err: unknown) => {
        if (mine && !quiet && (err as Error)?.name !== "AbortError") note("request", `${method} ${path} failed`);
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
