import { Link } from "react-router";
import type { Route } from "./+types/campaigns-index";
import { Page, SITE_URL, buttonDark } from "~/components/site";
import { env } from "~/lib/config.server";
import { browseCampaigns } from "~/lib/campaigns.server";
import { CampaignCard } from "~/components/campaign-card";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";

export function meta({ matches }: Route.MetaArgs) {
  const description = "Join a campaign: start from a letter someone else wrote, add why it matters to you, and send it to your own legislators.";
  return [
    { title: "Campaigns · Democracy.io" },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: `${SITE_URL}/campaigns` },
    ...siteSocialMeta("campaigns", { origin: siteOrigin(matches), path: "/campaigns", title: "Campaigns on Democracy.io", description }),
  ];
}

export async function loader() {
  return { campaigns: await browseCampaigns(env.DB) };
}

export default function Campaigns({ loaderData }: Route.ComponentProps) {
  return (
    <Page>
      <main className="mx-auto max-w-[1180px] px-6 pt-12 pb-20">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-[clamp(2rem,5vw,2.75rem)] font-bold">Campaigns</h1>
            <p className="mt-2 max-w-2xl text-lg text-body">Start from a letter someone else wrote, add why it matters to you, and send it to your own legislators.</p>
          </div>
          <Link to="/campaigns/new" className={buttonDark}>Start a campaign</Link>
        </div>
        {loaderData.campaigns.length === 0 ? (
          <p className="mt-10 text-lg text-body">No campaigns yet. <Link to="/campaigns/new">Start the first one</Link>.</p>
        ) : (
          <div className="mt-8 grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-5">
            {loaderData.campaigns.map((c) => (
              <CampaignCard key={c.slug} c={c} />
            ))}
          </div>
        )}
      </main>
    </Page>
  );
}
