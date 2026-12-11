import { data, Link } from "react-router";
import type { Route } from "./+types/profile";
import { Page, SITE_URL } from "~/components/site";
import { env } from "~/lib/config.server";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";

export async function loader({ params }: Route.LoaderArgs) {
  const p = await env.DB.prepare(
    `SELECT user_id, handle, display_name, bio, visibility, show_topics, show_campaigns, show_letters, moderation_status
     FROM profiles WHERE handle = ?`,
  )
    .bind(params.handle.toLowerCase())
    .first<{ user_id: string; handle: string; display_name: string | null; bio: string | null; visibility: string; show_topics: number; show_campaigns: number; show_letters: number; moderation_status: string }>();
  if (!p || !p.visibility || p.visibility === "private") throw data(null, { status: 404 });
  const full = p.visibility === "public";
  const hiddenText = p.moderation_status === "blocked";
  const [topics, campaigns, letters] = await Promise.all([
    full || p.show_topics
      ? env.DB.prepare(
          `SELECT i.name, i.slug, count(DISTINCT mt.batch_id) AS n FROM message_topics mt
           JOIN message_submissions ms ON ms.id = mt.submission_id
           JOIN issues i ON i.id = mt.issue_id AND i.status = 'active'
           WHERE ms.user_id = ? GROUP BY i.id ORDER BY n DESC LIMIT 8`,
        ).bind(p.user_id).all<{ name: string; slug: string; n: number }>().then((r) => r.results)
      : [],
    full || p.show_campaigns
      ? env.DB.prepare("SELECT slug, title FROM campaigns WHERE organizer_user_id = ? AND status = 'published' AND moderation_status <> 'blocked' ORDER BY created_at DESC")
          .bind(p.user_id).all<{ slug: string; title: string }>().then((r) => r.results)
      : [],
    full || p.show_letters
      ? env.DB.prepare(
          `SELECT ms.batch_id, ms.subject, max(ms.submitted_at) AS at, c.slug, c.title FROM message_submissions ms
           LEFT JOIN campaigns c ON c.id = ms.campaign_id
           WHERE ms.user_id = ? AND ms.is_public = 1 AND ms.moderation_status = 'approved'
           GROUP BY ms.batch_id ORDER BY at DESC LIMIT 20`,
        ).bind(p.user_id).all<{ batch_id: string; subject: string; at: string; slug: string | null; title: string | null }>().then((r) => r.results)
      : [],
  ]);
  return {
    handle: p.handle,
    name: hiddenText ? p.handle : (p.display_name ?? p.handle),
    bio: hiddenText ? null : p.bio,
    topics,
    campaigns,
    letters,
    limited: p.moderation_status !== "approved",
  };
}

export function meta({ loaderData: d, matches }: Route.MetaArgs) {
  if (!d) return [{ title: "Profile not found · Democracy.io" }];
  return [
    { title: `${d.name} on Democracy.io` },
    { tagName: "link", rel: "canonical", href: `${SITE_URL}/u/${d.handle}` },
    ...siteSocialMeta("campaigns", {
      origin: siteOrigin(matches),
      path: `/u/${d.handle}`,
      type: "profile",
      title: `${d.name} on Democracy.io`,
      // A bio only once the review has approved the profile, as with search indexing.
      description: !d.limited && d.bio ? d.bio.replace(/\s+/g, " ").trim().slice(0, 200) : `Campaigns and letters to Congress from ${d.name} on Democracy.io.`,
    }),
    // Profiles aren't search-indexed until the AI review approves them.
    ...(d.limited ? [{ name: "robots", content: "noindex" }] : []),
  ];
}

export default function Profile({ loaderData: d }: Route.ComponentProps) {
  return (
    <Page>
      <main className="mx-auto flex max-w-[760px] flex-col gap-8 px-6 pt-12 pb-20">
        <div>
          <h1 className="font-display text-4xl font-bold">{d.name}</h1>
          {d.bio && <p className="mt-3 text-lg whitespace-pre-line text-body">{d.bio}</p>}
        </div>
        {d.topics.length > 0 && (
          <section>
            <h2 className="font-display text-xl font-semibold">Writes about</h2>
            <ul className="mt-3 flex flex-wrap gap-2">
              {d.topics.map((t) => (
                <li key={t.slug}>
                  <Link to={`/topics/${t.slug}`} className="inline-block rounded-full border border-line bg-sand px-3.5 py-2 text-[15px] text-ink no-underline">{t.name}</Link>
                </li>
              ))}
            </ul>
          </section>
        )}
        {d.campaigns.length > 0 && (
          <section>
            <h2 className="font-display text-xl font-semibold">Campaigns started</h2>
            <ul className="mt-3 flex flex-col gap-2">
              {d.campaigns.map((c) => <li key={c.slug}><Link to={`/c/${c.slug}`}>{c.title}</Link></li>)}
            </ul>
          </section>
        )}
        {d.letters.length > 0 && (
          <section>
            <h2 className="font-display text-xl font-semibold">Public letters</h2>
            <ul className="mt-3 flex flex-col gap-2">
              {d.letters.map((l) => (
                <li key={l.batch_id}>
                  {l.subject}
                  {l.slug && <> · <Link to={`/c/${l.slug}`}>{l.title}</Link></>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {!d.topics.length && !d.campaigns.length && !d.letters.length && <p className="text-body">Nothing public yet.</p>}
      </main>
    </Page>
  );
}
