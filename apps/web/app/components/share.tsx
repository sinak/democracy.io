import { useEffect, useState } from "react";
import { buttonOutline } from "./site";

export function ShareButtons({ url, text }: { url: string; text: string }) {
  const [copied, setCopied] = useState(false);
  // Sharing and the clipboard can both be blocked (in another site's frame, say): then show the link to copy by hand.
  const [manual, setManual] = useState(false);
  // The phone's share sheet, where there is one (desktops have the buttons below). Checked after hydration: the server can't know.
  const [canShare, setCanShare] = useState(false);
  useEffect(
    () =>
      setCanShare(
        typeof navigator.share === "function" &&
          // False where the page is framed without allow="web-share".
          (navigator.canShare?.({ url, text }) ?? true) &&
          Boolean(window.matchMedia?.("(pointer: coarse)").matches),
      ),
    [url, text],
  );
  const enc = encodeURIComponent;
  const links = [
    { label: "Bluesky", href: `https://bsky.app/intent/compose?text=${enc(`${text} ${url}`)}` },
    { label: "X", href: `https://x.com/intent/post?text=${enc(text)}&url=${enc(url)}` },
    { label: "Facebook", href: `https://www.facebook.com/sharer/sharer.php?u=${enc(url)}` },
    { label: "Email", href: `mailto:?subject=${enc(text)}&body=${enc(url)}` },
  ];
  return (
    <div className="flex flex-wrap gap-2">
      <button
        type="button"
        className={buttonOutline}
        onClick={async () => {
          const ok = await navigator.clipboard?.writeText(url).then(() => true, () => false);
          if (!ok) {
            setManual(true);
            return;
          }
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }}
      >
        {copied ? "Link copied" : "Copy link"}
      </button>
      {canShare && (
        <button
          type="button"
          className={buttonOutline}
          onClick={() => {
            // Closing the share sheet isn't a failure; a blocked sheet (in another site's frame, say) shows the link to copy.
            navigator.share({ url, text }).catch((err: Error) => {
              if (err?.name !== "AbortError") setManual(true);
            });
          }}
        >
          Share…
        </button>
      )}
      {links.map((l) => (
        <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer" className={buttonOutline}>
          {l.label}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      ))}
      {manual && (
        <label className="flex w-full flex-col gap-1 text-[14px] text-muted">
          Copy this link:
          <input
            readOnly
            value={url}
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            className="min-h-[44px] w-full rounded-[6px] border border-field bg-paper px-3 text-[15px] text-ink"
          />
        </label>
      )}
    </div>
  );
}
