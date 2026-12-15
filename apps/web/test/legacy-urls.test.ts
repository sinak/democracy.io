import { describe, expect, it } from "vitest";
import { LEGACY_URL_SCRIPT, STALE_ASSET_SCRIPT, isLegacyHash, legacyRedirect, legacyRedirectHeaders, staleAssetResponse } from "../app/lib/legacy-urls";

/** Runs the exact inline <head> script against a pretend browser and returns the address bar after it. */
function runHashScript(href: string): string {
  const url = new URL(href);
  let current = url.toString();
  const window = {
    location: {
      pathname: url.pathname,
      search: url.search,
      hash: url.hash,
      replace(to: string) {
        current = new URL(to, url).toString();
      },
    },
    addEventListener() {},
    history: {
      state: null,
      replaceState(_state: unknown, _title: string, to: string) {
        current = new URL(to, url).toString();
      },
    },
  };
  new Function("window", LEGACY_URL_SCRIPT)(window);
  return current;
}

// Real inbound links to democracy.io (Ahrefs backlink data, 2026-12-10), most-linked first.
const HASH_LINKS: Array<[string, string]> = [
  ["https://democracy.io/#!/", "https://democracy.io/"],
  ["https://democracy.io/#!/%20And", "https://democracy.io/"],
  ["https://democracy.io/#!/%20Music", "https://democracy.io/"],
  ["https://democracy.io/#!/#%2F", "https://democracy.io/"],
  ["https://democracy.io/#!/compose", "https://democracy.io/"],
  ["https://democracy.io/#!/thanks", "https://democracy.io/"],
  ["https://democracy.io/#!/location", "https://democracy.io/"],
  ["https://democracy.io/#!/captcha", "https://democracy.io/"],
  ["https://democracy.io/#!/%23/", "https://democracy.io/"],
  ["https://democracy.io/#!/#", "https://democracy.io/"],
  ["https://democracy.io/#!/#%20", "https://democracy.io/"],
  ["https://democracy.io/#!/.", "https://democracy.io/"],
  ["https://democracy.io/#!/?campaign=TurkeyAndTax", "https://democracy.io/"],
  ["https://democracy.io/#!/#!/", "https://democracy.io/"],
  ["https://democracy.io/#!/#new_tab", "https://democracy.io/"],
  ["https://democracy.io/#!?utm_medium=referral&utm_source=idealist", "https://democracy.io/"],
  ["https://democracy.io/?fbclid=IwAR1HsrHZMDY5O8G74Pk8AVvwZ7Fp7gENHpO_L4imOPX2_ctYPFGkY8sJ7Zo#!/", "https://democracy.io/?fbclid=IwAR1HsrHZMDY5O8G74Pk8AVvwZ7Fp7gENHpO_L4imOPX2_ctYPFGkY8sJ7Zo"],
  ["https://democracy.io/?ref=producthunt#!/", "https://democracy.io/?ref=producthunt"],
  ["https://democracy.io/?ltclid=#!/", "https://democracy.io/?ltclid="],
  // The 2026 React app used a plain hash router.
  ["https://democracy.io/#/", "https://democracy.io/"],
  ["https://democracy.io/#/location", "https://democracy.io/"],
  ["https://democracy.io/#/thanks?previewTopic=climate", "https://democracy.io/"],
  // Percent-encoded variants.
  ["https://democracy.io/#%21%2F", "https://democracy.io/"],
  ["https://democracy.io/#%2Fcompose", "https://democracy.io/"],
  ["https://democracy.io/#%23!/", "https://democracy.io/"],
];

describe("legacy hash links (inline script)", () => {
  it.each(HASH_LINKS)("%s lands on %s", (from, to) => {
    expect(runHashScript(from)).toBe(to);
  });

  it("sends the old Angular about page to /about", () => {
    expect(runHashScript("https://democracy.io/#/about")).toBe("https://democracy.io/about");
    expect(runHashScript("https://democracy.io/#!/about")).toBe("https://democracy.io/about");
    expect(runHashScript("https://democracy.io/about#!/about")).toBe("https://democracy.io/about");
    expect(runHashScript("https://democracy.io/#!/aboutus")).toBe("https://democracy.io/");
  });

  it("keeps the path a legacy hash was added to", () => {
    expect(runHashScript("https://democracy.io/privacy#!/")).toBe("https://democracy.io/privacy");
  });

  it("leaves real in-page anchors alone", () => {
    for (const href of [
      "https://democracy.io/c/save-net-neutrality#join",
      "https://democracy.io/about#faq",
      "https://democracy.io/",
      "https://democracy.io/?ref=x#top",
    ]) {
      expect(runHashScript(href)).toBe(new URL(href).toString());
    }
  });

  it("matches isLegacyHash", () => {
    for (const [from] of HASH_LINKS) expect(isLegacyHash(new URL(from).hash)).toBe(true);
    expect(isLegacyHash("#join")).toBe(false);
    expect(isLegacyHash("")).toBe(false);
  });

  it("also fixes an old link pasted into an open tab (hashchange)", () => {
    const listeners: Record<string, () => void> = {};
    let current = "/";
    const window = {
      location: { pathname: "/", search: "", hash: "" },
      addEventListener(type: string, fn: () => void) {
        listeners[type] = fn;
      },
      // A hash navigation makes a new history entry whose state is null.
      history: {
        state: null,
        replaceState(_s: unknown, _t: string, to: string) {
          current = to;
        },
      },
    };
    new Function("window", LEGACY_URL_SCRIPT)(window);
    window.location.hash = "#!/compose";
    listeners.hashchange();
    expect(current).toBe("/");
  });

  it("never throws, even without history", () => {
    expect(() => new Function("window", LEGACY_URL_SCRIPT)({ location: { hash: "#!/", pathname: "/", search: "" } })).not.toThrow();
  });
});

const redirect = (href: string, method?: string) => legacyRedirect(new URL(href), method);

describe("legacyRedirect (Worker)", () => {
  it("moves http and www to https://democracy.io, keeping path and query", () => {
    expect(redirect("http://democracy.io/")).toBe("https://democracy.io/");
    expect(redirect("http://www.democracy.io/")).toBe("https://democracy.io/");
    expect(redirect("https://www.democracy.io/")).toBe("https://democracy.io/");
    expect(redirect("https://www.democracy.io/?ref=michael-dell-explains-like-im-five.ghost.io")).toBe(
      "https://democracy.io/?ref=michael-dell-explains-like-im-five.ghost.io",
    );
    expect(redirect("http://democracy.io/?ref=cybrhome")).toBe("https://democracy.io/?ref=cybrhome");
    expect(redirect("https://WWW.Democracy.io/about")).toBe("https://democracy.io/about");
  });

  it("moves the old privacy policy and page names", () => {
    expect(redirect("https://democracy.io/privacy-policy")).toBe("https://democracy.io/privacy");
    expect(redirect("https://democracy.io/privacy-policy/")).toBe("https://democracy.io/privacy");
    expect(redirect("https://democracy.io/privacy-policy/index.html")).toBe("https://democracy.io/privacy");
    expect(redirect("https://democracy.io/privacy.php")).toBe("https://democracy.io/privacy");
    expect(redirect("https://democracy.io/about.php")).toBe("https://democracy.io/about");
    expect(redirect("http://www.democracy.io/privacy-policy/")).toBe("https://democracy.io/privacy");
    expect(redirect("https://democracy.io/img/favicon.ico")).toBe("https://democracy.io/favicon.ico");
  });

  it("sends old app steps typed without the hash to the home page", () => {
    for (const p of ["/location", "/compose", "/captcha", "/thanks", "/thanks/", "/Compose", "/index.html"]) {
      expect(redirect(`https://democracy.io${p}`)).toBe("https://democracy.io/");
    }
  });

  it("sends a hash that was encoded into the path, and stray-character paths, home", () => {
    for (const p of ["/%23!/", "/%23!/%20", "/%23/compose", "/%20Find", "/%20target=", "/-", "/!", "/%22"]) {
      expect(redirect(`https://democracy.io${p}`)).toBe("https://democracy.io/");
    }
    expect(redirect("https://democracy.io/%23!/?ref=x")).toBe("https://democracy.io/?ref=x");
  });

  it("sends .php guesses home and other sites' profile URLs to /legislators", () => {
    expect(redirect("https://democracy.io/self-defense.php")).toBe("https://democracy.io/");
    expect(redirect("https://democracy.io/represent/profile/310/justin-ford/")).toBe("https://democracy.io/legislators");
  });

  it("leaves the new site's own URLs alone", () => {
    for (const p of [
      "/",
      "/?ref=producthunt",
      "/?fbclid=IwAR1HsrHZMDY5O8G74Pk8AVvwZ7Fp7gENHpO_L4imOPX2_ctYPFGkY8sJ7Zo",
      "/privacy",
      "/about",
      "/write?a=token",
      "/sent?r=abc",
      "/c/some-campaign",
      "/topics/climate",
      "/senator/alex-padilla",
      "/legislators/ca",
      "/u/someone",
      "/embed?embed=1",
      "/embed.js",
      "/favicon.ico",
      "/assets/root-abc123.js",
      "/api/topics",
      "/.well-known/security.txt",
      "/sitemap.xml",
      "/robots.txt",
      "/health",
    ]) {
      expect(redirect(`https://democracy.io${p}`), p).toBeNull();
    }
  });

  it("rewrites no /api/ or /assets/ path, and leaves /.well-known/ alone entirely", () => {
    expect(redirect("https://democracy.io/api/legacy.php")).toBeNull();
    expect(redirect("https://democracy.io/assets/-x.js")).toBeNull();
    expect(redirect("http://www.democracy.io/api/legacy.php")).toBe("https://democracy.io/api/legacy.php");
    expect(redirect("http://democracy.io/.well-known/-test")).toBeNull();
    expect(redirect("https://www.democracy.io/.well-known/security.txt")).toBeNull();
  });

  it("never lets a shared cache keep a redirect that carries a query (tokens)", () => {
    expect(legacyRedirectHeaders("https://democracy.io/confirm?t=secret")["Cache-Control"]).toBe("private, no-store");
    expect(legacyRedirectHeaders("https://democracy.io/privacy")["Cache-Control"]).toBe("public, max-age=86400");
    expect(legacyRedirectHeaders("https://democracy.io/")).toMatchObject({ Location: "https://democracy.io/" });
  });

  it("only redirects GET and HEAD", () => {
    expect(redirect("http://www.democracy.io/privacy-policy", "POST")).toBeNull();
    expect(redirect("https://democracy.io/privacy-policy", "HEAD")).toBe("https://democracy.io/privacy");
  });

  it("doesn't move staging, workers.dev or local hosts to democracy.io", () => {
    expect(redirect("https://staging.democracy.io/")).toBeNull();
    expect(redirect("http://localhost:5173/")).toBeNull();
    expect(redirect("https://democracy-io.waveform.workers.dev/")).toBeNull();
    expect(redirect("http://localhost:5173/privacy-policy")).toBe("http://localhost:5173/privacy");
    expect(redirect("https://staging.democracy.io/%23!/")).toBe("https://staging.democracy.io/");
  });

  it("survives malformed percent-encoding", () => {
    expect(redirect("https://democracy.io/%E0%A4%A")).toBe("https://democracy.io/");
    expect(redirect("https://democracy.io/%")).toBe("https://democracy.io/");
  });
});

describe("a stale shared module during startup", () => {
  function page(pathname = "/", storageBlocked = false) {
    let reloads = 0;
    const window = Object.assign(new EventTarget(), {
      location: { hash: "", pathname, search: "", origin: "https://democracy.io", reload: () => { reloads++; } },
    });
    const storage = new Map<string, string>();
    const sessionStorage = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    };
    const start = () => new Function("window", "sessionStorage", LEGACY_URL_SCRIPT)(window, storageBlocked ? undefined : sessionStorage);
    start();
    const fail = (error: Error, filename = "") => {
      window.dispatchEvent(Object.assign(new Event("error"), { error, message: error.message, filename }));
    };
    return { window, fail, start, reloads: () => reloads };
  }

  it("recovers even when linking prevents the fallback module from running", async () => {
    const { fail, reloads } = page();
    const fallback = await staleAssetResponse(new URL("https://democracy.io/assets/site-old.js"))!.text();
    const dependency = "data:text/javascript;base64," + btoa(fallback);
    const importer = "data:text/javascript;base64," + btoa(`import { widget } from "${dependency}";`);
    const error = await import(/* @vite-ignore */ importer).catch((e: Error) => e);
    expect(error.name).toBe("SyntaxError");
    fail(error);
    expect(reloads()).toBe(1);
  });

  it("handles Safari's missing binding once, including across a reload", () => {
    const { fail, reloads, start } = page();
    const error = new SyntaxError("Importing binding name 'widget' is not found.");
    fail(error);
    expect(reloads()).toBe(1);
    start();
    fail(error);
    expect(reloads()).toBe(1);
  });

  it("leaves other pages alone and skips recovery if the loop guard is unavailable", () => {
    for (const p of [page("/write"), page("/", true)]) {
      p.fail(new SyntaxError("Importing binding name 'widget' is not found."));
      expect(p.reloads()).toBe(0);
    }
  });

  it("ignores unrelated errors, other origins and failures after input or startup", () => {
    for (const event of ["input", "load"]) {
      const { window, fail, reloads } = page();
      const error = new SyntaxError("Importing binding name 'widget' is not found.");
      fail(new SyntaxError("Unexpected token"));
      fail(error, "https://www.democracy.io/assets/site.js");
      window.dispatchEvent(new Event(event));
      fail(error);
      expect(reloads()).toBe(0);
    }
  });
});

describe("stale /assets scripts", () => {
  it("answers a missing script with a reload script that clears the cache", async () => {
    const res = staleAssetResponse(new URL("https://democracy.io/assets/index-a41_498Y.js"));
    expect(res?.status).toBe(200);
    expect(res?.headers.get("Content-Type")).toMatch(/javascript/);
    expect(res?.headers.get("Clear-Site-Data")).toBe('"cache"');
    expect(res?.headers.get("Cache-Control")).toBe("no-store");
    expect(await res?.text()).toBe(STALE_ASSET_SCRIPT);
  });

  it("leaves other paths and methods alone", () => {
    expect(staleAssetResponse(new URL("https://democracy.io/assets/index-B7S4eHfT.css"))).toBeNull();
    expect(staleAssetResponse(new URL("https://democracy.io/assets/x.js"), "POST")).toBeNull();
    expect(staleAssetResponse(new URL("https://democracy.io/"))).toBeNull();
    expect(staleAssetResponse(new URL("https://democracy.io/api/x.js"))).toBeNull();
  });

  function run(storage: Record<string, string>, fetchOk = true) {
    const calls: string[] = [];
    const sessionStorage = {
      getItem: (k: string) => storage[k] ?? null,
      setItem: (k: string, v: string) => void (storage[k] = v),
    };
    const window = { location: { pathname: "/", search: "?a=1", reload: () => calls.push("reload") } };
    const fetch = (u: string, init: RequestInit) => {
      calls.push(`fetch ${u} ${init.cache}`);
      return fetchOk ? Promise.resolve() : Promise.reject(new Error("x"));
    };
    new Function("window", "sessionStorage", "fetch", STALE_ASSET_SCRIPT)(window, sessionStorage, fetch);
    return calls;
  }

  it("refreshes the cached page, then reloads once", async () => {
    const storage: Record<string, string> = {};
    const calls = run(storage);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(["fetch /?a=1 reload", "reload"]);
    // A second stale script right after the reload does nothing (no loop).
    const again = run(storage);
    await new Promise((r) => setTimeout(r, 0));
    expect(again).toEqual([]);
  });

  it("still reloads when the refresh fails", async () => {
    const calls = run({}, false);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(["fetch /?a=1 reload", "reload"]);
  });
});
