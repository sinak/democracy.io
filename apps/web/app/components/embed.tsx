import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useLocation } from "react-router";
import { MSG_SENT, MSG_HEIGHT, MSG_NAVIGATE, MSG_PING, MSG_SCROLL, embedStyle, frameable, readEmbed, type EmbedOptions } from "~/lib/embed";

/** The embed options of the current page, or null on the full site. */
export function useEmbed(): EmbedOptions | null {
  const { search } = useLocation();
  return useMemo(() => readEmbed(search), [search]);
}

/** Props for a link that leaves the embedded flow: it opens the full site in a new tab. */
export const outside = { target: "_blank", rel: "noopener" } as const;

/** `outside` in an embed, nothing on the full site. In the markup, so it works before the page's script loads. */
export function useOutside(): typeof outside | Record<string, never> {
  return useEmbed() ? outside : {};
}

/** Screen-reader note for a link that opens a new tab. */
export function NewTab() {
  return <span className="sr-only"> (opens in a new tab)</span>;
}

const framed = () => typeof window !== "undefined" && window.parent !== window;

/**
 * Brings an element (an error) into view and moves focus to it. Inside a frame
 * that embed.js sizes to fit, only the host page can scroll, so ask it to.
 */
export function reveal(el: HTMLElement | null) {
  if (!el) return;
  if (framed()) window.parent.postMessage({ type: MSG_SCROLL, top: Math.max(0, el.getBoundingClientRect().top + window.scrollY) }, "*");
  el.scrollIntoView({ block: "nearest" });
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
  el.focus({ preventScroll: true });
}

/** One completion per receipt, even if delivery statuses refresh. Only the public slug leaves the frame. */
export function useEmbedSent(complete: boolean, slug: string | null, receiptId: string | undefined) {
  const reported = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!complete || !framed() || !receiptId || reported.current === receiptId) return;
    reported.current = receiptId;
    window.parent.postMessage({ type: MSG_SENT, slug }, "*");
  }, [complete, receiptId, slug]);
}

// The location shown last in this document. A new one (the next step) asks the
// host page to scroll the frame's top back into view.
let lastKey: string | null = null;

/**
 * Wraps an embedded page: the embedder's colors and font, the
 * "Powered by Democracy.io" line, and the messages that let embed.js size the
 * iframe to fit. Messages never carry URLs: /write and /sent URLs hold tokens.
 */
export function EmbedFrame({ options, children }: { options: EmbedOptions; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const style = useMemo(() => embedStyle(options), [options]);
  const location = useLocation();
  const report = useRef<(force?: boolean) => void>(() => {});

  // Height reports: on every change, and whenever embed.js asks.
  useEffect(() => {
    const el = ref.current;
    if (!framed() || !el) return;
    let last = 0;
    let raf = 0;
    const send = (force = false) => {
      raf = 0;
      // scrollHeight includes popups (address suggestions) that hang below the content.
      const h = Math.ceil(Math.max(el.scrollHeight, el.getBoundingClientRect().height));
      if (h === last && !force) return;
      last = h;
      window.parent.postMessage({ type: MSG_HEIGHT, height: h }, "*");
    };
    report.current = send;
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(() => send());
    };
    const onMessage = (e: MessageEvent) => {
      if (e.source === window.parent && e.data?.type === MSG_PING) send(true);
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    const mo = new MutationObserver(schedule);
    mo.observe(el, { subtree: true, childList: true, attributes: true, characterData: true });
    window.addEventListener("load", schedule);
    window.addEventListener("message", onMessage);
    document.fonts?.ready.then(schedule).catch(() => {});
    send(true);
    return () => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("load", schedule);
      window.removeEventListener("message", onMessage);
      cancelAnimationFrame(raf);
      report.current = () => {};
    };
  }, []);

  // A new step: send the new height first, so the host scrolls to where the frame will be.
  useEffect(() => {
    if (!framed()) return;
    if (lastKey !== null && lastKey !== location.key) {
      report.current(true);
      window.parent.postMessage({ type: MSG_NAVIGATE }, "*");
    }
    lastKey = location.key;
  }, [location.key]);

  // Any link that leaves the embedded flow (privacy, a campaign page, writing
  // help's links) opens the full site in a new tab: those pages refuse to be
  // framed, and the visitor shouldn't lose their place on the host page.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      const href = a?.getAttribute("href");
      if (!a || !href || href.startsWith("#")) return;
      const url = new URL(a.href, window.location.href);
      if (url.protocol !== "https:" && url.protocol !== "http:") return;
      if (url.origin === window.location.origin && frameable(url)) return;
      if (a.target !== "_blank") {
        a.target = "_blank";
        a.rel = "noopener";
      }
      // Always, on every click: React Router's own handler would navigate inside the frame.
      e.stopPropagation();
    };
    el.addEventListener("click", onClick, true);
    return () => el.removeEventListener("click", onClick, true);
  }, []);

  return (
    <div
      ref={ref}
      className="dio-embed relative flex flex-col font-sans text-ink"
      data-compact={options.compact || undefined}
      style={style as React.CSSProperties}
    >
      {/* Light, matching the iframe's color-scheme in the snippet: a mismatch paints an opaque backdrop on dark sites. */}
      <style>{`html{color-scheme:light}${options.bg === "transparent" ? "html,body{background:transparent}" : ""}`}</style>
      {children}
      <PoweredBy transparent={options.bg === "transparent"} />
    </div>
  );
}

/** Embedders are asked to keep this visible (see /terms#embedding). */
function PoweredBy({ transparent }: { transparent: boolean }) {
  return (
    <p
      className={`mx-auto mt-2 mb-1 flex flex-wrap items-center justify-center gap-x-3 gap-y-0 px-3 text-[13px] text-muted ${
        transparent ? "rounded-[6px] bg-paper/95" : ""
      }`}
    >
      <a href="/?ref=embed" {...outside} className="inline-flex min-h-[36px] items-center gap-1 font-medium text-body no-underline hover:underline">
        Powered by <span className="font-semibold text-ink">Democracy.io</span>
        <NewTab />
      </a>
      <span aria-hidden="true">·</span>
      <a href="/privacy" {...outside} className="inline-flex min-h-[36px] items-center text-muted underline">
        Privacy
        <NewTab />
      </a>
      <a href="/terms" {...outside} className="inline-flex min-h-[36px] items-center text-muted underline">
        Terms
        <NewTab />
      </a>
    </p>
  );
}
