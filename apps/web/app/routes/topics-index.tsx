import { Link, useRouteLoaderData } from "react-router";
import type { Route } from "./+types/topics-index";
import { Page, SITE_URL } from "~/components/site";
import { env } from "~/lib/config.server";
import { topicDirectory } from "~/lib/issues.server";
import { trendingTopics } from "~/lib/trending.server";
import { activeTopicDays } from "~/lib/send-counts.server";
import { addDays, mondayOf, risingTopics } from "~/lib/trend";
import { Sparkline } from "~/components/trend-chart";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";

export function meta({ matches }: Route.MetaArgs) {
  const description = "What people are writing to Congress about this week, and every policy area Congress works on.";
  return [
    { title: "Topics: what people are writing to Congress about · Democracy.io" },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: `${SITE_URL}/topics` },
    ...siteSocialMeta("topics", { origin: siteOrigin(matches), path: "/topics", title: "What people are writing to Congress about", description }),
  ];
}

export async function loader() {
  const now = new Date();
  const [trending, directory, rising] = await Promise.all([
    trendingTopics(env.DB, { limit: 12 }),
    topicDirectory(env.DB),
    activeTopicDays(env.DB, addDays(mondayOf(now), -7 * 12))
      .then((rows) => risingTopics(rows, { now }))
      .catch(() => []),
  ]);
  return { trending, directory, rising };
}

export function headers() {
  return { "Cache-Control": "public, max-age=300, s-maxage=900" };
}

export default function Topics({ loaderData }: Route.ComponentProps) {
  const { trending, directory, rising } = loaderData;
  const root = useRouteLoaderData("root") as { reports?: boolean } | undefined;
  return (
    <Page>
      <main className="mx-auto max-w-[1180px] px-6 pt-12 pb-20">
        <h1 className="font-display text-[clamp(2rem,5vw,2.75rem)] font-bold">Topics</h1>
        <p className="mt-2 max-w-2xl text-lg text-body">
          What people are writing to Congress about. Counts only appear once at least five people have written, and never
          show who wrote. {root?.reports && <Link to="/reports">Read the monthly reports</Link>}
        </p>

        <section className="mt-10" aria-labelledby="trending">
          <h2 id="trending" className="font-display text-2xl font-semibold">Trending this week</h2>
          {trending.length === 0 ? (
            <p className="mt-3 text-body">Nothing is trending yet. Topics show up here once enough people write about them in a week.</p>
          ) : (
            <ol className="mt-4 flex flex-wrap gap-3">
              {trending.map((t) => (
                <li key={t.slug}>
                  <Link
                    to={`/topics/${t.slug}`}
                    className="inline-flex items-center gap-2 rounded-full border border-line bg-sand px-4 py-2.5 text-[15px] font-medium text-ink no-underline hover:border-field"
                  >
                    {t.name}
                    <span className="text-muted">{t.count.toLocaleString("en-US")}</span>
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </section>

        {rising.length > 0 && (
          <section className="mt-12" aria-labelledby="rising">
            <h2 id="rising" className="font-display text-2xl font-semibold">Rising</h2>
            <p className="mt-1 text-[15px] text-muted">More people writing each week over the last four weeks than in the two months before.</p>
            <ol className="mt-4 grid max-w-4xl grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-x-8">
              {rising.map((t) => (
                <li key={t.slug} className="border-b border-line">
                  <Link
                    to={`/topics/${t.slug}`}
                    className="flex min-h-[56px] items-center gap-4 py-2 text-ink no-underline hover:[&_.name]:underline"
                  >
                    <span className="name min-w-0 flex-1 text-[16px] font-medium">{t.name}</span>
                    <Sparkline values={t.spark} />
                    <span className="w-[64px] shrink-0 text-right text-[14px] font-semibold text-ink tabular-nums">
                      {t.change === null ? (
                        "New"
                      ) : (
                        <>
                          <span aria-hidden="true">↑ </span>
                          <span className="sr-only">up </span>
                          {t.change.toLocaleString("en-US")}%
                        </>
                      )}
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          </section>
        )}

        <section className="mt-12" aria-labelledby="all">
          <h2 id="all" className="font-display text-2xl font-semibold">All policy areas</h2>
          <p className="mt-1 text-[15px] text-muted">People writing in the last 30 days.</p>
          <ul className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-x-8 gap-y-5">
            {directory.map((a) => (
              <li key={a.slug}>
                <Link to={`/topics/${a.slug}`} className="text-[17px] font-medium">{a.name}</Link>
                {a.people > 0 && <span className="ml-2 text-sm text-muted">{a.people.toLocaleString("en-US")}</span>}
                {a.issues.length > 0 && (
                  <ul className="mt-1.5 flex flex-col gap-1 border-l border-line pl-3 text-[15px]">
                    {a.issues.slice(0, 5).map((i) => (
                      <li key={i.slug}>
                        <Link to={`/topics/${i.slug}`} className="text-body">{i.name}</Link>
                        {i.people > 0 && <span className="ml-2 text-sm text-muted">{i.people.toLocaleString("en-US")}</span>}
                      </li>
                    ))}
                    {a.issues.length > 5 && (
                      <li><Link to={`/topics/${a.slug}`} className="text-sm">{a.issues.length - 5} more</Link></li>
                    )}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </section>
      </main>
    </Page>
  );
}
