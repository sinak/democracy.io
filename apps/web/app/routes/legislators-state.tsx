import { data, Link, redirect } from "react-router";
import { legislatorPath, noFormLabel, noFormOffice, slugify, stateByCode, stateBySlug, type Legislator } from "@dio/core";
import { LegislatorPhoto } from "~/components/legislator-photo";
import type { Route } from "./+types/legislators-state";
import { Breadcrumbs, SITE_URL, SiteFooter, SiteHeader } from "~/components/site";
import { getLegislatorData } from "~/lib/legislators.server";
import { displayName, honorific, seatLabel } from "~/lib/legislator-page";
import { possessive, siteOrigin, socialMeta, stateImagePath } from "~/lib/og/meta";

export async function loader({ params }: Route.LoaderArgs) {
  const raw = params.state;
  // /legislators/IA, /legislators/New-York or /legislators/new york: send people to the real page.
  const state = raw.length === 2 ? stateByCode(raw) : stateBySlug(slugify(raw));
  if (!state) throw data(null, { status: 404 });
  if (raw !== state.slug) throw redirect(`/legislators/${state.slug}`, 301);
  const { index } = await getLegislatorData();
  const members = index.inState(state.code);
  const senators = members.filter((m) => m.chamber === "senate").sort((a, b) => a.lastName.localeCompare(b.lastName));
  const house = members.filter((m) => m.chamber === "house").sort((a, b) => (a.district ?? 0) - (b.district ?? 0));
  return data(
    { state, senators, house },
    { headers: { "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400" } },
  );
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

export function meta({ loaderData: data, matches }: Route.MetaArgs) {
  if (!data) return [{ title: "State not found · Democracy.io" }];
  const { state } = data;
  const description = state.delegateOnly
    ? `Contact ${state.name}'s delegate to Congress. Phone numbers, offices and a contact form that fills itself in.`
    : `Contact ${state.name}'s two U.S. senators and ${data.house.length} ${data.house.length === 1 ? "representative" : "representatives"}. Phone numbers, offices and a contact form that fills itself in.`;
  return [
    { title: `Contact ${state.name}'s members of Congress · Democracy.io` },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: `${SITE_URL}/legislators/${state.slug}` },
    ...socialMeta({
      origin: siteOrigin(matches),
      path: `/legislators/${state.slug}`,
      title: `Contact ${possessive(state.name)} members of Congress`,
      description,
      image: stateImagePath(state, data.senators.length, data.house.length),
      imageAlt: `Contact ${possessive(state.name)} members of Congress on Democracy.io`,
    }),
  ];
}

function MemberCard({ m }: { m: Legislator }) {
  const noForm = noFormOffice(m.bioguideId);
  return (
    <li>
      <Link
        to={legislatorPath(m)}
        className="flex items-center gap-4 rounded-xl border border-line p-3 text-ink no-underline hover:border-field hover:bg-sand"
      >
        <LegislatorPhoto bioguideId={m.bioguideId} name={m.fullName} width={48} height={58} className="h-[58px] w-12 shrink-0 rounded-md bg-sand-2 object-cover" />
        <span className="flex min-w-0 flex-col">
          <span className="font-semibold">
            {honorific(m)} {displayName(m)}
          </span>
          <span className="text-sm text-muted">
            {m.chamber === "house" ? seatLabel(m).replace(/^.*'s /, "") : "Senate"}
            {m.party ? ` · ${m.party}` : ""}
          </span>
          {noForm && <span className="text-[13px] font-semibold text-muted">{noFormLabel(noForm.reason)}</span>}
        </span>
      </Link>
    </li>
  );
}

export default function StatePage({ loaderData }: Route.ComponentProps) {
  const { state, senators, house } = loaderData;
  return (
    <div className="min-h-screen font-sans">
      <SiteHeader>
        <Breadcrumbs items={[{ label: "Legislators", to: "/legislators" }, { label: state.name }]} />
      </SiteHeader>
      <main id="content" tabIndex={-1} className="mx-auto flex max-w-[1180px] flex-col gap-8 px-6 pt-10 pb-18 outline-none">
        <div>
          <h1 className="font-display text-[clamp(2rem,5vw,2.75rem)] leading-tight font-bold">
            Contact {state.name}'s members of Congress
          </h1>
          <p className="mt-3 max-w-2xl text-lg text-body">
            Not sure which district you're in? <Link to="/">Enter your address</Link> and we'll find your representative
            {state.delegateOnly ? "" : " and senators"}.
          </p>
        </div>
        {senators.length > 0 && (
          <section aria-labelledby="sen-h">
            <h2 id="sen-h" className="font-display text-[26px] font-semibold">Senators</h2>
            <ul className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
              {senators.map((m) => <MemberCard key={m.bioguideId} m={m} />)}
            </ul>
          </section>
        )}
        <section aria-labelledby="house-h">
          <h2 id="house-h" className="font-display text-[26px] font-semibold">
            {state.delegateOnly ? "Delegate" : "House of Representatives"}
          </h2>
          {house.length > 0 ? (
            <ul className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
              {house.map((m) => <MemberCard key={m.bioguideId} m={m} />)}
            </ul>
          ) : (
            <p className="mt-3 text-body">No current members found. The seat may be vacant.</p>
          )}
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
