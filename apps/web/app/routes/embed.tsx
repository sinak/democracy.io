import { useEffect, useRef } from "react";
import { Form, Link, redirect, useNavigation, type ShouldRevalidateFunctionArgs } from "react-router";
import type { Route } from "./+types/embed";
import { ErrorList, Steps, buttonOutline, buttonPrimary, inputClass, labelClass } from "~/components/site";
import { EmbedFrame, NewTab, outside, reveal, useEmbed } from "~/components/embed";
import { AddressRow, StreetAddressField, ZipField } from "~/components/street-address-field";
import { env } from "~/lib/config.server";
import { pagePath } from "~/lib/auth.server";
import { addressStep } from "~/lib/address-step.server";
import { getCampaignBySlug, isJoinable, currentVersion } from "~/lib/campaigns.server";
import { fieldTokens } from "~/lib/office-fields";
import { letterPreview } from "~/lib/letter";
import { formatEnd, hasEnded } from "~/lib/campaign-end";
import { LetterParagraphs } from "~/components/letter-preview";
import { getLegislatorData } from "~/lib/legislators.server";
import { getIssue, getIssueBySlug } from "~/lib/issues.server";
import { recipientName } from "~/lib/flow.server";
import { legislatorPath, noFormOffice, noFormReasonText } from "@dio/core";
import { shortTitle } from "~/lib/legislator-page";
import { DEFAULT_EMBED, readEmbed, withEmbed } from "~/lib/embed";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";

export function meta({ matches }: Route.MetaArgs) {
  return [
    { title: "Write to Congress · Democracy.io" },
    { name: "robots", content: "noindex" },
    // These URLs can carry signed state: previews point at the home page instead.
    ...siteSocialMeta("home", { origin: siteOrigin(matches), path: "/", title: "Write to Congress in two minutes", description: "Write to your representative and senators in two minutes. Free and nonpartisan, and we never sell your information." }),
  ];
}

const SLUG = /^[\w-]{1,80}$/;

/**
 * The embeddable first step: an address form, about anything, one campaign
 * (?c=), one legislator (?to=) or one topic (?topic=). The rest of the flow
 * is /write and /sent with the same embed options.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  // A bare /embed link still gets the embedded layout (and may be framed).
  if (!readEmbed(url.searchParams)) {
    url.searchParams.set("embed", "1");
    // pagePath: on a client-side navigation url is the data URL, whose ?_routes= mustn't carry over.
    throw redirect(pagePath(`/embed${url.search}`));
  }
  const param = (k: string) => {
    const v = url.searchParams.get(k);
    return v && SLUG.test(v) ? v : null;
  };
  const [c, to, topicSlug] = [param("c"), param("to"), param("topic")];

  if (c) {
    const row = await getCampaignBySlug(env.DB, c);
    // Drafts and hidden campaigns look the same as missing ones from outside.
    if (!row || row.status === "draft" || row.status === "disabled" || row.moderation_status === "blocked") {
      return { kind: "missing" as const, next: "", missing: "This campaign isn't available. It may have ended or been taken down." };
    }
    const v = isJoinable(row) ? await currentVersion(env.DB, row) : null;
    return {
      kind: "campaign" as const,
      next: `c=${row.slug}`,
      campaign: {
        slug: row.slug,
        title: row.title,
        summary: row.summary,
        joinable: isJoinable(row) && Boolean(v),
        letter: v ? { subject: v.subject, ...letterPreview(v.letter_text) } : null,
        recipients: row.recipients,
        closedOn: row.status === "published" && row.ends_at && hasEnded(row.ends_at) ? formatEnd(row.ends_at, row.ends_tz) : null,
        closes: isJoinable(row) && row.ends_at ? formatEnd(row.ends_at, row.ends_tz) : null,
      },
    };
  }
  // A form someone installed for one legislator or topic never quietly turns into a general one.
  if (to) {
    const l = (await getLegislatorData()).index.byBioguideId(to.toUpperCase());
    if (l) {
      const listed = noFormOffice(l.bioguideId);
      return {
        kind: "legislator" as const,
        next: `to=${l.bioguideId}`,
        legislator: {
          name: recipientName(l),
          path: legislatorPath(l),
          // The office has no contact form we can use: the form says so up front.
          noForm: listed
            ? { why: noFormReasonText(listed.reason, shortTitle(l), l.termEnd), phone: l.phone ?? null, formUrl: listed.reason === "unavailable" ? (listed.form_url ?? null) : null }
            : null,
        },
      };
    }
    return { kind: "missing" as const, next: "", missing: "The legislator this form was set up for is no longer in office." };
  }
  if (topicSlug) {
    let t = await getIssueBySlug(env.DB, topicSlug);
    // Merged topics live on under the topic they joined, as on the topic pages.
    if (t?.status === "merged" && t.merged_into) t = await getIssue(env.DB, t.merged_into);
    if (t && t.status === "active") return { kind: "topic" as const, next: `topic=${t.slug}`, topic: { name: t.name, slug: t.slug } };
    return { kind: "missing" as const, next: "", missing: "The topic this form was set up for isn't available any more." };
  }
  return { kind: "general" as const, next: "" };
}

/** A 410 (the campaign closed while the form was open): reload, so it shows closed, inside the frame. */
export function shouldRevalidate({ actionStatus, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  return actionStatus === 410 ? true : defaultShouldRevalidate;
}

export async function action({ request }: Route.ActionArgs) {
  const options = readEmbed(new URL(request.url).searchParams) ?? DEFAULT_EMBED;
  return addressStep(request, await request.formData(), (href) => withEmbed(href, options));
}

export default function Embed({ loaderData: d, actionData }: Route.ComponentProps) {
  const options = useEmbed() ?? DEFAULT_EMBED;
  const nav = useNavigation();
  const busy = nav.state !== "idle" && nav.formMethod === "POST";
  const errorsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (actionData?.errors?.length || actionData?.choices) reveal(errorsRef.current);
  }, [actionData]);
  const values = actionData?.values;
  const compact = options.compact;
  // On a white background the frame itself is the card; on a transparent one the card needs its own edge.
  const card = options.bg === "transparent" ? "rounded-[8px] border border-line shadow-[0_10px_28px_-18px_rgba(43,43,46,0.25)]" : "rounded-[8px]";

  const heading =
    d.kind === "campaign"
      ? d.campaign.title
      : d.kind === "legislator"
        ? `${d.legislator.noForm ? "Contact" : "Write to"} ${d.legislator.name}`
        : d.kind === "topic"
          ? `Write to Congress about ${d.topic.name}`
          : "Write to Congress";

  return (
    <EmbedFrame options={options}>
      {/* .capitol-top sets its own padding-top (for the bar), so the spacing goes on an inner box. */}
      <main className={`capitol-top ${card}`}>
        <div className={compact ? "px-4 pt-3 pb-4" : "px-5 pt-4 pb-6 sm:px-7 sm:pt-5"}>
        {d.kind === "missing" ? (
          <>
            <h1 className="font-display text-[22px] font-semibold">This form isn't available</h1>
            <p className="mt-2 text-[15px] text-body">{d.missing}</p>
            <p className="mt-3 text-[15px]">
              <Link to={withEmbed("/embed", options)}>Write to your own legislators about something else</Link>
            </p>
          </>
        ) : (
          <>
            <h1 className={`font-display leading-tight font-semibold tracking-[-0.01em] text-ink text-balance ${compact ? "text-[20px]" : "text-[clamp(1.45rem,4.6vw,1.9rem)]"}`}>
              {heading}
            </h1>
            {!compact && (
              <p className="mt-1.5 text-[15.5px] leading-snug text-body">
                {d.kind === "campaign"
                  ? (d.campaign.summary ?? (d.campaign.joinable ? "Add your voice: we'll send this letter to your own legislators." : ""))
                  : d.kind === "legislator"
                    ? "Offices answer mail from their own constituents. Enter your address: if they don't represent you, we'll pick who does."
                    : "Reach your representative and both senators in two minutes. Free and nonpartisan."}
              </p>
            )}
            {d.kind === "campaign" && d.campaign.closes && (
              <p className={`text-[14px] text-muted ${compact ? "mt-1" : "mt-1.5"}`}>Closes {d.campaign.closes}</p>
            )}
            {d.kind === "legislator" && d.legislator.noForm && (
              <p role="status" className="mt-3 rounded-[6px] border border-line bg-sand px-3.5 py-2.5 text-[15px] text-body">
                {d.legislator.noForm.why} Democracy.io can't deliver there right now
                {d.legislator.noForm.formUrl ? (
                  <>
                    , but you can use the office's{" "}
                    <a href={d.legislator.noForm.formUrl} {...outside} className="underline">
                      own form
                      <NewTab />
                    </a>
                    {d.legislator.noForm.phone ? " or call it at " : ""}
                    {d.legislator.noForm.phone && (
                      <a href={`tel:${d.legislator.noForm.phone.replace(/[^0-9+]/g, "")}`} className="whitespace-nowrap underline tabular-nums">
                        {d.legislator.noForm.phone}
                      </a>
                    )}
                  </>
                ) : d.legislator.noForm.phone ? (
                  <>
                    , but you can call the office at{" "}
                    <a href={`tel:${d.legislator.noForm.phone.replace(/[^0-9+]/g, "")}`} className="whitespace-nowrap underline tabular-nums">
                      {d.legislator.noForm.phone}
                    </a>
                  </>
                ) : null}
                . You can still write to your own legislators below.
              </p>
            )}
            {d.kind === "campaign" && d.campaign.letter && (
              <details className="capitol-faq group mt-3 rounded-[6px] border border-line bg-paper-2 px-3.5 py-1.5">
                <summary className="flex min-h-[40px] cursor-pointer items-center justify-between gap-3 text-[15px] font-semibold text-ink">
                  Read the letter
                  <span aria-hidden="true" className="text-muted transition-transform group-open:rotate-180">
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M2.5 4.5 6 8l3.5-3.5" />
                    </svg>
                  </span>
                </summary>
                <div className="pt-1 pb-2.5 text-[15px] leading-relaxed text-body">
                  <p className="text-[14px] font-semibold text-muted">Subject: {d.campaign.letter.subject}</p>
                  <div className="mt-2 flex max-h-[320px] flex-col gap-2.5 overflow-y-auto">
                    {fieldTokens(d.campaign.letter.subject + "\n" + d.campaign.letter.body).length > 0 && (
                      <p className="text-sm text-muted">We fill in the bracketed office fields for each recipient.</p>
                    )}
                    <p className="text-muted">Dear [your legislator],</p>
                    <LetterParagraphs text={d.campaign.letter.body} tail={d.campaign.letter.tail} attached={d.campaign.letter.attached} />
                  </div>
                </div>
              </details>
            )}
            {!compact && !(d.kind === "campaign" && !d.campaign.joinable) && (
              <div className="mt-3 flex justify-center">
                <Steps current={1} />
              </div>
            )}

            {d.kind === "campaign" && !d.campaign.joinable ? (
              <p className="mt-4 rounded-[6px] border border-line bg-sand px-3.5 py-2.5 text-[15px] text-body">
                {d.campaign.closedOn ? `This campaign closed on ${d.campaign.closedOn}.` : "This campaign isn't taking new letters right now."}{" "}
                <Link to={withEmbed("/embed", options)}>Write your own message instead</Link>.
              </p>
            ) : (
              <Form method="post" className={`flex flex-col ${compact ? "mt-3 gap-3" : "mt-4 gap-3.5"}`} aria-label="Your address">
                <input type="hidden" name="next" value={actionData?.next ?? d.next} />
                <div ref={errorsRef} className="flex flex-col gap-2 empty:hidden focus:outline-none">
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
                </div>
                <AddressRow gapY={compact ? "gap-y-3" : "gap-y-3.5"}>
                  <StreetAddressField id="street" className={labelClass} inputClassName={inputClass} placeholder="1600 Pennsylvania Ave" defaultValue={values?.street} />
                  <ZipField labelClassName={labelClass} inputClassName={inputClass} defaultZip={values?.zip} placeholder="20500" />
                </AddressRow>
                <button type="submit" className={buttonPrimary + " w-full"} disabled={busy}>
                  {busy ? "Finding your legislators…" : d.kind === "campaign" ? "Continue" : "Find my legislators"} <span aria-hidden="true" className="ml-2">→</span>
                </button>
                <p className="text-center text-[13.5px] text-muted">
                  No account needed. We never sell your data.
                  {d.kind === "campaign" && (
                    <>
                      {" "}
                      <a href={`/c/${d.campaign.slug}`} {...outside}>
                        About this campaign
                        <NewTab />
                      </a>
                    </>
                  )}
                  {d.kind === "legislator" && (
                    <>
                      {" "}
                      <a href={d.legislator.path} {...outside}>
                        About {d.legislator.name}
                        <NewTab />
                      </a>
                    </>
                  )}
                </p>
              </Form>
            )}
          </>
        )}
        </div>
      </main>
    </EmbedFrame>
  );
}
