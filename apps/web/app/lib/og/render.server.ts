/**
 * Draws a share image: Satori lays out the card (lib/og/cards.tsx) as SVG, resvg turns it
 * into a PNG. @cf-wasm/og packages both as WebAssembly that the Worker compiles at deploy
 * time, since Workers can't compile WebAssembly at run time (newer Satori releases do).
 * Fonts are the site's own (OFL, app/fonts/OFL-*.txt), as WOFF: Satori can't read WOFF2.
 */
import type { ReactNode } from "react";
import { render } from "@cf-wasm/og/workerd";
import { legislatorPhotoFallbackUrl, legislatorPhotoUrl } from "@dio/core";
import sans500 from "./fonts/public-sans-latin-500.woff.bin";
import sans700 from "./fonts/public-sans-latin-700.woff.bin";
import sansExt500 from "./fonts/public-sans-latin-ext-500.woff.bin";
import sansExt700 from "./fonts/public-sans-latin-ext-700.woff.bin";
import serif700 from "./fonts/source-serif-4-latin-700.woff.bin";
import serifExt700 from "./fonts/source-serif-4-latin-ext-700.woff.bin";
import { OG_HEIGHT, OG_WIDTH } from "./meta";
import { limitedAssets } from "./assets";

// Satori uses one font per name and weight, so each latin-ext file has a name of its own
// that the cards list second ("Public Sans, Public Sans Ext").
const fonts = [
  { name: "Public Sans", data: sans500, weight: 500 as const, style: "normal" as const },
  { name: "Public Sans", data: sans700, weight: 700 as const, style: "normal" as const },
  { name: "Public Sans Ext", data: sansExt500, weight: 500 as const, style: "normal" as const },
  { name: "Public Sans Ext", data: sansExt700, weight: 700 as const, style: "normal" as const },
  { name: "Source Serif 4", data: serif700, weight: 700 as const, style: "normal" as const },
  { name: "Source Serif 4 Ext", data: serifExt700, weight: 700 as const, style: "normal" as const },
];

export async function renderPng(card: ReactNode): Promise<Uint8Array<ArrayBuffer>> {
  const png = await render(card, { width: OG_WIDTH, height: OG_HEIGHT, fonts, loadAdditionalAsset: limitedAssets() }).asPng();
  return png.image;
}

const MAX_PHOTO = 1_500_000;

/** A legislator's portrait as a data: URL for the card, or null when no source has a usable one. */
export async function fetchPhoto(bioguideId: string): Promise<string | null> {
  const urls = [
    // The sharper 450×550 copy first (the card shows it at 330×404), then what the site uses.
    legislatorPhotoUrl(bioguideId).replace("/225x275/", "/450x550/"),
    legislatorPhotoUrl(bioguideId),
    legislatorPhotoFallbackUrl(bioguideId),
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(4000), cf: { cacheTtl: 86400, cacheEverything: true } } as RequestInit);
      const length = Number(res.headers.get("Content-Length") ?? 0);
      if (!res.ok || length > MAX_PHOTO) {
        await res.body?.cancel();
        continue;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      // Only real JPEG or PNG files (checked by their first bytes), not an error page.
      const type = bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : bytes[0] === 0x89 && bytes[1] === 0x50 ? "image/png" : null;
      if (!type || bytes.length < 1000 || bytes.length > MAX_PHOTO) continue;
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return `data:${type};base64,${btoa(bin)}`;
    } catch {
      // Try the next source.
    }
  }
  return null;
}
