// Browser-side error reporting. Sends at most a few distinct errors per page
// load to /api/errors, which strips personal details and groups them, and the
// same errors to Sentry (diag-client.ts) with their full stack and the steps
// before them.
import { noteError } from "./feedback-context";
import { captureInSentry } from "./diag-client";
import { isClientNoise } from "./client-noise";

let sent = 0;
const seen = new Set<string>();

/**
 * Reports an error from this page. `unhandled` marks ones nothing caught (the
 * global listeners below), so Sentry can tell them from ones an error page showed.
 */
export function reportError(error: unknown, extra?: { route?: string; unhandled?: boolean }) {
  if (typeof window === "undefined") return;
  const e = error instanceof Error ? error : new Error(typeof error === "string" ? error : "Non-Error thrown");
  // Server errors are recorded on the server; the browser only sees this placeholder.
  if (e.message === "Unexpected Server Error") return;
  const key = `${e.name}:${e.message}`;
  // Kept for the Feedback panel's technical details, even past the send limit.
  noteError(key, e.stack);
  // Extensions, ad blockers, flaky networks: not ours, and they mustn't use up the 5 reports or load Sentry.
  if (isClientNoise(e.message, e.stack)) return;
  if (seen.has(key) || sent >= 5) return;
  // The original error, not the copy: Sentry reads its cause and the frames it was thrown from.
  captureInSentry(error instanceof Error ? error : e, { unhandled: extra?.unhandled ?? false });
  seen.add(key);
  sent++;
  const body = JSON.stringify({
    name: e.name,
    message: e.message.slice(0, 1000),
    stack: (e.stack ?? "").slice(0, 4000),
    route: extra?.route ?? window.location.pathname,
  });
  try {
    if (!navigator.sendBeacon?.("/api/errors", new Blob([body], { type: "text/plain" }))) {
      void fetch("/api/errors", { method: "POST", body, keepalive: true }).catch(() => undefined);
    }
  } catch {
    /* never let reporting break the page */
  }
}

const onError = (ev: ErrorEvent) => reportError(ev.error ?? ev.message, { unhandled: true });
const onRejection = (ev: PromiseRejectionEvent) => reportError(ev.reason, { unhandled: true });
let installed = false;

/**
 * An inline script in <head> (root.tsx), so errors from before any of our modules
 * run are held until this module takes over: uncaught errors (not noise), at most
 * 5. Our own scripts that fail to load (seen in the capture phase, since those
 * events don't bubble) can stop the app, and this module with it. Check them
 * here with an uncached HEAD and report at most 2 confirmed HTTP failures.
 * Ignore interrupted loads, including checks pending when the page hides.
 * If this module hasn't taken over 5 seconds after the page loads, or the page
 * is closed first, the script sends what it held to /api/errors itself.
 */
export const EARLY_ERROR_SCRIPT = `(function(){var q=window.__dioEarly=[],c=0,hidden=false,n=/ResizeObserver|Script error|extension:\\/\\/|Failed to fetch|Load failed|NetworkError/i;
function b(v){try{navigator.sendBeacon("/api/errors",JSON.stringify({name:String(v&&v.name||"Error").slice(0,100),message:String(v&&v.message||v).slice(0,1000),stack:String(v&&v.stack||"").slice(0,4000),route:location.pathname}))}catch(_){}}
function active(){return c<2&&!hidden&&document.visibilityState!=="hidden"}
function check(s){
  if(!active()||typeof fetch!=="function")return;
  fetch(s,{method:"HEAD",cache:"no-store"}).then(function(r){
    if(!r.ok&&r.status&&active()){c++;b({name:"ChunkLoadError",message:"Failed to load "+s.slice(location.origin.length).split(/[?#]/)[0]+" (HTTP "+r.status+")"})}
  },function(){})
}
function f(e){var t=e.target;if(t&&t!==window&&t.tagName){var s=t.src||t.href||"",o=location.origin+"/assets/";
if((t.tagName==="SCRIPT"||t.rel==="modulepreload")&&s.indexOf(o)===0)check(s);return}
var v="reason" in e?e.reason:(e.error||e.message),m=String(v&&v.message||v);if(window.__dioEarly&&q.length<5&&!n.test(m)&&!n.test(String(v&&v.stack||"")))q.push(v)}
function l(){if(!window.__dioEarly)return;window.__dioEarly=null;q.forEach(b)}
document.addEventListener("visibilitychange",function(){if(document.visibilityState==="hidden")hidden=true});
window.__dioEarlyFn=f;addEventListener("error",f,true);addEventListener("unhandledrejection",f);addEventListener("pagehide",function(){hidden=true;l()});
addEventListener("load",function(){setTimeout(l,5000)})})();`;

/**
 * Listens for uncaught errors and rejections, once. Runs as soon as this module
 * loads (below), before React hydrates, so errors during hydration (React
 * reports those as uncaught errors) and from child components' effects are
 * caught too. Takes over from EARLY_ERROR_SCRIPT and reports what it held. The
 * returned function is kept for callers; listening continues.
 */
export function installErrorReporter(): () => void {
  if (typeof window !== "undefined" && !installed) {
    installed = true;
    const w = window as unknown as { __dioEarly?: unknown[] | null; __dioEarlyFn?: EventListener };
    if (w.__dioEarlyFn) {
      window.removeEventListener("error", w.__dioEarlyFn, true);
      window.removeEventListener("unhandledrejection", w.__dioEarlyFn);
    }
    const held = w.__dioEarly ?? [];
    w.__dioEarly = null;
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    for (const error of held) reportError(error, { unhandled: true });
  }
  return () => undefined;
}

installErrorReporter();
