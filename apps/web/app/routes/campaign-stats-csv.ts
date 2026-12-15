// The organizer's results as a CSV file (routes/campaign-stats.tsx links here): the same counts, one section per table.
import { data } from "react-router";
import type { Route } from "./+types/campaign-stats-csv";
import { env } from "~/lib/config.server";
import { requireUser } from "~/lib/auth.server";
import { getCampaignBySlug } from "~/lib/campaigns.server";
import { campaignStats } from "~/lib/campaign-stats.server";
import { campaignStatsCsv } from "~/lib/campaign-stats.server";

export async function loader({ params, request }: Route.LoaderArgs) {
  const user = await requireUser(env.DB, request);
  const c = await getCampaignBySlug(env.DB, params.slug);
  if (!c || c.organizer_user_id !== user.id) throw data(null, { status: 404 });
  const s = await campaignStats(env.DB, c);
  const csv = campaignStatsCsv(s);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${c.slug.slice(0, 60)}-results.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
