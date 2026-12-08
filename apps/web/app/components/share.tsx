import { useState } from "react";
import { buttonOutline } from "./site";

export function ShareButtons({ url, text }: { url: string; text: string }) {
  const [copied, setCopied] = useState(false);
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
          if (navigator.share) {
            await navigator.share({ url, text }).catch(() => {});
            return;
          }
          const ok = await navigator.clipboard?.writeText(url).then(() => true, () => false);
          if (!ok) return;
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }}
      >
        {copied ? "Link copied" : "Copy link"}
      </button>
      {links.map((l) => (
        <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer" className={buttonOutline}>
          {l.label}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      ))}
    </div>
  );
}
