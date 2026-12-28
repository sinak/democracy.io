import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, Outlet, RouterProvider, useLocation, useMatches } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanReferrer, cleanVisit, createVisits } from "../app/lib/visits";
import { loader as rootLoader } from "../app/root";
import { ErrorBoundary } from "../app/routes/topic";

vi.mock("cloudflare:workers", () => ({ env: { SITE_URL: "https://democracy.io", GA_MEASUREMENT_ID: "G-TEST" } }));

const site = "https://democracy.io";

function clean(href: string, loaded = true) {
  const { pathname, search } = new URL(href, site);
  return cleanVisit(pathname, search, "Page", loaded, true);
}

describe("public pages", () => {
  it("accepts fixed pages without loaders and removes a trailing slash", () => {
    for (const path of ["/", "/campaigns", "/topics", "/legislators", "/reports", "/about", "/privacy", "/terms", "/assistants", "/embed-code"]) {
      expect(clean(path, false)).toEqual({ path, title: "Page", query: "" });
    }
    expect(clean("/about/")?.path).toBe("/about");
  });

  it("requires a successful loader for every parameter and masks campaigns", () => {
    for (const path of ["/topics/health", "/senator/adam-schiff", "/representative/young-kim", "/legislators/new-york", "/reports/2026-11"]) {
      expect(clean(path)?.path).toBe(path);
      expect(clean(path, false)).toBeNull();
    }
    expect(clean("/c/private-draft", false)).toBeNull();
    expect(clean("/c/Old-Campaign")?.path).toBe("/c/campaign");
    expect(cleanVisit("/c/private-draft/", "", "Unpublished", true, true)).toEqual({ path: "/c/campaign", title: "Campaign", query: "" });
  });

  it("excludes private, embedded, preview and unknown paths", () => {
    expect(cleanVisit("//", "", "Page", true, true)).toBeNull();
    for (const path of [
      "/write?street=1+Elm", "/sent", "/copy", "/confirm", "/sign-in", "/auth/verify", "/welcome", "/account", "/account/export",
      "/admin/reports", "/feedback", "/u/x", "/campaigns/new", "/c/x/edit", "/c/x/stats", "/embed", "/?embed=1", "/about?embed=0&embed=1",
      "/c/x?embed=1", "/reports/2026-11?preview=secret", "/reports/2026-11/?preview", "/reports/2026-13", "/reports/2026-1",
      "/topics/A", "/topics/a%40b", "/topics/a_b", "/topics/" + "x".repeat(81), "/about//", "/anything",
    ]) expect(clean(path), path).toBeNull();
  });

  it("keeps only short safe tags and drops hashes, emails and escapes", () => {
    expect(clean("/?street=a&utm_source=News&utm_medium=a%2Bb&utm_campaign=b-c&utm_term=one+two&utm_content=a%7Cb%3Ac._#secret")?.query)
      .toBe("utm_source=News&utm_medium=a%2Bb&utm_campaign=b-c&utm_term=one+two&utm_content=a%7Cb%3Ac._");
    for (const value of ["a@b.org", "a%40b.org", "a%2540b.org", "a/b", "x".repeat(101)]) {
      expect(clean("/?utm_source=" + value + "&utm_term=ok")?.query).toBe("utm_term=ok");
    }
    expect(cleanVisit("/", "", "a".repeat(250), false, true)?.title).toHaveLength(200);
  });

  it("accepts only an external web referrer and discards suspect paths", () => {
    for (const raw of ["", "bad", "ftp://news.test/", "https://user:pass@news.test/", site + "/write?street=a"]) {
      expect(cleanReferrer(raw, site)).toBe("");
    }
    expect(cleanReferrer("http://news.test/path/page.html?q=abc#x", site)).toBe("http://news.test/path/page.html");
    for (const path of ["/a@b", "/a%40b", "/a%2540b", "/a;b"]) {
      expect(cleanReferrer("https://news.test" + path, site)).toBe("https://news.test");
    }
  });
});

it("exposes only a switch in the root loader and disables it for embeds", async () => {
  const root = (path: string) => rootLoader({ request: new Request(site + path) } as Parameters<typeof rootLoader>[0]);
  const data = await root("/");
  expect(data.visits).toBe(true);
  expect(JSON.stringify(data)).not.toContain("G-TEST");
  expect((await root("/?embed=1")).visits).toBe(false);
});

it("React Router clears the leaf loader data when the topic boundary handles a 404", async () => {
  function Root() {
    const { pathname } = useLocation();
    const loaded = useMatches().at(-1)?.loaderData != null;
    return <><span>{clean(pathname, loaded)?.path ?? "skipped"}</span><Outlet /></>;
  }
  const router = createMemoryRouter([{
    path: "/", Component: Root, children: [{
      id: "topic", path: "topics/:slug", Component: () => null, ErrorBoundary,
      loader({ params }) {
        if (params.slug !== "health") throw new Response("Not found", { status: 404 });
        return { topic: { slug: "health" } };
      },
    }],
  }]);
  try {
    await router.navigate("/topics/health");
    expect(renderToStaticMarkup(<RouterProvider router={router} />)).toContain("<span>/topics/health</span>");
    await router.navigate("/topics/whatever-was-typed");
    const html = renderToStaticMarkup(<RouterProvider router={router} />);
    expect(html).toContain("find that topic");
    expect(html).toContain("<span>skipped</span>");
    expect(router.state.errors).toMatchObject({ topic: { status: 404 } });
  } finally {
    router.dispose();
  }
});

// A detached frame can't receive later messages. Record removal in the same
// list so sending engagement too late fails the test.
function browser() {
  vi.useFakeTimers();
  const events: unknown[] = [];
  const frames: ReturnType<typeof iframe>[] = [];
  function iframe() {
    const contentWindow = new EventTarget();
    contentWindow.addEventListener("message", e => {
      const { data, source, origin } = e as MessageEvent;
      if (source === window && origin === site) events.push(data);
    });
    return {
      style: {}, contentWindow, contentDocument: { body: { id: "visits-frame" } },
      setAttribute(key: string, value: string) { Object.assign(this, { [key]: value }); },
      remove() { events.push("removed"); },
      onload: null as (() => void) | null,
    };
  }
  const win = Object.assign(new EventTarget(), {
    location: new URL(site),
    requestIdleCallback: (fn: () => void) => setTimeout(fn, 10),
    cancelIdleCallback: clearTimeout,
  });
  const doc = Object.assign(new EventTarget(), {
    body: { appendChild(frame: ReturnType<typeof iframe>) { frames.push(frame); } },
    title: "", referrer: "https://news.test/story?q=secret", visibilityState: "visible", prerendering: false,
    createElement: iframe,
  });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
  // Node's MessageEvent accepts only a MessagePort as its source.
  vi.stubGlobal("MessageEvent", class extends Event {
    constructor(type: string, init: MessageEventInit) { super(type); Object.assign(this, init); }
  });
  const visits = createVisits();
  function view(href: string, title = "Page") {
    doc.title = title;
    const url = new URL(href, site);
    visits.view(url.pathname, url.search, true);
  }
  function signal(kind = "ready", origin = site, source = frames.at(-1)!.contentWindow) {
    win.dispatchEvent(Object.assign(new Event("message"), { origin, source, data: { type: "democracy-io:visits-" + kind } }));
  }
  function visibility(state: string) {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event("visibilitychange"));
  }
  return { view, events, frames, signal, visibility, doc, win, leave: visits.leave };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("queues until our frame is ready, counts once per path and carries first-view tags only", () => {
  const { view, frames, signal, events } = browser();
  view("/?utm_source=mail&street=a#secret", "Home");
  view("/");
  view("/?utm_source=other");
  view("/#more");
  expect(frames).toHaveLength(0);
  vi.advanceTimersByTime(50);
  expect(frames[0]).toMatchObject({ src: "/visits-frame", referrerPolicy: "no-referrer", "aria-hidden": "true", tabIndex: -1 });
  view("/topics/health?utm_source=other", "Health");
  signal("ready", "https://other.test");
  signal("ready", site, new EventTarget());
  expect(events).toEqual([]);
  signal();
  signal();
  expect(events).toEqual([
    { type: "democracy-io:visit", event: "page_view", page_location: "https://democracy.io/?utm_source=mail",
      page_title: "Home", page_referrer: "https://news.test/story", engagement_time_msec: 0 },
    { type: "democracy-io:visit", event: "page_view", page_location: "https://democracy.io/topics/health",
      page_title: "Health", page_referrer: "https://democracy.io/", engagement_time_msec: 50 },
  ]);
});

it("sends each visible interval once before removal, then counts a return from /write", () => {
  const { view, frames, signal, events, visibility, win } = browser();
  view("/about?utm_source=news", "About");
  vi.advanceTimersByTime(90);
  signal();
  visibility("hidden");
  win.dispatchEvent(new Event("pagehide"));
  vi.advanceTimersByTime(5000);
  visibility("visible");
  vi.advanceTimersByTime(30);
  view("/write?street=a", "Write");
  vi.advanceTimersByTime(5000);
  view("/about?utm_source=again", "About");
  vi.advanceTimersByTime(10);
  expect(frames).toHaveLength(2);
  signal();
  const page = { page_location: "https://democracy.io/about?utm_source=news", page_title: "About",
    page_referrer: "https://news.test/story", type: "democracy-io:visit" };
  expect(events).toEqual([
    { ...page, event: "page_view", engagement_time_msec: 0 },
    { ...page, event: "user_engagement", engagement_time_msec: 90 },
    { ...page, event: "user_engagement", engagement_time_msec: 30 },
    "removed",
    { ...page, event: "page_view", engagement_time_msec: 0, page_location: "https://democracy.io/about", page_referrer: "https://democracy.io/about" },
  ]);
});

it("normalizes a trailing slash but distinguishes two campaign pages before masking", () => {
  const { view, events, signal } = browser();
  view("/c/one");
  view("/c/one/");
  view("/c/two");
  vi.advanceTimersByTime(10);
  signal();
  expect(events).toMatchObject([
    { page_location: "https://democracy.io/c/campaign", page_title: "Campaign", page_referrer: "https://news.test/story" },
    { page_location: "https://democracy.io/c/campaign", page_title: "Campaign", page_referrer: "https://democracy.io/c/campaign" },
  ]);
});

it("bounds the queue while the frame is loading", () => {
  const { view, events, signal } = browser();
  for (let i = 0; i < 21; i++) view("/topics/issue-" + i);
  vi.advanceTimersByTime(10);
  signal();
  expect(events).toHaveLength(20);
  expect(events[0]).toMatchObject({ page_location: "https://democracy.io/topics/issue-1" });
  expect(events[19]).toMatchObject({ page_location: "https://democracy.io/topics/issue-20" });
});

it("waits for activation and idle, cancels on leaving and keeps undelivered visits", () => {
  const { view, frames, events, doc, signal, leave } = browser();
  doc.prerendering = true;
  view("/");
  vi.advanceTimersByTime(5000);
  expect(frames).toHaveLength(0);
  doc.prerendering = false;
  doc.dispatchEvent(new Event("prerenderingchange"));
  view("/write");
  vi.advanceTimersByTime(100);
  expect(frames).toHaveLength(0);
  view("/c/one", "Draft one");
  vi.advanceTimersByTime(10);
  leave();
  view("/c/two", "Draft two");
  vi.advanceTimersByTime(10);
  signal();
  expect(events).toMatchObject([
    "removed", { event: "page_view", page_location: "https://democracy.io/" },
    { event: "page_view", page_title: "Campaign", page_location: "https://democracy.io/c/campaign" },
    { event: "user_engagement", engagement_time_msec: 10 },
    { event: "page_view", page_referrer: "https://democracy.io/c/campaign" },
  ]);
});

it.each(["blocked", "404", "inaccessible", "timeout"])("stops for the whole document on a frame failure (%s)", failure => {
  const { view, frames, events, signal, visibility } = browser();
  view("/");
  vi.advanceTimersByTime(10);
  if (failure === "blocked") signal("blocked");
  if (failure === "404") {
    frames[0].contentDocument.body.id = "";
    frames[0].onload!();
  }
  if (failure === "inaccessible") {
    Object.defineProperty(frames[0], "contentDocument", { get() { throw new DOMException("Blocked", "SecurityError"); } });
    frames[0].onload!();
  }
  if (failure === "timeout") vi.advanceTimersByTime(31000);
  signal();
  visibility("hidden");
  view("/write");
  view("/topics");
  vi.advanceTimersByTime(5000);
  expect(events).toEqual(["removed"]);
  expect(frames).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
});
