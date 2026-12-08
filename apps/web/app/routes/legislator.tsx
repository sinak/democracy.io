import { LegislatorPhoto } from "~/components/legislator-photo";
import { env } from "cloudflare:workers";
import { data, Form, Link, redirect } from "react-router";
import { legislatorPath, legislatorPhotoUrl, officesFor, stateByCode } from "@dio/core";
import type { Route } from "./+types/legislator";
import { Breadcrumbs, JsonLd, SITE_URL, SiteFooter, SiteHeader, buttonPrimary, inputClass } from "~/components/site";
import { getLegislatorData } from "~/lib/legislators.server";
import { activeCampaignsInState, topTopicsFor } from "~/lib/seo-queries.server";
import {
  displayName,
  faqFor,
  honorific,
  metaDescription,
  pageTitle,
  roleLine,
  seatLabel,
  shortTitle,
  stateName,
} from "~/lib/legislator-page";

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

  const [topics, campaigns] = await Promise.all([
    topTopicsFor(env.DB, legislator.bioguideId).catch(() => []),
    activeCampaignsInState(env.DB, legislator.state).catch(() => []),
  ]);
  const st = stateByCode(legislator.state);
  return data(
    {
      legislator,
      offices: officesFor(legislator, offices.get(legislator.bioguideId)),
      topics,
      campaigns,
      state: st ? { name: st.name, slug: st.slug } : null,
    },
    { headers: { "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400" } },
  );
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

export function meta({ loaderData: data }: Route.MetaArgs) {
  if (!data) return [{ title: "Legislator not found · democracy.io" }];
  const l = data.legislator;
  const url = SITE_URL + legislatorPath(l);
  return [
    { title: pageTitle(l) },
    { name: "description", content: metaDescription(l) },
    { tagName: "link", rel: "canonical", href: url },
    { property: "og:type", content: "profile" },
    { property: "og:title", content: `Contact ${honorific(l)} ${displayName(l)}` },
    { property: "og:description", content: metaDescription(l) },
    { property: "og:url", content: url },
    { property: "og:image", content: legislatorPhotoUrl(l.bioguideId) },
    { name: "twitter:card", content: "summary" },
  ];
}

export default function LegislatorPage({ loaderData }: Route.ComponentProps) {
  const { legislator: l, offices, topics, campaigns, state } = loaderData;
  const name = displayName(l);
  const faq = faqFor(l);
  const pronoun = `${shortTitle(l)}'s`;
  const url = SITE_URL + legislatorPath(l);

  return (
    <div className="min-h-screen font-sans text-ink">
      <JsonLd
        data={[
          {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: faq.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
          },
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

      <div className="mx-auto flex max-w-[1180px] flex-wrap items-start gap-10 px-6 pt-10 pb-18">
        <main className="flex min-w-0 flex-[999_1_560px] flex-col gap-7">
          <div className="flex flex-wrap items-center gap-5">
            <LegislatorPhoto
              bioguideId={l.bioguideId}
              name={l.fullName}
              alt={`Official portrait of ${l.fullName}`}
              width={88}
              height={107}
              className="h-[107px] w-[88px] shrink-0 rounded-xl bg-sand-2 object-cover"
              loading="eager"
            />
            <div className="min-w-0 flex-[1_1_300px]">
              <h1 className="font-display text-[clamp(2rem,5vw,2.75rem)] leading-[1.08] font-bold">
                Contact {honorific(l)} {name}
              </h1>
              <p className="mt-2 text-[17px] text-body">{roleLine(l)}</p>
            </div>
          </div>

          <p className="text-lg leading-relaxed text-body">
            The fastest way to email {shortTitle(l)} is through the official contact form. democracy.io fills it in for you and
            delivers your message to the office's inbox
            {l.chamber === "senate"
              ? `, along with your House representative and ${stateName(l)}'s other senator if you like.`
              : ", along with your two senators if you like."}
          </p>
          <a href="#write-h" className={`${buttonPrimary} lg:hidden`}>
            Write to {shortTitle(l)}
          </a>

          {topics.length > 0 && (
            <section className="flex flex-col gap-3" aria-labelledby="topics-h">
              <h2 id="topics-h" className="font-display text-[26px] font-semibold">
                What constituents are writing to {shortTitle(l)} about
              </h2>
              <ul className="flex flex-wrap gap-2.5">
                {topics.map((t) => (
                  <li key={t.slug}>
                    <Link
                      to={`/topics/${t.slug}`}
                      className="block rounded-full border border-line bg-sand px-[15px] py-[9px] text-[15px] font-medium text-ink hover:border-ink"
                    >
                      {t.topic}
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="text-sm text-muted">Based on messages sent through democracy.io in the last 30 days.</p>
            </section>
          )}

          {offices.length > 0 && (
            <section className="flex flex-col gap-3" aria-labelledby="offices-h">
              <h2 id="offices-h" className="font-display text-[26px] font-semibold">
                Offices and phone numbers
              </h2>
              <ul className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3.5">
                {offices.map((o) => (
                  <li key={o.city + o.address} className="flex flex-col gap-1 rounded-xl border border-line p-4 text-[15px]">
                    <span className="font-semibold">{o.city}</span>
                    <address className="text-body not-italic">{o.address}</address>
                    {o.phone && (
                      <a href={`tel:${o.phone.replace(/[^0-9+]/g, "")}`} className="text-body">
                        {o.phone}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
              {l.website && (
                <p className="text-[15px]">
                  Official website: <a href={l.website} rel="noopener">{l.website.replace(/^https?:\/\//, "").replace(/\/$/, "")}</a>
                </p>
              )}
            </section>
          )}

          <section className="flex flex-col gap-1" aria-labelledby="faq-h">
            <h2 id="faq-h" className="mb-2 font-display text-[26px] font-semibold">
              Questions
            </h2>
            {faq.map((f) => (
              <details key={f.q} className="border-t border-line py-3.5">
                <summary className="cursor-pointer text-[17px] font-semibold">{f.q}</summary>
                <p className="mt-2.5 text-base leading-relaxed text-body">{f.a}</p>
              </details>
            ))}
          </section>
        </main>

        <aside
          className="flex min-w-0 flex-[1_1_380px] flex-col gap-3.5 rounded-2xl border border-line p-[26px] shadow-[0_2px_12px_rgba(21,23,28,0.06)] lg:sticky lg:top-6"
          aria-labelledby="write-h"
        >
          <h2 id="write-h" className="scroll-mt-6 font-display text-2xl font-semibold">
            Email {shortTitle(l)}
          </h2>
          <p className="text-[15px] leading-normal text-body">
            {l.chamber === "senate"
              ? `Senators only accept messages from their own state, so we check your address first.`
              : `Representatives only accept messages from their own district, so we check your address first.`}
          </p>
          <Form method="post" action="/?index" className="flex flex-col gap-3.5">
            <input type="hidden" name="next" value={`to=${l.bioguideId}`} />
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Street address
              <input name="street" required autoComplete="street-address" placeholder="123 Main St" className={inputClass} />
            </label>
            <div className="flex flex-wrap gap-3">
              <label className="flex flex-[2_1_150px] flex-col gap-1.5 text-sm font-medium">
                City
                <input name="city" autoComplete="address-level2" className={inputClass} />
              </label>
              <label className="flex flex-[1_1_90px] flex-col gap-1.5 text-sm font-medium">
                ZIP
                <input name="zip" required inputMode="numeric" autoComplete="postal-code" pattern="[0-9]{5}(-[0-9]{4})?" className={inputClass} />
              </label>
            </div>
            <button type="submit" className={buttonPrimary}>
              Start my message
            </button>
          </Form>
          {campaigns.length > 0 && (
            <div className="mt-1.5 flex flex-col gap-2">
              <p className="text-sm font-semibold">Active {stateName(l)} campaigns</p>
              {campaigns.map((c) => (
                <Link key={c.slug} to={`/c/${c.slug}`} className="text-[15px]">
                  {c.title}
                </Link>
              ))}
            </div>
          )}
          {l.contactUrl && (
            <p className="text-sm text-muted">
              Prefer to go direct? Use {pronoun}{" "}
              <a href={l.contactUrl} rel="noopener">
                official contact form
              </a>
              .
            </p>
          )}
        </aside>
      </div>
      <SiteFooter />
    </div>
  );
}
