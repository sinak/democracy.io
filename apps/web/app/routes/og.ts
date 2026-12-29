/**
 * Share images for link previews: /og/<kind>/<key>.png (lib/og/meta.ts makes the URLs,
 * docs/link-previews.md explains them).
 *
 * Only real, public things get an image (a fixed page card, an approved campaign, a sitting
 * legislator, an active topic, a state), and only under their exact key, so nobody can make
 * us draw text of their choosing or force a fresh render by spelling a URL differently.
 * Each image is drawn once per version and kept in Cloudflare's cache.
 */
import { createElement, type ReactElement } from "react";
import { getReport } from "~/lib/reports.server";
import { hasEnded } from "~/lib/campaign-end";
import { waitUntil } from "cloudflare:workers";
import { captureException } from "@sentry/cloudflare";
import { stateBySlug } from "@dio/core";
import { monthName } from "~/components/report";
import type { Route } from "./+types/og";
import { env, siteUrl } from "~/lib/config.server";
import { getCampaignBySlug, campaignCount, publicOrganizer } from "~/lib/campaigns.server";
import { getIssue, getIssueBySlug, topicStats } from "~/lib/issues.server";
import { getLegislatorData } from "~/lib/legislators.server";
import { legislatorCardText } from "~/lib/legislator-page";
import {
  SITE_CARDS,
  reportImageLine,
  campaignHasImage,
  campaignImageFields,
  campaignImageVersion,
  ogImagePath,
  ogVersion,
  roundedCount,
  siteImageVersion,
  stateImageLine,
  type SiteCard as SiteCardKey,
} from "~/lib/og/meta";
import { CampaignCard, LegislatorCard, SiteCard, StateCard, TopicCard } from "~/lib/og/cards";

// A day in browsers, a week at the edge; a changed picture gets a new URL anyway.
const LONG = "public, max-age=86400, s-maxage=604800, stale-while-revalidate=604800";
// Campaigns can be taken down, and a missing portrait may only be a slow host: keep those briefly.
const SHORT = "public, max-age=3600, s-maxage=3600";

type Drawn = { card: ReactElement; keep?: boolean };
type Card = {
  /** The key exactly as our own pages spell it: any other spelling is a 404. */
  key: string;
  version: string;
  cacheControl: string;
  draw: () => Promise<Drawn>;
};
type Found = Card | { redirect: string } | null;

const KEY = /^[A-Za-z0-9-]{1,100}$/;

async function findCard(kind: string, key: string): Promise<Found> {
  switch (kind) {
    case "report": {
      const report = await getReport(env.DB, key);
      if (!report) return null;
      const { headline, dek } = report;
      return {
        key, version: ogVersion(key, headline, reportImageLine(dek)), cacheControl: SHORT,
        draw: async () => ({ card: createElement(SiteCard, { report: true, eyebrow: "Monthly report · " + monthName(key), headline, sub: reportImageLine(dek) }) }),
      };
    }
    case "site": {
      if (!Object.hasOwn(SITE_CARDS, key)) return null;
      const c = SITE_CARDS[key as SiteCardKey];
      return { key, version: siteImageVersion(key as SiteCardKey), cacheControl: LONG, draw: async () => ({ card: createElement(SiteCard, c) }) };
    }
    case "campaign": {
      const c = await getCampaignBySlug(env.DB, key);
      if (!c || !campaignHasImage({ status: c.status, moderation: c.moderation_status })) return null;
      const [count, issue, organizer] = await Promise.all([
        campaignCount(env.DB, c.id),
        c.issue_id ? getIssue(env.DB, c.issue_id) : Promise.resolve(null),
        publicOrganizer(env.DB, c),
      ]);
      const image = {
        slug: c.slug,
        title: c.title,
        summary: c.summary,
        topic: issue?.name ?? null,
        organizer: organizer?.reviewed ? organizer.name : null,
        people: count.people,
        goal: c.goal,
        // Same as the campaign page: past its end date reads as ended.
        status: c.status === "published" && hasEnded(c.ends_at) ? "archived" : c.status,
      };
      return {
        key: c.slug,
        version: campaignImageVersion(image),
        cacheControl: SHORT,
        draw: async () => ({ card: createElement(CampaignCard, campaignImageFields(image)) }),
      };
    }
    case "legislator": {
      const { index } = await getLegislatorData();
      const l = index.byBioguideId(key);
      if (!l) return null;
      const t = legislatorCardText(l);
      return {
        key: l.bioguideId,
        version: ogVersion(l.bioguideId, t.name, t.role, t.detail, t.cta),
        cacheControl: LONG,
        draw: async () => {
          const { fetchPhoto } = await import("~/lib/og/render.server");
          const photo = await fetchPhoto(l.bioguideId);
          // Without a portrait (a slow host, or a brand-new member), don't keep the card for long.
          return { card: createElement(LegislatorCard, { ...t, photo }), keep: Boolean(photo) };
        },
      };
    }
    case "topic": {
      const issue = await getIssueBySlug(env.DB, key);
      if (issue?.status === "merged" && issue.merged_into) {
        const target = await getIssue(env.DB, issue.merged_into);
        return target?.status === "active" ? { redirect: `/og/topic/${target.slug}.png` } : null;
      }
      if (!issue || issue.status !== "active") return null;
      const [stats, area] = await Promise.all([
        topicStats(env.DB, issue),
        issue.policy_area_id ? getIssue(env.DB, issue.policy_area_id) : Promise.resolve(null),
      ]);
      const people = roundedCount(stats.month);
      const areaName = area?.name ?? null;
      return {
        key: issue.slug,
        version: ogVersion(issue.name, areaName, people),
        cacheControl: LONG,
        draw: async () => ({ card: createElement(TopicCard, { name: issue.name, area: areaName, people }) }),
      };
    }
    case "state": {
      const s = stateBySlug(key);
      if (!s) return null;
      const { index } = await getLegislatorData();
      const members = index.inState(s.code);
      const line = stateImageLine(s, members.filter((m) => m.chamber === "senate").length, members.filter((m) => m.chamber === "house").length);
      return { key: s.slug, version: ogVersion(s.name, line), cacheControl: LONG, draw: async () => ({ card: createElement(StateCard, { name: s.name, line }) }) };
    }
  }
  return null;
}

const notFound = () => new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "public, max-age=300" } });

/** Where a drawn image is kept: our own address, the canonical key and the version, nothing else the caller chose. */
const cacheKeyFor = (kind: string, key: string, version: string) => new Request(`${siteUrl()}/og/${kind}/${key}.png?v=${version}`);

function pngResponse(body: ArrayBuffer | Uint8Array<ArrayBuffer>, cacheControl: string, head: boolean): Response {
  return new Response(head ? null : body, {
    headers: { "Content-Type": "image/png", "Content-Length": String(body.byteLength), "Cache-Control": cacheControl, "Access-Control-Allow-Origin": "*" },
  });
}

export async function loader({ params, request }: Route.LoaderArgs) {
  // React Router has already decoded the path: the key is used exactly as it arrives.
  const kind = params.kind ?? "";
  const m = /^(.+)\.png$/.exec(params.file ?? "");
  if (!m || !KEY.test(m[1])) return notFound();
  const head = request.method === "HEAD";
  const cache = typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined;

  try {
    // Images that can't be taken down (everything but campaigns and reports): a stored copy for the ?v asked
    // for answers without a database lookup. Only versions we drew ourselves are ever stored.
    const v = new URL(request.url).searchParams.get("v");
    if (cache && v && /^[a-z0-9]{1,10}$/.test(v) && kind !== "campaign" && kind !== "report") {
      const hit = await cache.match(cacheKeyFor(kind, m[1], v)).catch(() => undefined);
      if (hit) return pngResponse(await hit.arrayBuffer(), hit.headers.get("Cache-Control") ?? LONG, head);
    }

    const card = await findCard(kind, m[1]);
    if (!card) return notFound();
    if ("redirect" in card) return new Response(null, { status: 301, headers: { Location: card.redirect } });
    if (card.key !== m[1]) return notFound();

    const cacheKey = cacheKeyFor(kind, card.key, card.version);
    const hit = await cache?.match(cacheKey).catch(() => undefined);
    if (hit) return pngResponse(await hit.arrayBuffer(), hit.headers.get("Cache-Control") ?? card.cacheControl, head);

    const { renderPng } = await import("~/lib/og/render.server");
    const drawn = await card.draw();
    const png = await renderPng(drawn.card);
    const cacheControl = drawn.keep === false ? SHORT : card.cacheControl;
    if (cache) waitUntil(cache.put(cacheKey, pngResponse(png, cacheControl, false)).catch(() => undefined));
    return pngResponse(png, cacheControl, head);
  } catch (err) {
    // A preview with the plain site image beats one with none. The error still reaches Sentry,
    // and the log gets no message: it could quote a campaign's text.
    captureException(err, { tags: { source: "server", route: "/og/[kind]/[image]" } });
    console.error(`og image failed: ${kind} ${(err as Error)?.name ?? "Error"}`);
    return new Response(null, { status: 302, headers: { Location: "/og-default.png", "Cache-Control": "no-store" } });
  }
}
