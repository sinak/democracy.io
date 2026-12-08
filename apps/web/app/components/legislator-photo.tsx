import { useEffect, useRef, useState } from "react";
import { legislatorPhotoFallbackUrl, legislatorPhotoUrl } from "@dio/core";

/**
 * Official portrait, with the person's initials when no photo exists yet
 * (the public-domain photo set lags behind newly sworn-in members).
 */
export function LegislatorPhoto({
  bioguideId,
  name,
  className,
  width,
  height,
  alt = "",
  loading = "lazy",
}: {
  bioguideId: string;
  name: string;
  className: string;
  width: number;
  height: number;
  alt?: string;
  loading?: "lazy" | "eager";
}) {
  // 0: unitedstates/images, 1: Congress's Bioguide, 2: initials.
  const [attempt, setAttempt] = useState(0);
  const img = useRef<HTMLImageElement>(null);
  const next = () => setAttempt((a) => Math.min(a + 1, 2));
  // An image that failed before the page hydrated never fires onError, so check once on mount.
  useEffect(() => {
    const el = img.current;
    if (el && el.complete && el.naturalWidth === 0) next();
  }, []);
  if (attempt >= 2) {
    const initials = name
      .split(/\s+/)
      .filter((w) => /^[A-Za-z]/.test(w) && !/^(Jr|Sr|II|III|IV)\.?,?$/.test(w))
      .map((w) => w[0].toUpperCase())
      .filter((_, i, all) => i === 0 || i === all.length - 1)
      .join("");
    return (
      <span
        role={alt ? "img" : undefined}
        aria-label={alt || undefined}
        aria-hidden={alt ? undefined : true}
        className={`${className} flex items-center justify-center font-display font-semibold text-muted`}
        style={{ fontSize: Math.round(width / 2.6) }}
      >
        {initials}
      </span>
    );
  }
  return (
    <img
      ref={img}
      key={attempt}
      src={attempt === 0 ? legislatorPhotoUrl(bioguideId) : legislatorPhotoFallbackUrl(bioguideId)}
      alt={alt}
      width={width}
      height={height}
      loading={loading}
      onError={next}
      className={`${className} overflow-hidden text-[0px]`}
    />
  );
}
