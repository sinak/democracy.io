import { describe, expect, it } from "vitest";
import { EARLY_ERROR_SCRIPT } from "../app/lib/report-error";

// As in legacy-urls.test.ts, run the exact inline script with DOM EventTargets.
// Node has no element tree, so give the window's capture listener the resource target.
function page(fetch: typeof globalThis.fetch) {
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const location = new URL("https://democracy.io/");
  const reports: unknown[] = [];
  const navigator = {
    sendBeacon(url: string, body: string) {
      reports.push({ url, ...JSON.parse(body) });
      return true;
    },
  };
  new Function("window", "document", "location", "navigator", "fetch", "addEventListener", EARLY_ERROR_SCRIPT)(
    window, document, location, navigator, fetch, window.addEventListener.bind(window),
  );
  function fail(path: string, script = false) {
    const url = new URL(path, location).href;
    const target = script ? { tagName: "SCRIPT", src: url } : { tagName: "LINK", rel: "modulepreload", href: url };
    window.dispatchEvent(Object.defineProperty(new Event("error"), "target", { value: target }));
  }
  return { window, document, fail, reports };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const missing = async () => new Response(null, { status: 404 });

describe("early chunk errors", () => {
  it("ignores an interrupted preload when the asset is available", async () => {
    const { fail, reports } = page(async () => new Response(null));
    fail("/assets/report-error-BLPHvqLV.js");
    await settle();
    expect(reports).toEqual([]);
  });

  it("stays quiet offline", async () => {
    const { fail, reports } = page(async () => { throw new TypeError("Load failed"); });
    fail("/assets/home-CA-hqIaW.js");
    await settle();
    expect(reports).toEqual([]);
  });

  it("reports a confirmed missing preload without its query or fragment", async () => {
    const { fail, reports } = page(async (url, options) => {
      const asset = new URL(String(url));
      if (asset.pathname === "/assets/home-old.js" && asset.search === "?v=1" && options?.cache === "no-store") return missing();
      return new Response(null);
    });
    fail("/assets/home-old.js?v=1#part");
    await settle();
    expect(reports).toEqual([{
      url: "/api/errors", name: "ChunkLoadError", message: "Failed to load /assets/home-old.js (HTTP 404)", route: "/", stack: "",
    }]);
  });

  it("only spends the two reports on confirmed failures, including concurrent errors", async () => {
    const { fail, reports } = page(async (url) => String(url).endsWith("ok.js") ? new Response(null) : missing());
    fail("/assets/ok.js");
    fail("/assets/a.js");
    fail("/assets/b.js");
    fail("/assets/c.js");
    await settle();
    expect(reports).toEqual([
      expect.objectContaining({ message: "Failed to load /assets/a.js (HTTP 404)" }),
      expect.objectContaining({ message: "Failed to load /assets/b.js (HTTP 404)" }),
    ]);
  });

  it("ignores scripts outside our assets and keeps the HTTP status for our own script", async () => {
    const { fail, reports } = page(async () => new Response(null, { status: 503 }));
    fail("/embed.js", true);
    fail("https://elsewhere.test/assets/other.js", true);
    fail("/assets/site-old.js#part", true);
    await settle();
    expect(reports).toEqual([expect.objectContaining({ message: "Failed to load /assets/site-old.js (HTTP 503)" })]);
  });

  it("ignores failures after pagehide and probes still in flight at pagehide", async () => {
    const { window, fail, reports } = page(missing);
    fail("/assets/before.js");
    window.dispatchEvent(new Event("pagehide"));
    fail("/assets/after.js");
    await settle();
    expect(reports).toEqual([]);
  });

  it("ignores an already hidden page", async () => {
    const { document, fail, reports } = page(missing);
    document.visibilityState = "hidden";
    fail("/assets/hidden.js");
    await settle();
    expect(reports).toEqual([]);
  });

  it("discards a pending check if the page was hidden and restored", async () => {
    const { document, fail, reports } = page(missing);
    fail("/assets/pending.js");
    for (const state of ["hidden", "visible"]) {
      document.visibilityState = state;
      document.dispatchEvent(new Event("visibilitychange"));
    }
    await settle();
    expect(reports).toEqual([]);
  });
});
