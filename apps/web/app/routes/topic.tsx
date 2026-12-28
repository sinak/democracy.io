import { useEffect } from "react";
import { isRouteErrorResponse, Link, redirect } from "react-router";
import { stateByCode } from "@dio/core";
import type { Route } from "./+types/topic";
import { Breadcrumbs, JsonLd, SITE_URL, SiteFooter, SiteHeader, buttonOutline, buttonPrimary } from "~/components/site";
import { CampaignCard } from "~/components/campaign-card";
import { env } from "~/lib/config.server";
import { reportError } from "~/lib/report-error";
import { MIN_PUBLIC_COUNT } from "~/lib/constants";
import { NewsBox } from "~/components/writing-help";
import { briefFor } from "~/lib/news.server";
import { campaignsForTopic, getIssue, getIssueBySlug, issuesInArea, topicStats } from "~/lib/issues.server";
import { topicDays } from "~/lib/send-counts.server";
import { buildTrends, type Trends } from "~/lib/trend";
import { TrendChart } from "~/components/trend-chart";
import { siteOrigin, socialMeta, topicImagePath } from "~/lib/og/meta";

export async function loader({ params }: Route.LoaderArgs) {
  const issue = await getIssueBySlug(env.DB, params.slug);
  if (issue?.status === "merged" && issue.merged_into) {
    const target = await getIssue(env.DB, issue.merged_into);
    if (target) throw redirect(`/topics/${target.slug}`, 301);
  }
  if (!issue || issue.status !== "active") throw new Response("Not found", { status: 404 });
  const noTrend: Trends = { year: null, all: null };
  const [stats, campaigns, children, area, brief, trends] = await Promise.all([
    topicStats(env.DB, issue),
    campaignsForTopic(env.DB, issue),
    issue.kind === "policy_area" ? issuesInArea(env.DB, issue.id) : Promise.resolve([]),
    issue.policy_area_id ? getIssue(env.DB, issue.policy_area_id) : Promise.resolve(null),
    briefFor(env.DB, issue.id).catch(() => null),
    topicDays(env.DB, issue)
      .then((rows) => buildTrends(rows))
      .catch(() => noTrend),
  ]);
  return {
    topic: { id: issue.id, slug: issue.slug, name: issue.name, kind: issue.kind },
    area: area ? { slug: area.slug, name: area.name } : null,
    stats: { ...stats, topStates: stats.topStates.map((s) => ({ ...s, name: stateByCode(s.state)?.name ?? s.state })) },
    campaigns,
    children,
    trends,
    news: brief ? { name: brief.name, slug: brief.slug, summary: brief.summary, sources: brief.sources, generatedAt: brief.generatedAt } : null,
  };
}

export function headers() {
  return { "Cache-Control": "public, max-age=300, s-maxage=900" };
}

function describe(d: Route.ComponentProps["loaderData"]) {
  const { topic, stats } = d;
  return stats.month > 0
    ? `${stats.month.toLocaleString("en-US")} people wrote to Congress about ${topic.name.toLowerCase()} in the last 30 days. Write to your own senators and representative in two minutes.`
    : `Write to your senators and representative about ${topic.name.toLowerCase()} in two minutes. Free and nonpartisan.`;
}

export function meta({ loaderData: d, matches }: Route.MetaArgs) {
  if (!d) return [{ title: "Topic not found · Democracy.io" }];
  return [
    { title: `Write to Congress about ${d.topic.name} · Democracy.io` },
    { name: "description", content: describe(d) },
    { tagName: "link", rel: "canonical", href: `${SITE_URL}/topics/${d.topic.slug}` },
    ...socialMeta({
      origin: siteOrigin(matches),
      path: `/topics/${d.topic.slug}`,
      title: `Write to Congress about ${d.topic.name}`,
      description: describe(d),
      image: topicImagePath({ slug: d.topic.slug, name: d.topic.name, area: d.area?.name ?? null, month: d.stats.month }),
      imageAlt: `Write to Congress about ${d.topic.name} on Democracy.io`,
    }),
  ];
}

export default function Topic({ loaderData: d }: Route.ComponentProps) {
  const { topic, area, stats, campaigns, children } = d;
  const crumbs = [{ label: "Topics", to: "/topics" }, ...(area ? [{ label: area.name, to: `/topics/${area.slug}` }] : []), { label: topic.name }];
  return (
    <div className="min-h-screen font-sans">
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: crumbs.map((c, i) => ({
            "@type": "ListItem",
            position: i + 1,
            name: c.label,
            item: `${SITE_URL}${c.to ?? `/topics/${topic.slug}`}`,
          })),
        }}
      />
      <SiteHeader>
        <Breadcrumbs items={crumbs} />
      </SiteHeader>
      <main id="content" tabIndex={-1} className="mx-auto max-w-[1180px] px-6 pt-10 pb-18 outline-none">
        {area && <p className="text-sm font-semibold text-link">{area.name}</p>}
        <h1 className="font-display text-[clamp(2rem,5vw,2.75rem)] leading-tight font-bold">{topic.name}</h1>

        <div className="mt-4 max-w-2xl text-lg text-body">
          {stats.month > 0 ? (
            <p>
              <strong className="text-ink">{stats.month.toLocaleString("en-US")} people</strong> wrote to Congress about this in the
              last 30 days{stats.week > 0 ? <>, {stats.week.toLocaleString("en-US")} of them this week</> : null}.
            </p>
          ) : (
            <p>Fewer than {MIN_PUBLIC_COUNT} people wrote about this in the last 30 days. Yours could be one of the first.</p>
          )}
          {stats.topStates.length > 0 && (
            <p className="mt-2 text-[15px] text-muted">
              Most from {stats.topStates.map((s) => s.name).join(", ")}.
            </p>
          )}
        </div>

        {d.news && (
          <div className="mt-6 max-w-2xl">
            <NewsBox news={d.news} onTopicPage />
          </div>
        )}

        <div className="mt-7 flex flex-wrap gap-3">
          <Link to={`/?topic=${topic.slug}#start`} className={buttonPrimary}>Write to your legislators</Link>
          <Link to={`/campaigns/new?topic=${topic.id}`} className={buttonOutline}>Start a campaign on this</Link>
        </div>

        {(d.trends.year || d.trends.all) && (
          <div className="mt-12 max-w-3xl">
            <TrendChart
              key={topic.id}
              id="over-time"
              title="People writing about this over time"
              trends={d.trends}
              noun="people"
              note={`Everyone who wrote to Congress about ${topic.name.toLowerCase()} through Democracy.io.`}
            />
          </div>
        )}

        {children.length > 0 && (
          <section className="mt-12" aria-labelledby="specific">
            <h2 id="specific" className="font-display text-2xl font-semibold">Specific issues</h2>
            <ul className="mt-4 flex flex-wrap gap-3">
              {children.map((c) => (
                <li key={c.slug}>
                  <Link
                    to={`/topics/${c.slug}`}
                    className="inline-flex rounded-full border border-line bg-sand px-4 py-2.5 text-[15px] font-medium text-ink no-underline hover:border-field"
                  >
                    {c.name}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="mt-12" aria-labelledby="campaigns">
          <h2 id="campaigns" className="font-display text-2xl font-semibold">Campaigns</h2>
          {campaigns.length === 0 ? (
            <p className="mt-3 text-body">
              No campaigns on this yet. <Link to={`/campaigns/new?topic=${topic.id}`}>Start one</Link> and others can send your
              letter to their own legislators.
            </p>
          ) : (
            <div className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-5">
              {campaigns.map((c) => (
                <CampaignCard key={c.slug} c={c} />
              ))}
            </div>
          )}
        </section>

        <section className="mt-12 max-w-2xl" aria-labelledby="how">
          <h2 id="how" className="font-display text-2xl font-semibold">How it works</h2>
          <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-body">
            <li>Enter your address so we can find your two senators and your representative.</li>
            <li>Write your message, or let us help you find your words.</li>
            <li>We deliver it through each office's own contact form, the same way they expect to hear from constituents.</li>
          </ol>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  // This page says "not found" for anything, so a real bug would otherwise go unreported in the browser.
  useEffect(() => {
    if (!isRouteErrorResponse(error)) reportError(error);
  }, [error]);
  return (
    <div className="min-h-screen font-sans" data-visit-error="">
      <SiteHeader />
      <main id="content" tabIndex={-1} className="mx-auto max-w-[1180px] px-6 pt-12 pb-20 outline-none">
        <h1 className="font-display text-3xl font-bold">We couldn't find that topic</h1>
        <p className="mt-3 text-lg text-body">
          It may have been renamed. See <Link to="/topics">all topics</Link>.
        </p>
      </main>
      <SiteFooter />
    </div>
  );
}
