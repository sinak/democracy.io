import { SITE_URL } from "~/components/site";

export function loader({ request }: { request: Request }) {
  // Only production should be indexed; previews and staging stay out of search.
  const host = new URL(request.url).hostname;
  const production = host === "democracy.io" || host === "www.democracy.io";
  const body = production
    ? `User-agent: *\nDisallow: /api/\nDisallow: /account\nSitemap: ${SITE_URL}/sitemap.xml\n`
    : "User-agent: *\nDisallow: /\n";
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}
