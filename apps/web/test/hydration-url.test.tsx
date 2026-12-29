import { createContext, runInContext } from "node:vm";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { expect, it, vi } from "vitest";
import { NonceContext } from "../app/components/nonce";
import { HYDRATION_URL_SCRIPT } from "../app/lib/hydration-url";
import { LEGACY_URL_SCRIPT } from "../app/lib/legacy-urls";
import { Layout } from "../app/root";

vi.mock("cloudflare:workers", () => ({ env: {} }));

function head(url: string, root?: { site: string }) {
  const Routes = createRoutesStub([{ id: "root", path: "*", Component: () => <Layout>Content</Layout> }]);
  const html = renderToStaticMarkup(
    <NonceContext.Provider value="test-nonce">
      <Routes initialEntries={[url]} hydrationData={{ loaderData: { root } }} />
    </NonceContext.Provider>,
  );
  return html.split("</head>")[0];
}

function headScripts(url: string, root?: { site: string }) {
  return [...head(url, root).matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
}

const site = "https://democracy.io";

it.each(["/", "/write?a=x", "/embed?embed=1"])("keeps iPhones from turning ZIP codes into phone links before hydration on %s", (url) => {
  expect(head(url)).toContain('<meta name="format-detection" content="telephone=no"/>');
});

function startup(
  href: string,
  url: string | null,
  origin: string | null = site,
  blocked = false,
  initialState: unknown = { idx: 3, key: "abc", usr: { draft: true } },
) {
  const location = new URL(href);
  const attributes: Record<string, string | null> = { "data-url": url, "data-origin": origin };
  const history = {
    state: initialState,
    replaceState(state: unknown, _title: string, to: string) {
      const next = new URL(to, location);
      if (blocked || next.origin !== location.origin) throw new DOMException("Blocked", "SecurityError");
      location.href = next.href;
      this.state = state;
    },
  };
  const document = {
    currentScript: {
      getAttribute: (name: string) => attributes[name] ?? null,
      removeAttribute(name: string) {
        delete attributes[name];
      },
    },
  };
  const browser = createContext({ location, history, document, addEventListener() {} });
  browser.window = browser;
  runInContext(HYDRATION_URL_SCRIPT, browser);
  return { location, history, browser, attributes, initialState };
}

it.each(["/sent?r=expired", "/write?a=expired"])("corrects a restored %s before hydration", (path) => {
  const { location, history, attributes } = startup(site + path, "/");
  expect(location.href).toBe("https://democracy.io/");
  expect(history.state).toEqual({ idx: 3, key: expect.stringMatching(/.+/) });
  expect(history.state).not.toHaveProperty("key", "abc");
  expect(history.state).not.toHaveProperty("usr");
  expect(attributes).toEqual({});
});

it.each([null, { idx: "3", key: "abc" }])("uses null when correcting a page without a numeric index (%j)", (state) => {
  const { location, history } = startup(site + "/sent?r=expired", "/", site, false, state);
  expect(location.href).toBe("https://democracy.io/");
  expect(history.state).toBeNull();
});

it.each(["/sent?r=expired", "/write?a=expired"])("restores the embed options after %s expires", (path) => {
  const { location } = startup(site + path + "&embed=1&font=sans", "/embed?embed=1&font=sans");
  expect(location.href).toBe("https://democracy.io/embed?embed=1&font=sans");
});

it.each([
  ["/c/%61bc#join", "/c/abc"],
  ["/c/abc#join", "/c/%61bc"],
  ["/c/%E0%A4%A#join", "/c/%E0%A4%A"],
  ["/write?a=valid#top", "/write?a=other"],
  ["/copy?t=private", "/copy?t=private"],
])("leaves %s alone when the path matches %s", (path, url) => {
  const { location, history, initialState, attributes } = startup(site + path, url);
  expect(location.href).toBe(site + path);
  expect(history.state).toBe(initialState);
  expect(attributes).toEqual({});
});

it("can correct a stale path even with malformed escapes", () => {
  expect(startup("https://democracy.io/bad%", "/").location.href).toBe("https://democracy.io/");
});

it("leaves an archive's address alone", () => {
  const { location, history, initialState, attributes } = startup("https://archive.example/sent?r=old", "/");
  expect(location.href).toBe("https://archive.example/sent?r=old");
  expect(history.state).toBe(initialState);
  expect(attributes).toEqual({});
});

it("does nothing when either attribute is missing", () => {
  const href = "https://democracy.io/sent?r=old";
  expect(startup(href, null).location.href).toBe(href);
  expect(startup(href, "/", null).location.href).toBe(href);
});

it("survives replaceState being blocked", () => {
  const href = "https://democracy.io/sent?r=old";
  expect(startup(href, "/", site, true).location.href).toBe(href);
});

it("leaves a matching path's hash for the legacy script", () => {
  const { browser, location } = startup("https://democracy.io/?ref=x#!/compose", "/?ref=x");
  expect(location.href).toBe("https://democracy.io/?ref=x#!/compose");
  runInContext(LEGACY_URL_SCRIPT, browser);
  expect(location.href).toBe("https://democracy.io/?ref=x");
});

it("renders the served URL and origin on the first script before legacy links", () => {
  const [first, second] = headScripts('/embed?embed=1&x="<>', { site: "https://preview.example" });
  expect(first[1]).toContain('nonce="test-nonce"');
  expect(first[1]).toContain('data-url="/embed?embed=1&amp;x=&quot;&lt;&gt;"');
  expect(first[1]).toContain('data-origin="https://preview.example"');
  expect(first[2]).toBe(HYDRATION_URL_SCRIPT);
  expect(second[2]).toBe(LEGACY_URL_SCRIPT);
});

it("renders without an origin when the root loader failed", () => {
  const [first] = headScripts("/");
  expect(first[1]).toContain('data-url="/"');
  expect(first[1]).not.toContain("data-origin");
});
