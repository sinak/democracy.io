// Only public pages. A slug in the address bar isn't public until its loader
// succeeds (in particular, the topic route handles its own 404s).
const FIXED = /^\/(?:|campaigns|topics|legislators|reports|about|privacy|terms|assistants|embed-code)$/;
const SLUG = /^\/(?:(?:topics|legislators|senator|representative)\/[a-z0-9-]{1,80}|c\/[A-Za-z0-9-]{1,80})$/;
const GROUPED = "/c/campaign";
const REPORT = /^\/reports\/\d{4}-(?:0[1-9]|1[0-2])$/;
const UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];

function withoutTrailingSlash(path: string) {
  return path.replace(/([^/])\/$/, "$1");
}

export function cleanVisit(pathname: string, search: string, title: string, loaded: boolean, first: boolean, campaign?: string | null) {
  let path = withoutTrailingSlash(pathname);
  const params = new URLSearchParams(search);
  if (params.getAll("embed").includes("1")) return null;
  const report = REPORT.test(path) && !params.has("preview");
  if (!FIXED.test(path) && !(loaded && (SLUG.test(path) || report))) return null;
  if (path.startsWith("/c/")) {
    // Only the loader knows the stored spelling and whether we can send it.
    const slug = path.slice(3).toLowerCase();
    if (!campaign || campaign.toLowerCase() !== slug || slug === "campaign" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(campaign)) {
      return { path: GROUPED, title: "Campaign", query: "" };
    }
    path = "/c/" + campaign;
  }

  const tags = new URLSearchParams();
  if (first) {
    for (const key of UTM) {
      const value = params.get(key);
      // URLSearchParams decodes once. Neither @ nor a remaining % is allowed.
      if (value && /^[a-zA-Z0-9 ._|:+-]{1,100}$/.test(value)) tags.set(key, value);
    }
  }
  return { path, title: title.slice(0, 200), query: tags.toString() };
}

export function cleanReferrer(raw: string, origin: string, originOnly = false) {
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.origin === origin) return "";
    if (originOnly) return url.origin;
    const path = url.pathname;
    return /^[a-zA-Z0-9._~/-]+$/.test(path) && url.origin.length + path.length <= 1024 ? url.origin + path : url.origin;
  } catch {
    return "";
  }
}

type Page = { page_location: string; page_title: string; page_referrer: string };
type Visit = Page & { type: "democracy-io:visit"; event: "page_view" | "user_engagement"; engagement_time_msec: number };

export function createVisits(landingPath: string) {
  const landing = withoutTrailingSlash(landingPath).toLowerCase();
  const origin = window.location.origin;
  const doc = document as Document & { prerendering?: boolean };
  let queue: Visit[] = [];
  let previous = "";
  let current: Page | null = null;
  let pathname = "";
  let since: number | null = null;
  let frame: HTMLIFrameElement | null = null;
  let cancelIdle: (() => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let ready = false;
  let blocked = false;

  function remove() {
    doc.removeEventListener("prerenderingchange", schedule);
    doc.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("pagehide", pause);
    window.removeEventListener("pageshow", visibility);
    window.removeEventListener("message", receive);
    cancelIdle?.();
    cancelIdle = undefined;
    clearTimeout(timeout);
    if (frame) {
      frame.onload = frame.onerror = null;
      frame.remove();
      frame = null;
    }
    ready = false;
    current = null;
    since = null;
  }

  function stop() {
    blocked = true;
    queue.length = 0;
    remove();
  }

  function deliver(data: Visit) {
    // A posted task can be lost when the tab closes or we remove the frame.
    try {
      if (!frame?.contentWindow) return stop();
      frame.contentWindow.dispatchEvent(new MessageEvent("message", { data, origin, source: window }));
    } catch {
      stop();
    }
  }

  function receive(e: MessageEvent) {
    if (!frame?.contentWindow || e.source !== frame.contentWindow || e.origin !== origin) return;
    if (e.data?.type === "democracy-io:visits-blocked") return stop();
    if (e.data?.type !== "democracy-io:visits-ready") return;
    clearTimeout(timeout);
    ready = true;
    while (queue.length) deliver(queue.shift()!);
  }

  function createFrame() {
    cancelIdle = undefined;
    if (!current || doc.prerendering) return;
    try {
      frame = doc.createElement("iframe");
      frame.src = "/visits-frame";
      frame.referrerPolicy = "no-referrer";
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.title = "Visit counter";
      frame.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;border:0";
      // Browsers fire load even for a failed iframe navigation. Check that
      // our script ran, without a separate fetch that could enter error reports.
      frame.onload = () => {
        try {
          if (frame?.contentDocument?.body?.id === "visits-frame") return;
        } catch {
          // A blocker can deny access to the document.
        }
        stop();
      };
      frame.onerror = stop;
      timeout = setTimeout(stop, 30000);
      doc.body.appendChild(frame);
    } catch {
      stop();
    }
  }

  function schedule() {
    if (doc.prerendering) {
      doc.addEventListener("prerenderingchange", schedule, { once: true });
      return;
    }
    visibility();
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(createFrame, { timeout: 4000 });
      cancelIdle = () => window.cancelIdleCallback(id);
    } else {
      const id = setTimeout(createFrame, 1000);
      cancelIdle = () => clearTimeout(id);
    }
  }

  function send(event: Visit["event"], ms: number) {
    if (!current) return;
    const data: Visit = { type: "democracy-io:visit", event, ...current, engagement_time_msec: ms };
    if (ready) return deliver(data);
    if (queue.length === 20) queue.shift();
    queue.push(data);
  }

  function elapsed() {
    const ms = since === null ? 0 : Math.floor(performance.now()) - since;
    since = null;
    return ms;
  }

  function pause() {
    const ms = elapsed();
    if (ms > 0) send("user_engagement", ms);
  }

  function visibility() {
    if (doc.visibilityState !== "visible" || doc.prerendering) return pause();
    since ??= Math.floor(performance.now());
  }

  // The frame may still be loading, and queued events survive leave().
  function forgetCampaign(path: string) {
    try {
      path = decodeURI(path);
    } catch {
      // A bad escape further down the path needn't hide the slug.
    }
    const campaign = /^\/c\/[^/]+/i.exec(path)?.[0].toLowerCase();
    if (!campaign || campaign === GROUPED) return;
    const matches = (url: string) => url.split("?")[0].toLowerCase() === origin + campaign;
    if (matches(previous)) {
      previous = origin + GROUPED;
      since = null;
    }
    if (current && matches(current.page_referrer)) current.page_referrer = origin + GROUPED;
    queue = queue.filter(event => !matches(event.page_location));
    for (const event of queue) {
      if (matches(event.page_referrer)) event.page_referrer = origin + GROUPED;
    }
  }

  function leave(path = window.location.pathname) {
    forgetCampaign(path);
    pause();
    remove();
  }

  function view(path: string, search: string, loaded: boolean, campaign?: string | null) {
    if (blocked) return;
    const page = cleanVisit(path, search, doc.title, loaded, !previous, campaign);
    if (!page) return leave(path);
    // Two campaigns can share a bucket, and one campaign can change buckets.
    const key = withoutTrailingSlash(path).toLowerCase();
    const url = origin + page.path;
    if (current && pathname === key && previous === url) return;
    if (page.path === GROUPED) forgetCampaign(path);
    const start = !current;
    pathname = key;
    current = {
      page_location: url + (page.query ? "?" + page.query : ""),
      page_title: page.title,
      page_referrer: previous || cleanReferrer(doc.referrer, origin, page.path === GROUPED || key !== landing),
    };
    previous = url;
    send("page_view", elapsed());
    if (!start) return visibility();
    window.addEventListener("message", receive);
    window.addEventListener("pagehide", pause);
    window.addEventListener("pageshow", visibility);
    doc.addEventListener("visibilitychange", visibility);
    schedule();
  }

  return { view, leave };
}
