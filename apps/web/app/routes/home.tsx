import { data, Form, Link, redirect, useNavigation } from "react-router";
import type { Route } from "./+types/home";
import { ErrorList, Hemicycle, Page, Steps, SITE_URL, buttonOutline, buttonPrimary, inputClass, labelClass } from "~/components/site";
import { env } from "~/lib/config.server";
import { AddressError } from "~/lib/address.server";
import { lookupAddress, signAddress, clientIp } from "~/lib/flow.server";
import { hit } from "~/lib/rate-limit.server";
import { hashIp } from "~/lib/crypto.server";
import { trendingTopics, trendingCampaigns } from "~/lib/trending.server";
import { getIssueBySlug } from "~/lib/issues.server";
import { CampaignCard } from "~/components/campaign-card";
import { StreetAddressField } from "~/components/street-address-field";

export function meta({}: Route.MetaArgs) {
  const description = "Write to your representative and senators in two minutes. Free and nonpartisan, and we never sell your information.";
  return [
    { title: "Democracy.io: write to Congress in two minutes" },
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
      <section id="start" className="relative border-b border-line bg-sand">
        {/* Only the decoration is clipped, so the address suggestions can hang below the hero. */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <Hemicycle className="absolute bottom-[-44px] left-1/2 w-[760px] max-w-none -translate-x-1/2 text-ink/[0.06] md:bottom-[-110px] md:w-[1000px]" />
        </div>
        <div className="relative mx-auto max-w-[760px] px-5 pt-5 pb-10 sm:px-6 md:pt-11 md:pb-16">
          <div className="text-center">
            <p className="text-[12px] font-semibold tracking-[0.1em] text-link uppercase sm:text-[12.5px]">Free &amp; nonpartisan</p>
            <h1 className="mt-1.5 font-display text-[clamp(2.1rem,6.4vw,3.4rem)] leading-[1.06] font-semibold tracking-[-0.02em] text-ink sm:mt-2.5">
              Write to Congress
            </h1>
            <p className="mx-auto mt-2 max-w-[520px] text-[17px] leading-snug text-body text-balance sm:mt-3 sm:text-[19px]">
              Reach your representative and both senators in <em className="text-grad font-display font-semibold">two minutes.</em>
            </p>
          </div>

          <div className="mx-auto mt-4 mb-4 flex justify-center sm:mt-7 sm:mb-6">
            <Steps current={1} />
          </div>

          <Form
            method="post"
            action="/?index"
            className="mx-auto max-w-[580px] rounded-[8px] border border-line bg-white shadow-[0_14px_34px_-16px_rgba(43,43,46,0.16)]"
            aria-labelledby="who-h"
          >
            <div className="capitol-bar h-[4px] w-full rounded-t-[7px]" aria-hidden="true" />
            <div className="flex flex-col gap-3.5 p-5 sm:gap-4 sm:p-7">
              <h2 id="who-h" className="font-display text-[21px] font-semibold text-ink sm:text-[22px]">
                Who represents you?
              </h2>
              {loaderData.deleted && (
                <p role="status" className="rounded-[6px] border border-[#E5B8AC] bg-tint px-3.5 py-2.5 text-[15px] text-ink">
                  Your account and its data have been deleted.
                </p>
              )}
              {loaderData.topic && (
                <p className="rounded-[6px] border border-line bg-sand px-3.5 py-2.5 text-[15px] text-body">
                  Writing about <strong className="font-semibold text-ink">{loaderData.topic.name}</strong>. Enter your address to start.
                </p>
              )}
              <input type="hidden" name="next" value={actionData?.next ?? (loaderData.topic ? `topic=${loaderData.topic.slug}` : "")} />
              <ErrorList errors={actionData?.errors} />
              {actionData?.choices && (
                <div className="flex flex-col gap-2" role="status">
                  <p className="text-[15px] font-semibold text-ink">Which of these is your address?</p>
                  {actionData.choices.map((c) => (
                    <Link key={c.href} to={c.href} className={buttonOutline + " justify-start text-left"}>
                      {c.label}
                    </Link>
                  ))}
                </div>
              )}
              <StreetAddressField
                id="street"
                className={labelClass}
                inputClassName={inputClass}
                placeholder="1600 Pennsylvania Ave"
                defaultValue={values?.street}
              />
              <div className="grid grid-cols-[1.45fr_1fr] gap-3 sm:grid-cols-[1.65fr_1fr] sm:gap-3.5">
                <label className={labelClass}>
                  City
                  <input
                    name="city"
                    autoComplete="address-level2"
                    placeholder="Washington"
                    defaultValue={values?.city}
                    className={inputClass}
                  />
                </label>
                <label className={labelClass}>
                  ZIP
                  <input
                    name="zip"
                    required
                    inputMode="numeric"
                    autoComplete="postal-code"
                    placeholder="20500"
                    pattern="[0-9]{5}(-[0-9]{4})?"
                    defaultValue={values?.zip}
                    className={inputClass}
                  />
                </label>
              </div>
              <button type="submit" className={buttonPrimary + " mt-1 w-full"} disabled={busy}>
                {busy ? "Finding your legislators…" : "Find my legislators"} <span aria-hidden="true" className="ml-2">→</span>
              </button>
            </div>
            <p className="flex items-center justify-center gap-2 rounded-b-[7px] border-t border-line bg-[#F9F9FA] px-5 py-3 text-center text-[14px] text-muted sm:px-7">
              <svg width="14" height="17" viewBox="0 0 16 18" stroke="currentColor" strokeWidth="1.5" fill="none" aria-hidden="true">
                <rect x="2.5" y="8" width="11" height="8" rx="1.5" />
                <path d="M5 8V5a3 3 0 0 1 6 0v3m-3 3v2" />
              </svg>
              <span className="text-balance">No account needed. We never sell your data.</span>
            </p>
          </Form>
        </div>
      </section>

      <section className="capitol-fill" aria-label="How delivery works">
        <p className="mx-auto max-w-[760px] px-5 py-6 text-center font-display text-[clamp(1.25rem,3vw,1.6rem)] leading-snug text-white text-balance sm:px-6 md:py-8">
          Democracy.io delivers your message to official congressional inboxes.
        </p>
      </section>

      <section className="mx-auto max-w-[1140px] px-5 py-9 sm:px-6 md:py-14" aria-label="Ways to participate">
        <div className="grid grid-cols-1 divide-y divide-line md:grid-cols-3 md:divide-x md:divide-y-0">
          {[
            {
              // Scroll to the whole hero, not the street field, so the heading and form top stay in view.
              to: "#start",
              title: "Send one message",
              body: "Write about anything. Not sure what to say? We'll ask a few questions to help you find your words.",
            },
            {
              to: "/campaigns",
              title: "Join a campaign",
              body: "Start from a letter someone else wrote, then add why it matters to you.",
            },
            {
              to: "/campaigns/new",
              title: "Start a campaign",
              body: "Write the letter once, share the link, and watch others add their voices.",
            },
          ].map((c, idx) => (
            <Link
              key={c.title}
              to={c.to}
              className={`group flex flex-col gap-2 py-5 text-ink no-underline md:py-2 ${
                idx === 0 ? "md:pr-8" : idx === 1 ? "md:px-8" : "md:pl-8"
              }`}
            >
              <span className="flex items-baseline justify-between gap-3 font-display text-[22px] font-semibold text-ink group-hover:underline">
                {c.title}
                <span aria-hidden="true" className="font-sans text-[16px] text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-link">
                  →
                </span>
              </span>
              <span className="text-[16px] leading-relaxed text-body">{c.body}</span>
            </Link>
          ))}
        </div>
      </section>

      {loaderData.topics.length > 0 && (
        <section className="border-t border-line bg-white" aria-labelledby="trend-h">
          <div className="mx-auto max-w-[1140px] px-5 py-11 sm:px-6 md:py-14">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h2 id="trend-h" className="font-display text-[28px] leading-tight font-semibold tracking-[-0.015em] text-ink sm:text-[32px]">
                Trending this week
              </h2>
              <Link to="/topics" className="inline-flex min-h-[44px] items-center text-[15px] font-medium no-underline hover:underline">
                All topics →
              </Link>
            </div>
            <ul className="mt-5 flex flex-wrap gap-2 sm:gap-2.5">
              {loaderData.topics.map((t) => (
                <li key={t.slug}>
                  <Link
                    to={`/topics/${t.slug}`}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-line bg-white px-4 py-2 text-[15px] font-medium text-ink no-underline transition-colors hover:border-ink hover:bg-sand sm:gap-2.5 sm:px-4"
                  >
                    <span>{t.name}</span>
                    <span className="text-[13px] font-medium text-muted tabular-nums">
                      {t.count.toLocaleString()}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {loaderData.campaigns.length > 0 && (
        <section className="border-t border-line bg-[#F9F9FA]" aria-labelledby="camp-h">
          <div className="mx-auto max-w-[1140px] px-5 py-12 sm:px-6 md:py-16">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h2 id="camp-h" className="font-display text-[28px] leading-tight font-semibold tracking-[-0.015em] text-ink sm:text-[32px]">
                Campaigns gaining momentum
              </h2>
              <Link to="/campaigns" className="inline-flex min-h-[44px] items-center text-[15px] font-medium no-underline hover:underline">
                Browse campaigns →
              </Link>
            </div>
            <div className="mt-4 grid grid-cols-1 md:mt-6 md:grid-cols-3 md:gap-5">
              {loaderData.campaigns.map((c) => (
                <CampaignCard key={c.slug} c={c} />
              ))}
            </div>
          </div>
        </section>
      )}

    </Page>
  );
}

