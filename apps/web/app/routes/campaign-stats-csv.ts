// The organizer's results as a CSV file (routes/campaign-stats.tsx links here): the same counts, one section per table.
import { data } from "react-router";
import type { Route } from "./+types/campaign-stats-csv";
import { env } from "~/lib/config.server";
import { requireUser } from "~/lib/auth.server";
import { getCampaignBySlug } from "~/lib/campaigns.server";
import { campaignStats } from "~/lib/campaign-stats.server";
import { csvCell } from "~/lib/csv";

export async function loader({ params, request }: Route.LoaderArgs) {
  const user = await requireUser(env.DB, request);
  const c = await getCampaignBySlug(env.DB, params.slug);
  if (!c || c.organizer_user_id !== user.id) throw data(null, { status: 404 });
  const s = await campaignStats(env.DB, c);
  const rows: Array<Array<string | number>> = [
    ["Totals"],
    ["Sends (each time someone wrote, if any office got it or will)", s.sends],
    ["Letters delivered", s.delivered],
    ["Letters on the way", s.onTheWay],
    ["Letters that didn't go through", s.failed],
    [],
    [`Day (${s.timeZone})`, "Sends"],
    ...s.days.map((d) => [d.day, d.sends]),
    [],
    s.senate ? ["State", "Sends", "Letters to senators (delivered or on the way)"] : ["State", "Sends"],
    ...s.states.map((r) => (s.senate ? [r.state, r.sends, r.senateLetters] : [r.state, r.sends])),
    ...(s.districts.length
      ? [[], ["District", "Representative", "Sends", "Letters to representative (delivered or on the way)"], ...s.districts.map((r) => [r.district, r.representative ?? "", r.sends, r.houseLetters])]
      : []),
  ];
  const csv = rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${c.slug.slice(0, 60)}-results.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
