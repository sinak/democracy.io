/**
 * Share images for link previews: /og/<kind>/<key>.png (lib/og/meta.ts makes the URLs).
 * Only real things get an image (a fixed page card, a published campaign, a sitting
 * legislator, an active topic, a state), so nobody can make us draw text of their choosing.
 * Each image is drawn once per version and kept in Cloudflare's cache; the ?v= on the
 * URL only tells other sites' caches that the picture changed.
 */
import { createElement } from "react";
import { waitUntil } from "cloudflare:workers";
import { captureException } from "@sentry/cloudflare";
import { stateBySlug, legislatorPhotoUrl, legislatorPhotoFallbackUrl } from "@dio/core";
import type { Route } from "./+types/og";
import { env, siteUrl } from "~/lib/config.server";
import { getCampaignBySlug, campaignCount, publicOrganizer } from "~/lib/campaigns.server";
import { getIssue, getIssueBySlug, topicStats } from "~/lib/issues.server";
import { getLegislatorData } from "~/lib/legislators.server";
import { legislatorCardText } from "~/lib/legislator-page";
import {
  SITE_CARDS,
  campaignImageFields,
  ogVersion,
  roundedCount,
  siteImageVersion,
  stateImageLine,
  type SiteCard as SiteCardKey,
} from "~/lib/og/meta";
import { CampaignCard, LegislatorCard, SiteCard, StateCard, TopicCard } from "~/lib/og/cards";

const HEADERS = {
  "Content-Type": "image/png",
  // A day in browsers, a week at the edge; a changed picture gets a new URL anyway.
  "Cache-Control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=604800",
  "Access-Control-Allow-Origin": "*",
};

type Card = { version: string; draw: () => Promise<React.ReactElement> };

async function findCard(kind: string, key: string): Promise<Card | null> {
  switch (kind) {
    case "site": {
      if (!Object.hasOwn(SITE_CARDS, key)) return null;
      const c = SITE_CARDS[key as SiteCardKey];
      return { version: siteImageVersion(key as SiteCardKey), draw: async () => createElement(SiteCard, c) };
    }
    case "campaign": {
      const c = await getCampaignBySlug(env.DB, key);
      // Exactly the campaigns whose page anyone can see (routes/campaign.tsx): not drafts, not taken down.
      if (!c || c.status === "draft" || c.status === "disabled" || c.moderation_status === "blocked") return null;
      const [count, issue, organizer] = await Promise.all([
        campaignCount(env.DB, c.id),
        c.issue_id ? getIssue(env.DB, c.issue_id) : Promise.resolve(null),
        publicOrganizer(env.DB, c),
      ]);
      const f = campaignImageFields({
        slug: c.slug,
        title: c.title,
        summary: c.summary,
        topic: issue?.name ?? null,
        organizer: organizer?.name ?? null,
        people: count.people,
        goal: c.goal,
      });
      return { version: ogVersion(f.title, f.summary, f.topic, f.organizer, f.people, f.goal), draw: async () => createElement(CampaignCard, f) };
    }
    case "legislator": {
      const { index } = await getLegislatorData();
      const l = index.byBioguideId(key);
      if (!l) return null;
      const t = legislatorCardText(l);
      return {
        version: ogVersion(l.bioguideId, t.name, t.role, t.detail, t.cta),
        draw: async () => {
          const photo = await fetchPhoto([legislatorPhotoUrl(l.bioguideId), legislatorPhotoFallbackUrl(l.bioguideId)]);
          return createElement(LegislatorCard, { ...t, photo });
        },
      };
    }
    case "topic": {
      const issue = await getIssueBySlug(env.DB, key);
      if (!issue || issue.status !== "active") return null;
      const [stats, area] = await Promise.all([
        topicStats(env.DB, issue),
        issue.policy_area_id ? getIssue(env.DB, issue.policy_area_id) : Promise.resolve(null),
      ]);
      const people = roundedCount(stats.month);
      const areaName = area?.name ?? null;
      return { version: ogVersion(issue.name, areaName, people), draw: async () => createElement(TopicCard, { name: issue.name, area: areaName, people }) };
    }
    case "state": {
      const s = stateBySlug(key);
      if (!s) return null;
      const { index } = await getLegislatorData();
      const house = index.inState(s.code).filter((m) => m.chamber === "house").length;
      const line = stateImageLine(s, house);
      return { version: ogVersion(s.name, line), draw: async () => createElement(StateCard, { name: s.name, line }) };
    }
  }
  return null;
}

export async function loader({ params, request }: Route.LoaderArgs) {
  const m = /^(.{1,120})\.png$/.exec(params.file ?? "");
  const card = m ? await findCard(params.kind ?? "", decodeURIComponent(m[1])) : null;
  if (!card) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "public, max-age=300" } });

  // One cache entry per picture: the version, not whatever ?v= the caller sent.
  const cacheKey = new Request(`${siteUrl()}/og/${params.kind}/${encodeURIComponent(m![1])}.png?v=${card.version}`);
  const cache = typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined;
  const hit = await cache?.match(cacheKey).catch(() => undefined);
  if (hit) return new Response(request.method === "HEAD" ? null : hit.body, { headers: HEADERS });

  const { renderPng } = await import("~/lib/og/render.server");
  let png: Uint8Array<ArrayBuffer>;
  try {
    png = await renderPng(await card.draw());
  } catch (err) {
    // A preview with the plain site image beats one with none. The error still reaches Sentry.
    captureException(err, { tags: { source: "server", route: "/og/:kind/:file" } });
    console.error(`og image failed: ${params.kind} ${(err as Error)?.message ?? err}`.slice(0, 300));
    return new Response(null, { status: 302, headers: { Location: "/og-default.png", "Cache-Control": "no-store" } });
  }
  const res = new Response(png, { headers: HEADERS });
  if (cache) waitUntil(cache.put(cacheKey, res.clone()).catch(() => undefined));
  return request.method === "HEAD" ? new Response(null, { headers: HEADERS }) : res;
}

async function fetchPhoto(urls: string[]) {
  const { fetchPhoto } = await import("~/lib/og/render.server");
  return fetchPhoto(urls);
}
