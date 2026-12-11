/**
 * Link previews: the OpenGraph and Twitter tags every public page sends, and
 * where its share image lives. The images themselves are drawn by /og/* (routes/og.ts,
 * lib/og/render.server.ts). docs/link-previews.md has the whole picture.
 *
 * Shared by route modules, so nothing here may import a *.server module.
 */
import type { MetaDescriptor } from "react-router";
import { SITE_URL } from "~/components/site";

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

/** Bump to redraw every share image (a new design): it changes every image URL, so sites fetch them again. */
export const OG_DESIGN = "1";

/** The kinds of share image /og/<kind>/<key>.png draws. */
export type OgKind = "site" | "campaign" | "legislator" | "topic" | "state";

/** Fixed images for pages that have no data of their own. Keys are the only ones /og/site/<key>.png accepts. */
export const SITE_CARDS = {
  // width: the headline's, to choose where it breaks (default 880).
  home: { eyebrow: "", headline: "Write to Congress in two minutes.", sub: "Your message goes straight to your own representative and senators.", width: 700 },
  campaigns: { eyebrow: "Campaigns", headline: "Join a campaign and write to Congress.", sub: "Start from a letter someone else wrote, add why it matters to you, and send it to your own legislators." },
  topics: { eyebrow: "Topics", headline: "What people are writing to Congress about.", sub: "See what's rising this week, and write to your own legislators about any issue." },
  legislators: { eyebrow: "Members of Congress", headline: "Contact your members of Congress.", sub: "Every senator and representative by state, with phone numbers, offices and a contact form." },
  about: { eyebrow: "About", headline: "A simple way to write to Congress.", sub: "Who built it, and how your message reaches your members of Congress." },
  embed: { eyebrow: "For organizers", headline: "Put a write-to-Congress form on your site.", sub: "For any message, a campaign, a legislator or a topic. Free, with your colors." },
  assistants: { eyebrow: "AI assistants", headline: "Write to Congress from your AI assistant.", sub: "Connect Claude, ChatGPT or another assistant. You confirm every message by email." },
  privacy: { eyebrow: "Privacy", headline: "What we collect, and why.", sub: "We never sell your information. Export or delete it any time." },
} as const satisfies Record<string, { eyebrow: string; headline: string; sub: string; width?: number }>;
export type SiteCard = keyof typeof SITE_CARDS;

/** A short, stable hash of what an image shows, so its URL changes when the picture does (FNV-1a). */
export function ogVersion(...parts: Array<string | number | null | undefined>): string {
  let h = 0x811c9dc5;
  for (const ch of [OG_DESIGN, ...parts].map((p) => String(p ?? "")).join("\u0001")) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Counts on share images are rounded down to two significant figures ("1,200+"), so the image
 * (and its URL) changes only now and then, and never shows more than the page does. Under 10: none.
 */
export function roundedCount(n: number): number {
  if (!Number.isFinite(n) || n < 10) return 0;
  const step = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 1);
  return Math.floor(n / step) * step;
}

export function ogImagePath(kind: OgKind, key: string, version: string): string {
  return `/og/${kind}/${encodeURIComponent(key)}.png?v=${version}`;
}

/** The site's own origin (staging or production), from the root loader; production if it's missing. */
export function siteOrigin(matches: ReadonlyArray<{ id: string; loaderData?: unknown } | undefined>): string {
  const root = matches.find((m) => m?.id === "root")?.loaderData as { site?: string } | undefined;
  return root?.site ?? SITE_URL;
}

export interface SocialMeta {
  /** From siteOrigin(matches). */
  origin: string;
  /** The page's path, e.g. /c/save-the-bees. */
  path: string;
  title: string;
  description: string;
  /** From ogImagePath(); defaults to the home page image. */
  image?: string;
  /** What the image shows, for screen readers (og:image:alt). */
  imageAlt?: string;
  type?: "website" | "profile" | "article";
}

/** OpenGraph and Twitter tags for a page. Sites fall back from twitter:* to og:*, so only what differs is repeated. */
export function socialMeta(m: SocialMeta): MetaDescriptor[] {
  const image = m.origin + (m.image ?? siteImagePath("home"));
  return [
    { property: "og:site_name", content: "Democracy.io" },
    { property: "og:locale", content: "en_US" },
    { property: "og:type", content: m.type ?? "website" },
    { property: "og:title", content: m.title },
    { property: "og:description", content: m.description },
    { property: "og:url", content: m.origin + m.path },
    { property: "og:image", content: image },
    { property: "og:image:type", content: "image/png" },
    { property: "og:image:width", content: String(OG_WIDTH) },
    { property: "og:image:height", content: String(OG_HEIGHT) },
    { property: "og:image:alt", content: m.imageAlt ?? m.title },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:image:alt", content: m.imageAlt ?? m.title },
  ];
}

export function siteImageVersion(card: SiteCard): string {
  const c: { eyebrow: string; headline: string; sub: string; width?: number } = SITE_CARDS[card];
  return ogVersion(card, c.eyebrow, c.headline, c.sub, c.width);
}

export function siteImagePath(card: SiteCard): string {
  return ogImagePath("site", card, siteImageVersion(card));
}

/** Tags for a page that uses one of the fixed SITE_CARDS images. */
export function siteSocialMeta(card: SiteCard, m: Omit<SocialMeta, "image" | "imageAlt">): MetaDescriptor[] {
  return socialMeta({ ...m, image: siteImagePath(card), imageAlt: `Democracy.io: ${SITE_CARDS[card].headline}` });
}

/** What a campaign's image shows; the page's meta and /og/campaign/* both build it, so their versions match. */
export interface CampaignImage {
  slug: string;
  title: string;
  summary: string | null;
  topic: string | null;
  organizer: string | null;
  /** The raw count: rounded here. */
  people: number;
  goal: number | null;
}

export function campaignImageFields(f: CampaignImage) {
  return { title: f.title, summary: f.summary, topic: f.topic, organizer: f.organizer, people: roundedCount(f.people), goal: f.goal };
}

export function campaignImagePath(f: CampaignImage): string {
  const c = campaignImageFields(f);
  return ogImagePath("campaign", f.slug, ogVersion(c.title, c.summary, c.topic, c.organizer, c.people, c.goal));
}

export function topicImagePath(t: { slug: string; name: string; area: string | null; month: number }): string {
  return ogImagePath("topic", t.slug, ogVersion(t.name, t.area, roundedCount(t.month)));
}

export function stateImageLine(s: { delegateOnly?: boolean }, house: number): string {
  return s.delegateOnly ? "Your delegate to Congress, with phone numbers, offices and a contact form." : `2 senators and ${house} ${house === 1 ? "representative" : "representatives"}, with phone numbers, offices and a contact form.`;
}

export function stateImagePath(s: { slug: string; name: string; delegateOnly?: boolean }, house: number): string {
  return ogImagePath("state", s.slug, ogVersion(s.name, stateImageLine(s, house)));
}
