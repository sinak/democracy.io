import { US_STATES, legislatorPath } from "@dio/core";
import { env } from "cloudflare:workers";
import { SITE_URL } from "~/components/site";
import { listReports } from "~/lib/reports.server";
import { getLegislatorData } from "~/lib/legislators.server";

function escapeXml(s: string) {
  return s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
}

export async function loader() {
  const { index } = await getLegislatorData();
  const campaigns = await env.DB.prepare(
    "SELECT slug, updated_at FROM campaigns WHERE status = 'published' AND moderation_status = 'approved' AND (ends_at IS NULL OR ends_at > ?) ORDER BY updated_at DESC LIMIT 5000",
  )
    .bind(new Date().toISOString())
    .all<{ slug: string; updated_at: string }>()
    .then((r) => r.results)
    .catch(() => []);

  const topics = await env.DB.prepare("SELECT slug FROM issues WHERE status = 'active' ORDER BY kind DESC, name")
    .all<{ slug: string }>()
    .then((r) => r.results)
    .catch(() => []);

  const reports = await listReports(env.DB).catch(() => []);
  const urls: Array<{ loc: string; lastmod?: string }> = [
    { loc: `${SITE_URL}/` },
    { loc: `${SITE_URL}/legislators` },
    ...US_STATES.map((s) => ({ loc: `${SITE_URL}/legislators/${s.slug}` })),
    ...index.all.map((l) => ({ loc: SITE_URL + legislatorPath(l) })),
    { loc: `${SITE_URL}/topics` },
    { loc: `${SITE_URL}/campaigns` },
    { loc: `${SITE_URL}/assistants` },
    { loc: `${SITE_URL}/embed-code` },
    { loc: `${SITE_URL}/about` },
    ...(reports.length ? [{ loc: SITE_URL + "/reports" }] : []),
    ...reports.map(r => ({ loc: SITE_URL + "/reports/" + r.month, lastmod: r.updated_at.slice(0, 10) })),
    ...topics.map((t) => ({ loc: `${SITE_URL}/topics/${t.slug}` })),
    ...campaigns.map((c) => ({ loc: `${SITE_URL}/c/${c.slug}`, lastmod: c.updated_at.slice(0, 10) })),
  ];
  const body =
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls
      .map((u) => `  <url><loc>${escapeXml(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}</url>`)
      .join("\n") +
    "\n</urlset>\n";
  return new Response(body, {
    headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600, s-maxage=3600" },
  });
}
