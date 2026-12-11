import { Link } from "react-router";
import { US_STATES } from "@dio/core";
import type { Route } from "./+types/legislators-index";
import { Breadcrumbs, SITE_URL, SiteFooter, SiteHeader } from "~/components/site";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";

export function meta({ matches }: Route.MetaArgs) {
  const description =
    "Find and contact your U.S. senators and representative. Every member of Congress by state, with phone numbers, offices and a contact form.";
  return [
    { title: "Contact your members of Congress by state · Democracy.io" },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: `${SITE_URL}/legislators` },
    ...siteSocialMeta("legislators", { origin: siteOrigin(matches), path: "/legislators", title: "Contact your members of Congress", description }),
  ];
}

export function headers() {
  return { "Cache-Control": "public, max-age=3600, s-maxage=86400" };
}

export default function LegislatorsIndex() {
  return (
    <div className="min-h-screen font-sans">
      <SiteHeader>
        <Breadcrumbs items={[{ label: "Legislators" }]} />
      </SiteHeader>
      <main id="content" tabIndex={-1} className="mx-auto max-w-[1180px] px-6 pt-10 pb-18 outline-none">
        <h1 className="font-display text-[clamp(2rem,5vw,2.75rem)] leading-tight font-bold">Contact your members of Congress</h1>
        <p className="mt-3 max-w-2xl text-lg text-body">
          Pick your state to see your senators and representatives, or <Link to="/">enter your address</Link> to find exactly who
          represents you.
        </p>
        <ul className="mt-8 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-6 gap-y-2 text-[17px]">
          {US_STATES.map((s) => (
            <li key={s.code}>
              <Link to={`/legislators/${s.slug}`}>{s.name}</Link>
            </li>
          ))}
        </ul>
      </main>
      <SiteFooter />
    </div>
  );
}
