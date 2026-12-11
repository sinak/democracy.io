/**
 * Draws a share image: Satori lays out the card (lib/og/cards.tsx) as SVG, resvg turns it
 * into a PNG. @cf-wasm/og packages both as WebAssembly that the Worker compiles at deploy
 * time, since Workers can't compile WebAssembly at run time (newer Satori releases do).
 * Fonts are the site's own (OFL, app/fonts/OFL-*.txt), as WOFF: Satori can't read WOFF2.
 * Text in other scripts and emoji are fetched as needed (Google Fonts, Twemoji).
 */
import type { ReactNode } from "react";
import { render } from "@cf-wasm/og/workerd";
import sans500 from "./fonts/public-sans-latin-500.woff.bin";
import sans700 from "./fonts/public-sans-latin-700.woff.bin";
import sansExt500 from "./fonts/public-sans-latin-ext-500.woff.bin";
import sansExt700 from "./fonts/public-sans-latin-ext-700.woff.bin";
import serif600 from "./fonts/source-serif-4-latin-600.woff.bin";
import serif700 from "./fonts/source-serif-4-latin-700.woff.bin";
import serifExt600 from "./fonts/source-serif-4-latin-ext-600.woff.bin";
import serifExt700 from "./fonts/source-serif-4-latin-ext-700.woff.bin";
import { OG_HEIGHT, OG_WIDTH } from "./meta";

const fonts = [
  { name: "Public Sans", data: sans500, weight: 500 as const, style: "normal" as const },
  { name: "Public Sans", data: sans700, weight: 700 as const, style: "normal" as const },
  { name: "Public Sans", data: sansExt500, weight: 500 as const, style: "normal" as const },
  { name: "Public Sans", data: sansExt700, weight: 700 as const, style: "normal" as const },
  { name: "Source Serif 4", data: serif600, weight: 600 as const, style: "normal" as const },
  { name: "Source Serif 4", data: serif700, weight: 700 as const, style: "normal" as const },
  { name: "Source Serif 4", data: serifExt600, weight: 600 as const, style: "normal" as const },
  { name: "Source Serif 4", data: serifExt700, weight: 700 as const, style: "normal" as const },
];

export async function renderPng(card: ReactNode): Promise<Uint8Array<ArrayBuffer>> {
  const png = await render(card, { width: OG_WIDTH, height: OG_HEIGHT, fonts }).asPng();
  return png.image;
}

/** A legislator's portrait as a data: URL for the card, or null when neither source has one. */
export async function fetchPhoto(urls: string[]): Promise<string | null> {
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(4000), cf: { cacheTtl: 86400, cacheEverything: true } } as RequestInit);
      const type = res.headers.get("Content-Type") ?? "";
      if (!res.ok || !/^image\/(jpeg|png)/.test(type)) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > 2_000_000) continue;
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return `data:${type.split(";")[0]};base64,${btoa(bin)}`;
    } catch {
      // Try the next source.
    }
  }
  return null;
}
