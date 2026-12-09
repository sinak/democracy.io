import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useLocation } from "react-router";
import { MSG_HEIGHT, MSG_NAVIGATE, embedStyle, frameable, readEmbed, type EmbedOptions } from "~/lib/embed";

/** The embed options of the current page, or null on the full site. */
export function useEmbed(): EmbedOptions | null {
  const { search } = useLocation();
  return useMemo(() => readEmbed(search), [search]);
}

/** Props for a link that leaves the embedded flow: it opens the full site in a new tab. */
export const outside = { target: "_blank", rel: "noopener" } as const;

// The first frame shown in this document is the one the visitor scrolled to on
// the host page; later ones (the next step) ask the host to scroll back up.
let shownOnce = false;

/**
 * Wraps an embedded page: the embedder's colors and font, the
 * "Powered by Democracy.io" line, and the height messages that let embed.js
 * size the iframe to fit. Never posts URLs: /write and /sent carry tokens.
 */
export function EmbedFrame({ options, children }: { options: EmbedOptions; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const style = useMemo(() => embedStyle(options), [options]);

  useEffect(() => {
    if (window.parent === window) return;
    if (shownOnce) window.parent.postMessage({ type: MSG_NAVIGATE }, "*");
    shownOnce = true;
    const el = ref.current;
    if (!el) return;
    let last = 0;
    let raf = 0;
    const send = () => {
      raf = 0;
      // scrollHeight includes popups (address suggestions) that hang below the content.
      const h = Math.ceil(Math.max(el.scrollHeight, el.getBoundingClientRect().height));
      if (h === last) return;
      last = h;
      window.parent.postMessage({ type: MSG_HEIGHT, height: h }, "*");
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(send);
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    const mo = new MutationObserver(schedule);
    mo.observe(el, { subtree: true, childList: true, attributes: true, characterData: true });
    window.addEventListener("load", schedule);
    document.fonts?.ready.then(schedule).catch(() => {});
    send();
    return () => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("load", schedule);
      cancelAnimationFrame(raf);
    };
  }, []);

  // Any link that leaves the embedded flow (privacy, a campaign page, writing
  // help's links) opens the full site in a new tab: those pages refuse to be
  // framed, and the visitor shouldn't lose their place on the host page.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target || a.getAttribute("href")!.startsWith("#")) return;
      const url = new URL(a.href, location.href);
      if (url.protocol !== "https:" && url.protocol !== "http:") return;
      if (url.origin === location.origin && frameable(url)) return;
      a.target = "_blank";
      a.rel = "noopener";
      // Runs before React's own handler, which would otherwise navigate inside the frame.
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
      {options.bg === "transparent" && <style>{"html,body{background:transparent}"}</style>}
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
        transparent ? "rounded-[6px] bg-white/95" : ""
      }`}
    >
      <a href="/?ref=embed" {...outside} className="inline-flex min-h-[36px] items-center gap-1 font-medium text-body no-underline hover:underline">
        Powered by <span className="font-semibold text-ink">Democracy.io</span>
      </a>
      <span aria-hidden="true">·</span>
      <a href="/privacy" {...outside} className="inline-flex min-h-[36px] items-center text-muted underline">
        Privacy
      </a>
      <a href="/terms" {...outside} className="inline-flex min-h-[36px] items-center text-muted underline">
        Terms
      </a>
    </p>
  );
}
