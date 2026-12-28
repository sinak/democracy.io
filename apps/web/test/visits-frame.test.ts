import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { unstable_readConfig } from "wrangler";
import { contentSecurityPolicy } from "../app/lib/csp";
import { routeTemplate } from "../app/lib/route-template";
import { measurementId } from "../app/lib/visits.server";
import { loader } from "../app/routes/visits-frame";
import { withResponseHeaders } from "../workers/response";

vi.mock("cloudflare:workers", () => ({ env: { SITE_URL: "https://democracy.io", GA_MEASUREMENT_ID: "G-TEST" } }));

const site = "https://democracy.io";
const env = { SITE_URL: site, GA_MEASUREMENT_ID: "G-TEST" };

describe("analytics switch", () => {
  it("sets the ID only in production", () => {
    const config = join(import.meta.dirname, "..", "wrangler.jsonc");
    expect(unstable_readConfig({ config }).vars?.GA_MEASUREMENT_ID).toBe("G-1MYD224GDE");
    expect(unstable_readConfig({ config, env: "staging" }).vars).not.toHaveProperty("GA_MEASUREMENT_ID");
  });

  it("requires a valid ID and the site's exact origin", () => {
    expect(measurementId(new Request(site), env)).toBe("G-TEST");
    for (const id of [undefined, "", "G-", "G-test", 'G-X"</script>']) {
      expect(measurementId(new Request(site), { ...env, GA_MEASUREMENT_ID: id })).toBeNull();
    }
    for (const url of ["http://democracy.io", "https://staging.democracy.io", "https://preview.workers.dev",
      "https://www.democracy.io", "https://other.test", site + "/?embed=1"]) {
      expect(measurementId(new Request(url), env), url).toBeNull();
    }
  });

  it.each([
    "http://localhost:5173", "http://127.0.0.1:5173", "http://[::1]:5173", "http://web.localhost:5173",
    "http://192.168.1.2:5173", "http://macbook.local:5173", "https://tunnel.test",
    "http://democracy.io", "https://democracy.io:5173", "https://staging.democracy.io",
  ])("requires an explicit opt-in at %s even when SITE_URL matches", origin => {
    const dev = { ...env, SITE_URL: origin };
    const request = new Request(origin);
    expect(measurementId(request, dev)).toBeNull();
    expect(measurementId(request, { ...dev, GA_DEV: "1" })).toBe("G-TEST");
    expect(measurementId(request, { ...env, GA_DEV: "1" })).toBeNull();
  });
});

function frame(cookie = "", origin = site) {
  const request = new Request(origin + "/visits-frame", { headers: { cookie } });
  return withResponseHeaders(request, loader({ request }));
}

it("returns 404 when off", () => {
  expect(frame("", "https://staging.democracy.io").status).toBe(404);
});

it.each(["", "other=a; dio_session=abc"])("preserves the frame's own headers through the Worker (cookie %s)", async cookie => {
  const response = frame(cookie);
  expect(response.status).toBe(200);
  const html = await response.text();
  const nonce = /<script nonce="([^"]+)">/.exec(html)?.[1];
  expect(nonce).toBeTruthy();
  expect(await frame(cookie).text()).not.toContain(`nonce="${nonce}"`);
  expect(Object.fromEntries(response.headers)).toMatchObject({
    "content-type": "text/html; charset=utf-8",
    "x-frame-options": "SAMEORIGIN",
    "x-robots-tag": "noindex",
    "cache-control": "private, no-store, no-transform",
    "referrer-policy": "no-referrer",
    "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}' https://www.googletagmanager.com; ` +
      "connect-src https://*.google-analytics.com https://analytics.google.com https://*.analytics.google.com https://www.googletagmanager.com; " +
      "img-src https://*.google-analytics.com https://analytics.google.com https://*.analytics.google.com https://www.googletagmanager.com; " +
      "frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
  });
  expect(routeTemplate("/visits-frame")).toBe("/visits-frame");
});

it("keeps Google out of the main CSP and the frame exception off ordinary pages", () => {
  expect(contentSecurityPolicy({ nonce: "xyz", frameable: false })).toBe(
    "default-src 'self'; script-src 'self' 'nonce-xyz' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; " +
    "img-src * data: blob:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; media-src 'self' blob:; " +
    "worker-src 'self' blob:; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; report-uri /api/csp-report",
  );
  const request = new Request(site + "/about", { headers: { cookie: "dio_session=abc" } });
  const { headers } = withResponseHeaders(request, new Response());
  expect(headers.get("X-Frame-Options")).toBe("DENY");
  expect(headers.get("Cache-Control")).toBe("private, no-store");
});

// Run exactly the inline script served, with an inert script element in place of the network.
async function runFrame() {
  const html = await frame().text();
  const posts: unknown[] = [];
  const parent = { postMessage(...args: unknown[]) { posts.push(args); } };
  const body = { style: {} };
  let tag: HTMLScriptElement;
  let message: (e: unknown) => void;
  const browser = createContext({
    location: new URL(site + "/visits-frame"), parent,
    document: { body, createElement: () => ({}), head: { appendChild(script: HTMLScriptElement) { tag = script; } } },
    addEventListener(name: string, fn: typeof message) { if (name === "message") message = fn; },
  });
  browser.window = browser;
  runInContext(/<script[^>]*>([\s\S]*?)<\/script>/.exec(html)![1], browser);
  const send = (data: unknown, origin = site, source: unknown = parent) => message({ data, origin, source });
  const calls = () => Array.from(browser.dataLayer, (args: IArguments) => [...args]);
  return { send, calls, posts, tag: tag!, body };
}

it("signals the tag's load or failure only to our origin", async () => {
  const { tag, posts, body } = await runFrame();
  expect(tag.src).toBe("https://www.googletagmanager.com/gtag/js?id=G-TEST");
  expect(body).toMatchObject({ id: "visits-frame", style: { height: "10000px" } });
  expect(posts).toEqual([]);
  tag.onload!(new Event("load"));
  expect(posts).toEqual([[{ type: "democracy-io:visits-ready" }, site]]);
  const failed = await runFrame();
  failed.tag.onerror!(new Event("error"));
  expect(failed.posts).toEqual([[{ type: "democracy-io:visits-blocked" }, site]]);
});

it("configures only after a valid parent view, updates defaults and forwards only named fields", async () => {
  const { tag, calls, send } = await runFrame();
  tag.onload!(new Event("load"));
  const page = { page_location: "https://democracy.io/about", page_referrer: "", page_title: "About" };
  const view = { type: "democracy-io:visit", event: "page_view", ...page, engagement_time_msec: 0, extra: "private" };
  send(view, "https://other.test");
  send(view, site, {});
  for (const bad of [{ event: "user_engagement" }, { event: "form_submit" }, { type: "other" },
    { page_location: site + ".other.test/" }, { page_location: site + "/visits-frame?a=1" },
    { page_title: "x".repeat(201) }, { page_referrer: null }, { engagement_time_msec: -1 }, { engagement_time_msec: Infinity }]) {
    send({ ...view, ...bad });
  }
  expect(calls()).toEqual([
    ["consent", "default", { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied", analytics_storage: "granted" }],
    ["js", expect.anything()],
  ]);
  send(view);
  const next = { page_location: "https://democracy.io/", page_referrer: "https://democracy.io/about", page_title: "Home" };
  send({ ...view, ...next, engagement_time_msec: 77 });
  send({ ...view, ...next, event: "user_engagement", engagement_time_msec: 9e10 });
  expect(calls().slice(2)).toEqual([
    ["set", page],
    ["config", "G-TEST", { send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false }],
    ["event", "page_view", { ...page, engagement_time_msec: 0 }],
    ["set", next],
    ["event", "page_view", { ...next, engagement_time_msec: 77 }],
    ["event", "user_engagement", { ...next, engagement_time_msec: 86400000 }],
  ]);
});
