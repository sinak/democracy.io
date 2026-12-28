import { act, StrictMode, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider, UNSAFE_withComponentProps as withProps, UNSAFE_withErrorBoundaryProps as withError } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { freshDb } from "./helpers/d1";
import { consumeSignInToken, createSignInToken, sessionCookie } from "../app/lib/auth.server";
import { createCampaign, parseCampaignForm } from "../app/lib/campaigns.server";
import { env } from "../app/lib/config.server";
import { cleanReferrer, cleanVisit, createVisits } from "../app/lib/visits";
import App, { ErrorBoundary as RootError, loader as rootLoader } from "../app/root";
import CampaignPage, { loader as campaignLoader, meta as campaignMeta } from "../app/routes/campaign";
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

  it("requires a successful loader for every parameter and masks campaigns by default", () => {
    for (const path of ["/topics/health", "/senator/adam-schiff", "/representative/young-kim", "/legislators/new-york", "/reports/2026-11"]) {
      expect(clean(path)?.path).toBe(path);
      expect(clean(path, false)).toBeNull();
    }
    expect(clean("/c/private-draft", false)).toBeNull();
    expect(cleanVisit("/c/one", "", "One", false, true, "one")).toBeNull();
    expect(cleanVisit("/c/old-slug", "", "Old", true, true, "Old-Slug")?.path).toBe("/c/Old-Slug");
    expect(clean("/c/Old-Campaign")?.path).toBe("/c/campaign");
    expect(cleanVisit("/c/one/", "?utm_source=one&utm_campaign=one", "One", true, true)).toEqual({ path: "/c/campaign", title: "Campaign", query: "" });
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

// A detached frame can't receive later messages. Record removal in the same
// list so sending engagement too late fails the test.
function browser(landing = "/") {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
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
    location: new URL(landing, site),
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
  const visits = createVisits(win.location.pathname);
  function view(href: string, title = "Page", campaign?: string) {
    doc.title = title;
    const url = new URL(href, site);
    win.location = url;
    visits.view(url.pathname, url.search, true, campaign);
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

// No DOM library in the test runner. Let React DOM commit to a small tree so
// querySelector sees only attributes on nodes still mounted by the router.
function clientRoot({ doc, win }: ReturnType<typeof browser>) {
  class Element extends EventTarget {
    nodeType = 1;
    ownerDocument = doc;
    parentNode?: Element;
    textContent = "";
    style = {};
    children = new Set<Element>();
    attributes = new Map<string, string>();
    constructor(public tagName: string) { super(); }
    appendChild(child: Element) { child.parentNode = this; this.children.add(child); }
    insertBefore(child: Element) { this.appendChild(child); }
    removeChild(child: Element) { this.children.delete(child); return child; }
    setAttribute(name: string, value: string) { this.attributes.set(name, value); }
    getAttribute(name: string) { return this.attributes.get(name) ?? null; }
    removeAttribute(name: string) { this.attributes.delete(name); }
    get firstChild() { return this.children.values().next().value; }
    set innerHTML(html: string) {
      if (html === "<script></script>") this.appendChild(new Element("script"));
    }
    querySelector(selector: string): Element | null {
      if (this.tagName === selector || (selector.startsWith("[") && this.attributes.has(selector.slice(1, -1)))) return this;
      for (const child of this.children) {
        const found = child.querySelector(selector);
        if (found) return found;
      }
      return null;
    }
  }
  const container = new Element("div");
  // React hoists the campaign's title into the document head.
  const head = new Element("head");
  Object.defineProperty(doc, "title", { get: () => head.querySelector("title")?.textContent ?? "" });
  const iframe = doc.createElement;
  Object.assign(doc, {
    nodeType: 9, defaultView: win, head,
    getElementsByTagName: (tag: string) => [...head.children].filter(child => child.tagName === tag),
    createElement: (tag: string) => tag === "iframe" ? iframe() : new Element(tag),
    createElementNS: (_: string, tag: string) => new Element(tag),
    createTextNode: () => new Element("#text"),
    querySelector: (selector: string) => container.querySelector(selector),
  });
  Object.assign(win, { HTMLIFrameElement: class {} });
  vi.stubGlobal("HTMLInputElement", class {});
  vi.stubGlobal("matchMedia", () => new EventTarget());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return createRoot(container as unknown as HTMLElement);
}

it.each([
  ["/c/secret-draft", "https://org.example"],
  ["/about", "https://org.example/actions/secret-draft"],
])("uses the document landing path when App first mounts after loading %s", async (landing, referrer) => {
  const client = browser(landing);
  client.doc.referrer = "https://org.example/actions/secret-draft";
  const root = clientRoot(client);
  vi.resetModules();
  const { default: App, ErrorBoundary } = await import("../app/root");
  const router = createMemoryRouter([{
    id: "root", path: "/", Component: withProps(App as never), ErrorBoundary: withError(ErrorBoundary),
    loader: () => ({ visits: true, user: null }),
    children: [
      { path: "c/:slug", loader: () => { throw new Response("Not found", { status: 404 }); }, Component: () => null },
      { path: "about", Component: () => null },
    ],
  }]);
  try {
    await router.navigate(landing);
    await act(async () => root.render(<RouterProvider router={router} />));
    if (landing !== "/about") {
      expect(document.querySelector("h1")?.textContent).toBe("Page not found");
      client.win.location = new URL("/about", site);
      await act(async () => { await router.navigate("/about"); });
    }
    vi.advanceTimersByTime(10);
    client.signal();
    expect(client.events).toMatchObject([{ event: "page_view", page_location: site + "/about", page_referrer: referrer }]);
  } finally {
    await act(async () => root.unmount());
    router.dispose();
  }
});

describe("campaign visits", () => {
  let cookie: string;
  beforeAll(async () => {
    const local = await freshDb();
    env.DB = local.db;
    const token = await createSignInToken(env.DB, "organizer@example.test", null);
    const session = (await consumeSignInToken(env.DB, token))!;
    cookie = (await sessionCookie.serialize(session.sessionToken)).split(";")[0];
    for (const title of ["One", "Campaign"]) {
      const form = new FormData();
      form.set("title", title);
      await createCampaign(env.DB, session.user, parseCampaignForm(form));
    }
    return local.dispose;
  });

  function setCampaign(status: string, moderation: string, slug = "one", ends: string | null = null) {
    return env.DB.prepare("UPDATE campaigns SET status = ?, moderation_status = ?, ends_at = ? WHERE slug = ?")
      .bind(status, moderation, ends, slug).run();
  }

  function loadCampaign(slug: string, organizer = true) {
    const request = new Request(site + "/c/" + slug, { headers: organizer ? { cookie } : {} });
    return campaignLoader({ params: { slug }, request } as never);
  }

  it.each([
    ["published", "approved", "named"],
    ["published", "pending", "grouped"],
    ["published", "limited", "grouped"],
    ["published", "blocked", "skip"],
    ["archived", "approved", "grouped"],
    ["archived", "pending", "grouped"],
    ["archived", "limited", "grouped"],
    ["archived", "blocked", "skip"],
    ["draft", "approved", "skip"],
    ["draft", "pending", "skip"],
    ["draft", "limited", "skip"],
    ["draft", "blocked", "skip"],
    ["disabled", "approved", "skip"],
    ["disabled", "pending", "skip"],
    ["disabled", "limited", "skip"],
    ["disabled", "blocked", "skip"],
    ["published", "approved", "named", "ONE", "2020-01-01T00:00:00Z"],
    ["published", "approved", "grouped", "CAMPAIGN"],
  ])("campaign loader and page %#: %s %s → %s", async (status, moderation, expected, slug = "ONE", ends) => {
    await setCampaign(status, moderation, slug, ends);
    const data = await loadCampaign(slug);
    expect(data.visit).toBe(expected);
    if (ends) expect(data.c.ends?.passed).toBe(true);
    const props = { loaderData: data } as ComponentProps<typeof CampaignPage>;
    const router = createMemoryRouter([{ path: "/", element: <CampaignPage {...props} /> }]);
    const html = renderToStaticMarkup(<RouterProvider router={router} />);
    router.dispose();
    expect(html.match(/data-visit-[\w-]+="[^"]*"/g) ?? []).toEqual(
      expected === "named" ? ['data-visit-campaign="one"'] : expected === "skip" ? ['data-visit-skip=""'] : [],
    );
    if (expected === "skip") await expect(loadCampaign(slug, false)).rejects.toMatchObject({ init: { status: 404 } });
    else expect((await loadCampaign(slug, false)).visit).toBe(expected);
  });

  it("counts once in StrictMode and stops for private pages and both error boundaries", async () => {
    const client = browser();
    const root = clientRoot(client);
    const { frames, events, signal } = client;
    let organizer = true;
    await setCampaign("draft", "approved");
    const missing = () => { throw new Response("Not found", { status: 404 }); };
    function CampaignWithTitle(props: ComponentProps<typeof CampaignPage>) {
      const title = campaignMeta(props as never).find(tag => "title" in tag)?.title;
      return <><title>{title}</title><CampaignPage {...props} /></>;
    }
    const router = createMemoryRouter([{
      id: "root", path: "/", Component: withProps(App as never), ErrorBoundary: withError(RootError),
      loader: () => ({ visits: true, user: null }),
      children: [
        { path: "write", Component: () => null },
        { id: "topic", path: "topics/:slug", Component: () => null, ErrorBoundary: withError(ErrorBoundary as never),
          loader: ({ params }) => params.slug === "health" ? { topic: "health" } : missing() },
        { path: "c/:slug", Component: withProps(CampaignWithTitle as never),
          loader: ({ params }) => loadCampaign(params.slug!, organizer) },
        { path: "senator/:slug", loader: missing, Component: () => null },
        { path: "about", loader: missing, Component: () => null },
      ],
    }]);
    async function navigate(path: string) {
      client.win.location = new URL(path, site);
      await act(async () => { await router.navigate(path); });
      vi.advanceTimersByTime(10);
    }
    async function revalidate(nextStatus: string, nextModeration = "approved") {
      await setCampaign(nextStatus, nextModeration);
      await act(async () => { await router.revalidate(); });
      vi.advanceTimersByTime(10);
    }
    try {
      await router.navigate("/topics/health");
      await act(async () => root.render(<StrictMode><RouterProvider router={router} /></StrictMode>));
      vi.advanceTimersByTime(10);
      expect(frames).toHaveLength(1);
      signal();
      expect(events).toMatchObject([{ event: "page_view", page_location: site + "/topics/health" }]);
      await navigate("/write");
      expect(events.at(-1)).toBe("removed");
      await navigate("/topics/unknown");
      expect(router.state.errors).toMatchObject({ topic: { status: 404 } });
      expect(router.state.loaderData.topic).toBeUndefined();
      expect(document.querySelector("h1")?.textContent).toContain("find that topic");
      expect(document.querySelector("[data-visit-skip]")).toBeTruthy();
      expect(frames).toHaveLength(1);

      await navigate("/c/ONE/");
      expect(document.querySelector("[data-visit-skip]")).toBeTruthy();
      expect(frames).toHaveLength(1);
      await revalidate("published");
      expect(frames).toHaveLength(2);
      signal();
      expect(events.at(-1)).toMatchObject({ event: "page_view", page_location: site + "/c/one" });
      const before = events.length;
      await revalidate("published", "pending");
      await revalidate("published", "limited");
      await revalidate("published");
      await revalidate("published", "blocked");
      expect(events.slice(before)).toMatchObject([
        { event: "page_view", page_location: site + "/c/campaign", page_title: "Campaign", page_referrer: site + "/c/campaign" },
        { event: "page_view", page_location: site + "/c/one", page_referrer: site + "/c/campaign" },
        "removed",
      ]);
      await revalidate("draft");
      expect(events.at(-1)).toBe("removed");
      await revalidate("disabled");
      await revalidate("published", "blocked");
      expect(frames).toHaveLength(2);

      await navigate("/topics/health");
      expect(frames).toHaveLength(3);
      signal();
      expect(events.at(-1)).toMatchObject({ event: "page_view", page_location: site + "/topics/health", page_referrer: site + "/c/campaign" });

      organizer = false;
      await setCampaign("published", "approved");
      await navigate("/c/ONE/");
      expect(events.at(-1)).toMatchObject({ page_location: site + "/c/one", page_title: "One · Democracy.io" });
      const named = events.length;
      await revalidate("published", "blocked");
      expect(router.state.errors).toMatchObject({ root: { status: 404 } });
      expect(document.querySelector("h1")?.textContent).toBe("Page not found");
      await navigate("/topics/health");
      signal();
      expect(events.slice(named)).toMatchObject([
        "removed",
        { event: "page_view", page_location: site + "/topics/health", page_referrer: site + "/c/campaign" },
      ]);
      await navigate("/about");
      expect(document.querySelector("h1")?.textContent).toBe("Page not found");
      expect(events.at(-1)).toBe("removed");

      // Leave the named view queued. Back goes from one root 404 to another.
      await setCampaign("published", "approved");
      const queued = events.length;
      await navigate("/c/one");
      expect(document.querySelector("[data-visit-campaign]")?.getAttribute("data-visit-campaign")).toBe("one");
      await navigate("/senator/retired");
      expect(router.state.errors).toMatchObject({ root: { status: 404 } });
      await setCampaign("published", "blocked");
      client.win.location = new URL("/c/one", site);
      await act(async () => { await router.navigate(-1); });
      expect(router.state.location.pathname).toBe("/c/one");
      expect(router.state.errors).toMatchObject({ root: { status: 404 } });
      await navigate("/topics/health");
      signal();
      expect(events.slice(queued)).toMatchObject([
        "removed",
        { event: "page_view", page_location: site + "/topics/health", page_title: "", page_referrer: site + "/c/campaign" },
      ]);
    } finally {
      await act(async () => root.unmount());
      router.dispose();
    }
  });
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
  frames[0].onload!();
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

it("sends only the external origin after landing on an uncounted page", () => {
  const { view, events, signal } = browser("/write");
  view("/write");
  view("/about");
  vi.advanceTimersByTime(10);
  signal();
  expect(events).toMatchObject([{ page_location: site + "/about", page_referrer: "https://news.test" }]);
});

it("sends each visible interval once before removal, then counts a return from /write", () => {
  const { view, frames, signal, events, visibility, win } = browser("/about/");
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
  const { view, events, signal } = browser("/c/one");
  view("/c/one?utm_campaign=one&utm_source=mail");
  view("/c/one/");
  view("/c/two");
  view("/about?utm_campaign=one");
  vi.advanceTimersByTime(10);
  signal();
  expect(events).toMatchObject([
    { page_location: "https://democracy.io/c/campaign", page_title: "Campaign", page_referrer: "https://news.test" },
    { page_location: "https://democracy.io/c/campaign", page_title: "Campaign", page_referrer: "https://democracy.io/c/campaign" },
    { page_location: "https://democracy.io/about", page_referrer: "https://democracy.io/c/campaign" },
  ]);
});

it("uses the stored slug, title, safe tags and referrer path for a named campaign", () => {
  const { view, events, signal } = browser("/c/One");
  view("/c/ONE/?utm_source=mail&utm_term=a%40b.org&other=x", "One · Democracy.io", "one");
  view("/c/one", "One · Democracy.io", "one");
  view("/c/one-more?utm_campaign=one-more", "One more");
  vi.advanceTimersByTime(10);
  signal();
  expect(events).toMatchObject([
    { event: "page_view", page_location: site + "/c/one?utm_source=mail", page_title: "One · Democracy.io", page_referrer: "https://news.test/story" },
    { event: "page_view", page_location: site + "/c/campaign", page_title: "Campaign", page_referrer: site + "/c/one" },
  ]);
});

it.each([
  ["/c/one", undefined], ["/c/one", ""], ["/c/one", "two"], ["/c/one", "one?x"],
  ["/c/one--two", "one--two"], ["/c/CAMPAIGN", "campaign"],
])("groups %s with marker %s and discards tags and the referrer path", (path, marker) => {
  const { view, events, signal } = browser(path);
  view(path + "?utm_campaign=secret", "Secret", marker);
  vi.advanceTimersByTime(10);
  signal();
  expect(events).toMatchObject([
    { event: "page_view", page_location: site + "/c/campaign", page_title: "Campaign", page_referrer: "https://news.test" },
  ]);
});

it.each([
  ["/c/ONE/edit", "/c/one", "/c/campaign"],
  ["/c/ONE/edit", "/about", "/about"],
  ["/c/%4Fne/edit", "/about", "/about"],
])("forgets a named campaign before leaving %s for %s", (editor, next, expected) => {
  const { view, events, signal } = browser();
  view("/c/One", "One", "one");
  vi.advanceTimersByTime(10);
  signal();
  view(editor);
  view(next);
  vi.advanceTimersByTime(10);
  signal();
  expect(events).toMatchObject([
    { event: "page_view", page_location: site + "/c/one" },
    "removed",
    { event: "page_view", page_location: site + expected, page_referrer: site + "/c/campaign" },
  ]);
});

it("drops the queued campaign when it returns a 404 before the frame is ready", () => {
  const { view, events, signal, leave } = browser();
  view("/c/old-one/?utm_source=mail", "Old One", "Old-One");
  vi.advanceTimersByTime(10);
  leave("/c/old-one/");
  view("/about");
  vi.advanceTimersByTime(10);
  signal();
  expect(events).toMatchObject([
    "removed",
    { event: "page_view", page_location: site + "/about", page_referrer: site + "/c/campaign" },
  ]);
});

it("drops queued views and engagement when the same campaign becomes grouped", () => {
  const { view, events, signal, visibility } = browser();
  view("/c/ONE/?utm_campaign=secret", "Secret", "one");
  vi.advanceTimersByTime(10);
  visibility("hidden");
  visibility("visible");
  vi.advanceTimersByTime(20);
  view("/c/ONE/", "Secret");
  signal();
  expect(events).toMatchObject([
    { event: "page_view", page_location: site + "/c/campaign", page_title: "Campaign", page_referrer: site + "/c/campaign" },
  ]);
});

it("cleans queued and current referrers when an earlier campaign becomes private", () => {
  const { view, events, signal } = browser();
  view("/c/one?utm_source=one", "One", "one");
  view("/c/two", "Two", "two");
  vi.advanceTimersByTime(10);
  view("/c/ONE/stats");
  view("/about");
  vi.advanceTimersByTime(10);
  signal();
  expect(events).toMatchObject([
    "removed",
    { event: "page_view", page_location: site + "/c/two", page_referrer: site + "/c/campaign" },
    { event: "user_engagement", page_location: site + "/c/two", page_referrer: site + "/c/campaign" },
    { event: "page_view", page_location: site + "/about", page_referrer: site + "/c/two" },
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
  leave("/c/one");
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
