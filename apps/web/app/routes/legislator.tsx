import { LegislatorPhoto } from "~/components/legislator-photo";
import { env } from "cloudflare:workers";
import { data, Form, Link, redirect } from "react-router";
import { legislatorPath, legislatorPhotoUrl, noFormLabel, noFormOffice, officesFor, stateByCode } from "@dio/core";
import type { Route } from "./+types/legislator";
import { Breadcrumbs, JsonLd, SITE_URL, SiteFooter, SiteHeader, buttonOutline, buttonPrimary, inputClass, labelClass } from "~/components/site";
import { ChamberBackdrop } from "~/components/chamber-backdrop";
import { AddressRow, StreetAddressField, ZipField } from "~/components/street-address-field";
import { DistrictSection } from "~/components/district-section";
import { LegislatorWork } from "~/components/legislator-work";
import { areaSlugs, billsFor } from "~/lib/bills.server";
import { committeesFor } from "~/lib/committees.server";
import { districtFor } from "~/lib/district-map.server";
import { getLegislatorData } from "~/lib/legislators.server";
import { activeCampaignsInState, topTopicsFor } from "~/lib/seo-queries.server";
import { legislatorDays } from "~/lib/send-counts.server";
import { buildTrends, type Trends } from "~/lib/trend";
import { TrendChart } from "~/components/trend-chart";
import {
  displayName,
  districtTitle,
  faqFor,
  legislatorCardText,
  honorific,
  metaDescription,
  noFormNote,
  pageTitle,
  roleLine,
  seatLabel,
  shortTitle,
  stateName,
} from "~/lib/legislator-page";
import { ogImagePath, ogVersion, siteOrigin, socialMeta } from "~/lib/og/meta";

export async function loader({ params, request }: Route.LoaderArgs) {
  const { index, offices } = await getLegislatorData();
  const legislator = index.bySlugPath(params.slug.toLowerCase());
  if (!legislator) throw data(null, { status: 404 });

  // /senator/young-kim → /representative/young-kim, and normalize letter case.
  const canonicalPath = legislatorPath(legislator);
  // Client-side navigations load data from "<path>.data", so compare without that suffix;
  // otherwise every in-app link to this page redirects to itself and goes nowhere.
  const requested = new URL(request.url).pathname.replace(/\.data$/, "");
  if (requested !== canonicalPath) throw redirect(canonicalPath, 301);

  const noTrend: Trends = { year: null, all: null };
  const [topics, campaigns, trends, committees, bills, areas] = await Promise.all([
    topTopicsFor(env.DB, legislator.bioguideId).catch(() => []),
    activeCampaignsInState(env.DB, legislator.state).catch(() => []),
    legislatorDays(env.DB, legislator.bioguideId)
      .then((rows) => buildTrends(rows))
      .catch(() => noTrend),
    committeesFor(legislator.bioguideId).catch(() => []),
    billsFor(env.DB, legislator.bioguideId).catch(() => null),
    areaSlugs(env.DB).catch(() => ({})),
  ]);
  const st = stateByCode(legislator.state);
  return data(
    {
      legislator,
      offices: officesFor(legislator, offices.get(legislator.bioguideId)),
      topics,
      campaigns,
      trends,
      committees,
      bills,
      areas,
      // On the map of the Congress these members sit in, so it changes when they do.
      district: districtFor(index.congress, legislator.state, legislator.district),
      state: st ? { name: st.name, slug: st.slug } : null,
    },
    { headers: { "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400" } },
  );
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

export function meta({ loaderData: data, matches }: Route.MetaArgs) {
  if (!data) return [{ title: "Legislator not found · Democracy.io" }];
  const l = data.legislator;
  const url = SITE_URL + legislatorPath(l);
  const t = legislatorCardText(l);
  return [
    { title: pageTitle(l) },
    { name: "description", content: metaDescription(l) },
    { tagName: "link", rel: "canonical", href: url },
    ...socialMeta({
      origin: siteOrigin(matches),
      path: legislatorPath(l),
      type: "profile",
      title: `Contact ${honorific(l)} ${displayName(l)}`,
      // Shorter than the meta description: previews cut off around 200 characters.
      description:
        noFormNote(l) ??
        `Write to ${honorific(l)} ${displayName(l)} (${seatLabel(l)}) in two minutes. Democracy.io fills in the official contact form for you. Free and nonpartisan.`,
      image: ogImagePath("legislator", l.bioguideId, ogVersion(l.bioguideId, t.name, t.role, t.detail, t.cta)),
      imageAlt: `${honorific(l)} ${displayName(l)}, ${seatLabel(l)}. ${t.cta} on Democracy.io.`,
    }),
  ];
}

export default function LegislatorPage({ loaderData }: Route.ComponentProps) {
  const { legislator: l, offices, topics, campaigns, trends, committees, bills, areas, district, state } = loaderData;
  const name = displayName(l);
  const faq = faqFor(l);
  const pronoun = `${shortTitle(l)}'s`;
  const url = SITE_URL + legislatorPath(l);
  // The office took down its contact form (or we can't use the new one): say so, and point to the phone.
  const noForm = noFormNote(l);
  const listed = noFormOffice(l.bioguideId);
  const localOffices = offices.some((o) => o.city !== "Washington, DC" && o.phone);
  // DC and the territories have a delegate but no senators.
  const hasSenators = !stateByCode(l.state)?.delegateOnly;
  const tel = l.phone ? `tel:${l.phone.replace(/[^0-9+]/g, "")}` : null;

  return (
    <div className="min-h-screen font-sans text-ink">
      <JsonLd
        data={[
          {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "Legislators", item: `${SITE_URL}/legislators` },
              ...(state ? [{ "@type": "ListItem", position: 2, name: state.name, item: `${SITE_URL}/legislators/${state.slug}` }] : []),
              { "@type": "ListItem", position: state ? 3 : 2, name, item: url },
            ],
          },
          {
            "@context": "https://schema.org",
            "@type": "Person",
            name: l.fullName,
            jobTitle: `${honorific(l)}, ${seatLabel(l)}`,
            image: legislatorPhotoUrl(l.bioguideId),
            url: l.website,
            telephone: l.phone,
            affiliation: { "@type": "GovernmentOrganization", name: l.chamber === "senate" ? "United States Senate" : "United States House of Representatives" },
          },
        ]}
      />
      <SiteHeader>
        <Breadcrumbs
          items={[
            { label: "Legislators", to: "/legislators" },
            ...(state ? [{ label: state.name, to: `/legislators/${state.slug}` }] : []),
            { label: name },
          ]}
        />
      </SiteHeader>

      <section className="relative overflow-hidden border-b border-line bg-sand">
        <ChamberBackdrop variant="banner" />
        <div className="relative mx-auto max-w-[1140px] px-5 py-5 sm:px-6 md:py-10">
          <div className="flex items-center gap-4 sm:gap-6">
            <div className="shrink-0 rounded-[6px] border border-line bg-paper p-1 shadow-[0_4px_14px_-6px_rgba(43,43,46,0.16)]">
              <LegislatorPhoto
                bioguideId={l.bioguideId}
                name={l.fullName}
                alt={`Official portrait of ${l.fullName}`}
                width={90}
                height={110}
                className="h-[86px] w-[70px] rounded-[4px] bg-sand-2 object-cover sm:h-[110px] sm:w-[90px]"
                loading="eager"
              />
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-[clamp(1.85rem,5vw,2.85rem)] leading-[1.06] font-semibold tracking-[-0.015em] text-ink">
                <span className="mb-1 block font-sans text-[12px] font-semibold tracking-[0.11em] text-link uppercase sm:text-[12.5px]">
                  Contact {honorific(l)}
                </span>
                {name}
              </h1>
              <p className="mt-1.5 text-[15px] leading-snug text-body sm:text-[17px]">{roleLine(l)}</p>
            </div>
          </div>
          <dl className="mt-4 grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1 text-[15.5px] sm:mt-5 sm:text-[16.5px]">
            {l.phone && (
              <>
                <dt className="font-semibold text-ink">Phone</dt>
                <dd className="text-body">
                  <a href={tel!} className="inline-flex min-h-[44px] items-center font-semibold whitespace-nowrap underline tabular-nums">
                    {l.phone}
                  </a>{" "}
                  in Washington
                  {localOffices && (
                    <>
                      {" · "}
                      <a href="#offices-h" className="py-3 whitespace-nowrap underline">
                        Local offices
                      </a>
                    </>
                  )}
                </dd>
              </>
            )}
            <dt className="font-semibold text-ink">Email</dt>
            <dd className="text-body">
              {!noForm ? (
                <>
                  No public address.{" "}
                  <a href="#write-h" className="py-3 underline">
                    Write through the official form
                  </a>
                </>
              ) : listed?.reason === "unavailable" && listed.form_url ? (
                <>
                  No public address.{" "}
                  <a href={listed.form_url} rel="noopener" className="py-3 underline">
                    Use the office's own form
                  </a>
                </>
              ) : (
                "No public address, and no web contact form right now"
              )}
            </dd>
          </dl>
        </div>
      </section>

      <main id="content" tabIndex={-1} className="mx-auto flex max-w-[1140px] flex-wrap items-start gap-9 px-5 pt-5 pb-16 outline-none sm:px-6 md:pt-11 md:pb-20 lg:gap-10">
        {/* First for phones, keyboards and screen readers: writing is what people came for. */}
        <section
          className="capitol-top flex min-w-0 flex-[1_1_370px] flex-col rounded-[8px] border border-line shadow-[0_14px_34px_-16px_rgba(43,43,46,0.16)] lg:sticky lg:top-6 lg:order-last"
          aria-labelledby="write-h"
        >
          {noForm ? (
            <div className="flex flex-col gap-4 p-5 sm:p-7">
              <div>
                <h2 id="write-h" className="scroll-mt-6 font-display text-[24px] font-semibold text-ink">
                  Contact {shortTitle(l)}
                </h2>
                <p className="mt-2 inline-flex rounded-full border border-line bg-sand px-2.5 py-0.5 text-[13px] font-semibold text-muted">
                  {noFormLabel(listed!.reason)}
                </p>
                <p className="mt-2 text-[15px] leading-relaxed text-body">{noForm}</p>
              </div>
              {listed?.reason === "unavailable" && listed.form_url ? (
                // The office has a form, just not one we can fill: send people there first.
                <>
                  <a href={listed.form_url} rel="noopener" className={buttonPrimary + " w-full"}>
                    Use the office's contact form
                  </a>
                  {tel && (
                    <p className="text-[15px] text-body">
                      Or call{" "}
                      <a href={tel} className="font-medium whitespace-nowrap underline tabular-nums">
                        {l.phone}
                      </a>
                      .
                    </p>
                  )}
                </>
              ) : (
                <>
                  {tel && (
                    <a href={tel} className={buttonPrimary + " w-full tabular-nums"}>
                      Call {l.phone}
                    </a>
                  )}
                  {l.website && (
                    <p className="text-[15px] text-body">
                      Or check the{" "}
                      <a href={l.website} rel="noopener" className="font-medium underline">
                        official website
                      </a>{" "}
                      for other ways to get in touch.
                    </p>
                  )}
                </>
              )}
              {hasSenators && (
                <div className="mt-1 flex flex-col gap-3.5 border-t border-line pt-5">
                  <div>
                    <h3 className="font-display text-[19px] font-semibold text-ink">Write to your other members of Congress</h3>
                    <p className="mt-1 text-[14.5px] leading-relaxed text-body">
                      {l.chamber === "senate"
                        ? "Your House representative and other senator may still take messages. Enter your address to find them."
                        : "Your two senators may still take messages. Enter your address to find them."}
                    </p>
                  </div>
                  <Form method="post" action="/?index" className="flex flex-col gap-3.5">
                    <AddressRow>
                      <StreetAddressField className={labelClass} inputClassName={inputClass} placeholder="123 Main St" />
                      <ZipField labelClassName={labelClass} inputClassName={inputClass} />
                    </AddressRow>
                    <button type="submit" className={buttonOutline + " w-full"}>
                      Find my legislators <span aria-hidden="true" className="ml-2">→</span>
                    </button>
                  </Form>
                </div>
              )}
            </div>
          ) : (
            <>
            <div className="flex flex-col gap-4 p-5 sm:p-7">
              <div>
                <h2 id="write-h" className="scroll-mt-6 font-display text-[24px] font-semibold text-ink">
                  Email {shortTitle(l)}
                </h2>
                <p className="mt-1.5 text-[15px] leading-relaxed text-body">
                  {l.chamber === "senate"
                    ? `Senators answer mail from their own state, so we check your address first.`
                    : `Representatives answer mail from their own district, so we check your address first.`}
                </p>
              </div>
              <Form method="post" action="/?index" className="flex flex-col gap-3.5">
                <input type="hidden" name="next" value={`to=${l.bioguideId}`} />
                <AddressRow>
                  <StreetAddressField className={labelClass} inputClassName={inputClass} placeholder="123 Main St" />
                  <ZipField labelClassName={labelClass} inputClassName={inputClass} />
                </AddressRow>
                <button type="submit" className={buttonPrimary + " mt-1 w-full"}>
                  Start my message <span aria-hidden="true" className="ml-2">→</span>
                </button>
              </Form>
            </div>
            {l.contactUrl && (
              <div className="rounded-b-[7px] border-t border-line bg-paper-2 px-5 py-3.5 text-[14px] text-muted sm:px-7">
                Prefer to go direct? Use {pronoun}{" "}
                <a href={l.contactUrl} rel="noopener" className="font-medium underline">
                  official contact form
                </a>
                .
              </div>
            )}
            </>
          )}
        </section>

        <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-9">
          {noForm ? (
            // On phones the card above already says this, with a Call button.
            <p className="hidden text-[17px] leading-relaxed text-body sm:text-[18px] lg:block">
              {listed?.reason === "unavailable" ? (
                <>
                  Democracy.io can't fill in {pronoun} contact form yet. Use the office's{" "}
                  {listed.form_url ? (
                    <a href={listed.form_url} rel="noopener" className="font-medium underline">
                      own form
                    </a>
                  ) : (
                    "own form"
                  )}{" "}
                  instead, or call
                </>
              ) : (
                <>{pronoun} office has no web contact form right now, so Democracy.io can't deliver messages to it. You can still call</>
              )}
              {l.phone ? (
                <>
                  {" "}
                  the Washington office at{" "}
                  <a href={tel!} className="font-medium whitespace-nowrap underline tabular-nums">
                    {l.phone}
                  </a>
                </>
              ) : (
                " one of the offices below"
              )}
              {localOffices ? " or a local office listed below" : ""}.
            </p>
          ) : (
            <>
              <p className="text-[17px] leading-relaxed text-body sm:text-[18px]">
                Members of Congress don't publish an email address, so the way to email {shortTitle(l)} is the official contact form.
                Democracy.io fills it in for you and delivers your message to the office
                {l.chamber === "senate"
                  ? `, along with your House representative and ${stateName(l)}'s other senator if you like.`
                  : hasSenators
                    ? ", along with your two senators if you like."
                    : "."}
              </p>
              <a href="#write-h" className="-mt-5 inline-flex min-h-[44px] items-center gap-1.5 self-start text-[16px] font-semibold underline lg:hidden">
                Write to {shortTitle(l)} <span aria-hidden="true">↑</span>
              </a>
            </>
          )}

          <LegislatorWork who={shortTitle(l)} committees={committees} bills={bills} topics={areas} />

          {topics.length > 0 && (
            <section className="flex flex-col gap-3.5 border-t border-line pt-7" aria-labelledby="topics-h">
              <h2 id="topics-h" className="font-display text-[25px] leading-snug font-semibold text-ink sm:text-[27px]">
                What constituents are writing to {shortTitle(l)} about
              </h2>
              <ul className="flex flex-wrap gap-2.5">
                {topics.map((t) => (
                  <li key={t.slug}>
                    <Link
                      to={`/topics/${t.slug}`}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-line bg-paper px-4 py-2 text-[15px] font-medium text-ink no-underline transition-colors hover:border-ink hover:bg-sand"
                    >
                      {t.topic}
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="text-[14px] text-muted">Based on messages sent through Democracy.io in the last 30 days.</p>
            </section>
          )}

          {(trends.year || trends.all) && (
            <div className="border-t border-line pt-7">
              <TrendChart
                key={l.bioguideId}
                id="volume-h"
                title={`Messages to ${shortTitle(l)} over time`}
                trends={trends}
                noun="messages"
                note={`Messages people sent to ${shortTitle(l)} through Democracy.io.`}
              />
            </div>
          )}

          {district && <DistrictSection title={districtTitle(l)} who={shortTitle(l)} district={district} onlySeat={!l.district} state={l.state} />}

          {offices.length > 0 && (
            <section className="flex flex-col gap-3.5 border-t border-line pt-7" aria-labelledby="offices-h">
              <h2 id="offices-h" className="scroll-mt-6 font-display text-[25px] leading-snug font-semibold text-ink sm:text-[27px]">
                Offices and phone numbers
              </h2>
              <ul className="grid grid-cols-[repeat(auto-fit,minmax(230px,1fr))] gap-3.5">
                {offices.map((o) => (
                  <li key={o.city + o.address} className="flex flex-col gap-1.5 rounded-[6px] border border-line bg-paper-2 p-5 text-[15.5px]">
                    <span className="font-display text-[18px] font-semibold text-ink">{o.city}</span>
                    <address className="leading-snug text-body not-italic">{o.address}</address>
                    {o.phone && (
                      <a
                        href={`tel:${o.phone.replace(/[^0-9+]/g, "")}`}
                        className="mt-1 inline-flex min-h-[36px] items-center font-medium text-link tabular-nums no-underline hover:underline"
                      >
                        {o.phone}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
              {l.website && (
                <p className="text-[15.5px] text-body">
                  Official website:{" "}
                  <a href={l.website} rel="noopener" className="font-medium underline">
                    {l.website.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                  </a>
                </p>
              )}
            </section>
          )}

          {faq.length > 0 && (
            <section className="flex flex-col border-t border-line pt-7" aria-labelledby="faq-h">
              <h2 id="faq-h" className="mb-3 font-display text-[25px] leading-snug font-semibold text-ink sm:text-[27px]">
                Questions
              </h2>
              <div className="divide-y divide-line border-y border-line">
                {faq.map((f) => (
                  <details key={f.q} className="capitol-faq group py-1">
                    <summary className="flex min-h-[52px] cursor-pointer items-center justify-between gap-4 py-2.5 text-[16.5px] font-semibold text-ink">
                      <span>{f.q}</span>
                      <span
                        aria-hidden="true"
                        className="flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-sand text-ink transition-transform group-open:rotate-45"
                      >
                        <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                          <path d="M7 2.5v9M2.5 7h9" />
                        </svg>
                      </span>
                    </summary>
                    <p className="pb-4 text-[16px] leading-relaxed text-body">{f.a}</p>
                  </details>
                ))}
              </div>
            </section>
          )}
          {campaigns.length > 0 && (
            <section className="flex flex-col gap-2 border-t border-line pt-7" aria-labelledby="campaigns-h">
              <h2 id="campaigns-h" className="mb-1 font-display text-[25px] leading-snug font-semibold text-ink sm:text-[27px]">
                Active {stateName(l)} campaigns
              </h2>
              {campaigns.map((c) => (
                <Link
                  key={c.slug}
                  to={`/c/${c.slug}`}
                  className="inline-flex min-h-[44px] items-center justify-between gap-2 border-b border-line text-[16px] font-medium no-underline hover:underline"
                >
                  <span>{c.title}</span>
                  <span aria-hidden="true" className="text-muted">→</span>
                </Link>
              ))}
            </section>
          )}
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
