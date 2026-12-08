import { data, Form, Link, redirect, useNavigation } from "react-router";
import type { Route } from "./+types/home";
import { ErrorList, Page, SITE_URL, buttonOutline, buttonPrimary, inputClass, labelClass } from "~/components/site";
import { env } from "~/lib/config.server";
import { AddressError } from "~/lib/address.server";
import { lookupAddress, signAddress, clientIp } from "~/lib/flow.server";
import { hit } from "~/lib/rate-limit.server";
import { hashIp } from "~/lib/crypto.server";
import { trendingTopics, trendingCampaigns } from "~/lib/trending.server";
import { getIssueBySlug } from "~/lib/issues.server";
import { CampaignCard } from "~/components/campaign-card";

export function meta({}: Route.MetaArgs) {
  const description = "Write to your representative and senators in two minutes. Free and nonpartisan, and we never sell your information.";
  return [
    { title: "democracy.io: write to Congress in two minutes" },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: `${SITE_URL}/` },
    { property: "og:title", content: "Write to Congress in two minutes" },
    { property: "og:description", content: description },
  ];
}

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const topicSlug = url.searchParams.get("topic");
  const topic = topicSlug ? await getIssueBySlug(env.DB, topicSlug).catch(() => null) : null;
  const [topics, campaigns] = await Promise.all([
    trendingTopics(env.DB, { limit: 8 }).catch(() => []),
    trendingCampaigns(env.DB, { limit: 3 }).catch(() => []),
  ]);
  return {
    topics,
    campaigns,
    topic: topic && topic.status === "active" ? { slug: topic.slug, name: topic.name } : null,
    deleted: url.searchParams.get("deleted") === "1",
  };
}

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const street = String(form.get("street") ?? "").trim();
  const city = String(form.get("city") ?? "").trim();
  const zip = String(form.get("zip") ?? "").trim();
  // Only pass through the parameters /write understands.
  const passed = new URLSearchParams(String(form.get("next") ?? ""));
  const next = new URLSearchParams([...passed].filter(([k, v]) => ["c", "to", "mode", "topic"].includes(k) && /^[\w-]{1,80}$/.test(v))).toString();
  const values = { street, city, zip };
  if (!street || !/^\d{5}(-\d{4})?$/.test(zip)) {
    return data({ errors: ["Enter your street address and a 5-digit ZIP code."], values, choices: null, next }, { status: 400 });
  }
  const ipKey = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (ipKey && !(await hit(env.DB, `addr:${ipKey}`, { limit: 30, windowSeconds: 3600 })).ok) {
    return data({ errors: ["Too many lookups from your connection. Please try again in an hour."], values, choices: null, next }, { status: 429 });
  }
  let found;
  try {
    found = await lookupAddress({ street, city, zip });
  } catch (err) {
    const msg = err instanceof AddressError ? "We couldn't check that address right now. Please try again in a minute." : "Something went wrong.";
    return data({ errors: [msg], values, choices: null, next }, { status: 502 });
  }
  if (found.length === 0) {
    return data(
      { errors: ["We couldn't find that address. Check the street number and ZIP, and include an apartment number if you have one."], values, choices: null, next },
      { status: 400 },
    );
  }
  const tokens = await Promise.all(found.map((a) => signAddress(a)));
  const target = (t: string) => `/write?a=${encodeURIComponent(t)}${next ? `&${next}` : ""}`;
  if (found.length === 1) throw redirect(target(tokens[0]));
  return { errors: null, values, next, choices: found.map((a, i) => ({ label: a.address, href: target(tokens[i]) })) };
}

export default function Home({ loaderData, actionData }: Route.ComponentProps) {
  const nav = useNavigation();
  const busy = nav.state !== "idle" && nav.formMethod === "POST";
  const values = actionData?.values;
  return (
    <Page>
      <section className="bg-sand">
        <div className="mx-auto flex max-w-[1180px] flex-wrap items-center gap-12 px-6 pt-16 pb-14 md:pt-[72px] md:pb-16">
          <div className="min-w-0 flex-[1_1_480px]">
            <p className="mb-3.5 text-sm font-semibold tracking-[0.06em] text-link uppercase">Free · nonpartisan · we never sell your data</p>
            <h1 className="font-display text-[clamp(2.5rem,6vw,3.75rem)] leading-[1.04] font-bold tracking-[-0.02em]">
              Write to Congress in <span className="text-grad">two minutes.</span>
            </h1>
            <p className="mt-5 max-w-[560px] text-[19px] leading-relaxed text-body">
              Enter your address. We find your representative and both senators, help you say it in your own words, and deliver it to their
              official inboxes.
            </p>
          </div>
          <Form method="post" action="/?index" className="flex min-w-0 flex-[1_1_420px] flex-col gap-3.5 rounded-[14px] border border-line bg-white p-7 shadow-sm" aria-labelledby="who-h">
            <h2 id="who-h" className="font-display text-xl font-semibold">Who represents you?</h2>
            {loaderData.deleted && <p role="status" className="rounded-lg bg-tint px-3 py-2 text-[15px] text-ink">Your account and its data have been deleted.</p>}
            {loaderData.topic && (
              <p className="text-[15px] text-body">
                Writing about <strong className="text-ink">{loaderData.topic.name}</strong>. Enter your address to start.
              </p>
            )}
            <input type="hidden" name="next" value={actionData?.next ?? (loaderData.topic ? `topic=${loaderData.topic.slug}` : "")} />
            <ErrorList errors={actionData?.errors} />
            {actionData?.choices && (
              <div className="flex flex-col gap-2" role="status">
                <p className="text-[15px] font-semibold">Which of these is your address?</p>
                {actionData.choices.map((c) => (
                  <Link key={c.href} to={c.href} className={buttonOutline + " text-left"}>
                    {c.label}
                  </Link>
                ))}
              </div>
            )}
            <label className={labelClass}>
              Street address
              <input id="street" name="street" required autoComplete="street-address" placeholder="1600 Pennsylvania Ave" defaultValue={values?.street} className={inputClass} />
            </label>
            <div className="flex flex-wrap gap-3">
              <label className={`${labelClass} flex-[2_1_160px]`}>
                City
                <input name="city" autoComplete="address-level2" placeholder="Washington" defaultValue={values?.city} className={inputClass} />
              </label>
              <label className={`${labelClass} flex-[1_1_100px]`}>
                ZIP
                <input name="zip" required inputMode="numeric" autoComplete="postal-code" placeholder="20500" pattern="[0-9]{5}(-[0-9]{4})?" defaultValue={values?.zip} className={inputClass} />
              </label>
            </div>
            <button type="submit" className={buttonPrimary} disabled={busy}>
              {busy ? "Finding your legislators…" : "Find my legislators"}
            </button>
            <p className="text-sm text-muted">No account needed.</p>
          </Form>
        </div>
      </section>

      <section className="mx-auto max-w-[1180px] px-6 pt-14 pb-2">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-4">
          {[
            { to: "#street", title: "Send one message", body: "Write about anything. Not sure what to say? We'll ask a few questions to help you find your words." },
            { to: "/campaigns", title: "Join a campaign", body: "Start from a letter someone else wrote, then add why it matters to you." },
            { to: "/campaigns/new", title: "Start a campaign", body: "Write the letter once, share the link, and watch others add their voices." },
          ].map((c) => (
            <Link key={c.title} to={c.to} className="flex flex-col gap-2 rounded-xl border border-line p-[22px] text-ink no-underline hover:border-field hover:bg-sand">
              <span className="font-display text-[19px] font-semibold">{c.title}</span>
              <span className="text-[15px] leading-normal text-muted">{c.body}</span>
            </Link>
          ))}
        </div>
      </section>

      {loaderData.topics.length > 0 && (
        <section className="mx-auto max-w-[1180px] px-6 pt-12 pb-2" aria-labelledby="trend-h">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 id="trend-h" className="font-display text-[30px] font-semibold">Trending this week</h2>
            <Link to="/topics" className="text-[15px]">All topics</Link>
          </div>
          <ul className="mt-5 flex flex-wrap gap-2.5">
            {loaderData.topics.map((t) => (
              <li key={t.slug}>
                <Link to={`/topics/${t.slug}`} className="inline-flex items-center gap-2 rounded-full border border-line bg-sand px-4 py-2.5 text-[15px] font-medium text-ink no-underline hover:border-field">
                  {t.name}
                  <span className="font-normal text-muted">{t.count.toLocaleString()}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {loaderData.campaigns.length > 0 && (
        <section className="mx-auto max-w-[1180px] px-6 pt-12 pb-18" aria-labelledby="camp-h">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 id="camp-h" className="font-display text-[30px] font-semibold">Campaigns gaining momentum</h2>
            <Link to="/campaigns" className="text-[15px]">Browse campaigns</Link>
          </div>
          <div className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(280px,1fr))] gap-5">
            {loaderData.campaigns.map((c) => (
              <CampaignCard key={c.slug} c={c} />
            ))}
          </div>
        </section>
      )}
      <div className="h-12" />
    </Page>
  );
}

