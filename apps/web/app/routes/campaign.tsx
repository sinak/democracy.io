import { data, Form, Link, redirect, useNavigation, type ShouldRevalidateFunctionArgs } from "react-router";
import { campaignStatusLabel } from "~/lib/campaign-status";
import { formatEnd, hasEnded } from "~/lib/campaign-end";
import { fieldTokens } from "~/lib/office-fields";
import { letterPreview } from "~/lib/letter";
import { LetterParagraphs } from "~/components/letter-preview";
import type { Route } from "./+types/campaign";
import { ErrorList, JsonLd, Page, SITE_URL, buttonOutline, buttonPrimary, inputClass, labelClass } from "~/components/site";
import { ShareButtons } from "~/components/share";
import { CampaignEmbed } from "~/components/campaign-embed";
import { launchTrendingNote, organizerEmbedPlacement } from "~/lib/campaign-embed";
import { useEffect } from "react";
import { formatDay, useTimeZone } from "~/lib/time-zone";
import { AddressRow, StreetAddressField, ZipField } from "~/components/street-address-field";
import { env, siteUrl } from "~/lib/config.server";
import { getUser } from "~/lib/auth.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp, lookupAddress, signAddress } from "~/lib/flow.server";
import { readAddressForm } from "~/lib/address-form.server";
import { hit } from "~/lib/rate-limit.server";
import { campaignCount, campaignModerationTextFor, currentVersion, getCampaignBySlug, isJoinable, publicLetters, publicOrganizer, versions } from "~/lib/campaigns.server";
import { llmFromEnv, moderate } from "~/lib/moderation.server";
import { campaignHasImage, campaignImagePath, siteOrigin, siteSocialMeta, socialMeta } from "~/lib/og/meta";

export async function loader({ params, request }: Route.LoaderArgs) {
  const c = await getCampaignBySlug(env.DB, params.slug);
  if (!c) throw data(null, { status: 404 });
  const user = await getUser(env.DB, request);
  const isOrganizer = user?.id === c.organizer_user_id;
  // Only the organizer can see drafts, disabled campaigns and blocked campaigns.
  const isPublic = c.status !== "draft" && c.status !== "disabled" && c.moderation_status !== "blocked";
  if (!isOrganizer && !isPublic) throw data(null, { status: 404 });
  const [v, count, letters, all, issue, organizer, lastReview] = await Promise.all([
    currentVersion(env.DB, c),
    campaignCount(env.DB, c.id),
    c.show_public_letters ? publicLetters(env.DB, c.id) : Promise.resolve([]),
    versions(env.DB, c.id),
    c.issue_id ? env.DB.prepare("SELECT name, slug FROM issues WHERE id = ?").bind(c.issue_id).first<{ name: string; slug: string }>() : null,
    publicOrganizer(env.DB, c),
    isOrganizer ? env.DB.prepare("SELECT trigger FROM moderation_reviews WHERE item_type = 'campaign' AND item_id = ? ORDER BY created_at DESC LIMIT 1").bind(c.id).first<{ trigger: string }>() : null,
  ]);
  const url = new URL(request.url);
  const named = c.status === "published" && c.moderation_status === "approved" && c.slug.toLowerCase() !== "campaign";
  return {
    visit: !isPublic ? "skip" : named ? "named" : "grouped",
    c: {
      slug: c.slug,
      title: c.title,
      summary: c.summary,
      body: c.body_markdown,
      status: c.status,
      moderation: c.moderation_status,
      moderationReason: c.moderation_reason,
      recipients: c.recipients,
      goal: c.goal,
      allowStories: Boolean(c.allow_stories),
      orgName: c.organization_name,
      orgUrl: c.organization_url,
      firstPublished: c.first_published_at,
      // Formatted here, in the zone the organizer picked, so server and browser render the same text.
      ends: c.ends_at ? { text: formatEnd(c.ends_at, c.ends_tz), passed: hasEnded(c.ends_at) } : null,
      statusLabel: campaignStatusLabel(c.status, c.ends_at),
      updatedAt: v?.updated_at ?? c.updated_at,
    },
    // As supporters will send it: our greeting replaces theirs, and the signature shows with placeholders.
    letter: v ? { subject: v.subject, ...previewOf(v.letter_text), number: v.version_number } : null,
    versionCount: all.length,
    count,
    letters,
    issue,
    organizer,
    isOrganizer,
    joinable: isJoinable(c),
    appealed: lastReview?.trigger === "appeal",
    justPublished: url.searchParams.get("published") === "1",
    site: siteUrl(),
  };
}

export function meta({ loaderData: d, matches }: Route.MetaArgs) {
  if (!d) return [{ title: "Campaign not found · Democracy.io" }];
  const description = d.c.summary ?? "Join this campaign on Democracy.io: add why it matters to you and send it to your own members of Congress.";
  const url = `${SITE_URL}/c/${d.c.slug}`;
  const noindex = d.c.status !== "published" || d.c.moderation !== "approved" || Boolean(d.c.ends?.passed);
  const origin = siteOrigin(matches);
  const path = `/c/${d.c.slug}`;
  // Only approved campaigns get their own image (routes/og.ts); others show the campaigns card.
  const social = campaignHasImage(d.c)
    ? socialMeta({
        origin,
        path,
        title: d.c.title,
        description,
        image: campaignImagePath({
          slug: d.c.slug,
          title: d.c.title,
          summary: d.c.summary,
          topic: d.issue?.name ?? null,
          organizer: d.organizer?.reviewed ? d.organizer.name : null,
          people: d.count.people,
          goal: d.c.goal,
          // A campaign past its end date shows as ended, like one the organizer ended.
          status: d.c.ends?.passed && d.c.status === "published" ? "archived" : d.c.status,
        }),
        imageAlt: `Campaign: ${d.c.title}. Write to your members of Congress on Democracy.io.`,
      })
    : siteSocialMeta("campaigns", { origin, path, title: d.c.title, description });
  return [
    { title: `${d.c.title} · Democracy.io` },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: url },
    ...social,
    ...(noindex ? [{ name: "robots", content: "noindex" }] : []),
  ];
}

/** A 410 (the campaign closed while the page was open): reload, so the page shows it closed. */
export function shouldRevalidate({ actionStatus, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  return actionStatus === 410 ? true : defaultShouldRevalidate;
}

export async function action({ params, request }: Route.ActionArgs) {
  const c = await getCampaignBySlug(env.DB, params.slug);
  if (!c) throw data(null, { status: 404 });
  const form = await request.formData();
  const intent = String(form.get("intent"));
  if (intent === "join") {
    const { values, lookup } = readAddressForm(form);
    if (!isJoinable(c)) return data({ intent, errors: ["This campaign isn't taking new letters any more, so nothing was sent."], choices: null, values }, { status: 410 });
    if (!lookup) return data({ intent, errors: ["Enter your street address and a 5-digit ZIP code."], choices: null, values }, { status: 400 });
    const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
    if (ip && !(await hit(env.DB, `addr:${ip}`, { limit: 30, windowSeconds: 3600 })).ok) return data({ intent, errors: ["Too many lookups. Try again in an hour."], choices: null, values }, { status: 429 });
    const found = await lookupAddress(lookup).catch(() => null);
    if (!found) return data({ intent, errors: ["We couldn't check that address right now. Please try again."], choices: null, values }, { status: 502 });
    if (!found.length) return data({ intent, errors: ["We couldn't find that address. Check the street number and ZIP, and include an apartment number if you have one."], choices: null, values }, { status: 400 });
    const hrefs = await Promise.all(found.map(async (a) => `/write?c=${encodeURIComponent(c.slug)}&a=${encodeURIComponent(await signAddress(a))}`));
    if (hrefs.length === 1) throw redirect(hrefs[0]);
    return { intent, errors: null, choices: found.map((a, i) => ({ label: a.address, href: hrefs[i] })), values };
  }
  if (intent === "report") {
    const reason = String(form.get("reason") ?? "").trim().slice(0, 1000);
    if (!reason) return data({ intent, errors: ["Tell us briefly what's wrong."] }, { status: 400 });
    const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
    if (ip && !(await hit(env.DB, `report:${ip}`, { limit: 10, windowSeconds: 86400 })).ok) return data({ intent, errors: ["Too many reports today."] }, { status: 429 });
    await env.DB.prepare("INSERT INTO reports (id, item_type, item_id, reason, request_ip_hash) VALUES (?, 'campaign', ?, ?, ?)").bind(crypto.randomUUID(), c.id, reason, ip).run();
    await moderate(env.DB, llmFromEnv(env), { type: "campaign", id: c.id, text: await campaignModerationTextFor(env.DB, c.id) }, "report", { context: JSON.stringify({ readerReport: reason }) });
    return { intent, done: true, errors: null };
  }
  if (intent === "appeal") {
    const user = await getUser(env.DB, request);
    if (user?.id !== c.organizer_user_id || c.moderation_status !== "blocked") throw data(null, { status: 403 });
    const already = await env.DB.prepare("SELECT 1 FROM moderation_reviews WHERE item_type = 'campaign' AND item_id = ? AND trigger = 'appeal' AND created_at > (SELECT coalesce(max(created_at), '') FROM moderation_reviews WHERE item_type = 'campaign' AND item_id = ? AND trigger <> 'appeal')").bind(c.id, c.id).first();
    if (already) return data({ intent, errors: ["This decision was already appealed. Edit the campaign to request a new review."] }, { status: 400 });
    const note = String(form.get("note") ?? "").slice(0, 1000);
    await moderate(env.DB, llmFromEnv(env), { type: "campaign", id: c.id, text: await campaignModerationTextFor(env.DB, c.id) }, "appeal", {
      context: JSON.stringify({ earlierDecision: c.moderation_reason ?? "", organizerAppeal: note }),
    });
    return { intent, done: true, errors: null };
  }
  return data({ intent, errors: ["Unknown action."] }, { status: 400 });
}

export default function CampaignPage({ loaderData: d, actionData }: Route.ComponentProps) {
  const nav = useNavigation();
  const tz = useTimeZone();
  const joinValues = actionData?.intent === "join" && "values" in actionData ? actionData.values : undefined;
  const joining = nav.state !== "idle" && nav.formData?.get("intent") === "join";
  const pct = d.c.goal ? Math.min(100, Math.round((d.count.people / d.c.goal) * 100)) : null;
  const to = d.c.recipients === "senate" ? "Goes to your two senators" : d.c.recipients === "house" ? "Goes to your House representative" : "Goes to your House rep and both senators";
  const shareUrl = `${d.site}/c/${d.c.slug}`;
  // Right after publishing, the organizer gets the share links and embed code under the title; later, in #embed further down.
  const placement = organizerEmbedPlacement({ isOrganizer: d.isOrganizer, joinable: d.joinable, justPublished: d.justPublished });
  const showLaunch = placement === "launch";
  const trendingNote = launchTrendingNote(d.c.moderation);
  // Links to #embed (organizer bar, edit page, account) move keyboard and screen reader focus there too, not just the scroll.
  useEffect(() => {
    if (!placement) return;
    const focusEmbed = () => {
      if (window.location.hash === "#embed") document.getElementById("embed")?.focus();
    };
    focusEmbed();
    window.addEventListener("hashchange", focusEmbed);
    return () => window.removeEventListener("hashchange", focusEmbed);
  }, [placement]);
  return (
    <Page>
      <JsonLd data={{ "@context": "https://schema.org", "@type": "WebPage", name: d.c.title, description: d.c.summary ?? undefined, url: `${SITE_URL}/c/${d.c.slug}` }} />
      <div className="mx-auto flex max-w-[1180px] flex-wrap items-start gap-10 px-6 pt-10 pb-18">
        <main
          className="flex min-w-0 flex-[999_1_560px] flex-col gap-6"
          data-visit-skip={d.visit === "skip" ? "" : undefined}
          data-visit-campaign={d.visit === "named" ? d.c.slug : undefined}
        >
          {d.isOrganizer && <OrganizerBar d={d} actionData={actionData} busy={nav.state === "submitting"} />}
          {d.issue && (
            <Link to={`/topics/${d.issue.slug}`} className="self-start rounded-md bg-tint px-2 py-1 text-[13px] font-semibold text-link no-underline">
              {d.issue.name} · Campaign
            </Link>
          )}
          <h1 className="font-display text-[clamp(2.1rem,5vw,2.9rem)] leading-[1.08] font-bold tracking-[-0.015em]">{d.c.title}</h1>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[15px] text-muted">
            {d.organizer && (
              <span>
                Started by {d.organizer.href ? <a href={d.organizer.href}>{d.organizer.name}</a> : d.organizer.name}
                {d.c.firstPublished && ` on ${formatDay(d.c.firstPublished, tz)}`}
              </span>
            )}
            <span>
              <strong className="text-ink">{d.count.people.toLocaleString("en-US")}</strong> {d.count.people === 1 ? "person has" : "people have"} written
            </span>
            <span>{to}</span>
            {d.c.ends && d.joinable && <span>Closes {d.c.ends.text}</span>}
            {d.c.ends?.passed && d.c.status === "published" && <strong className="text-ink">Closed {d.c.ends.text}</strong>}
            {d.versionCount > 1 && d.letter && <span>Letter version {d.letter.number}</span>}
          </div>
          {pct !== null && (
            <div>
              <div className="h-2 rounded-full bg-sand-2" role="progressbar" aria-valuenow={d.count.people} aria-valuemin={0} aria-valuemax={d.c.goal!} aria-label="Progress toward goal">
                <div className="h-2 rounded-full bg-[linear-gradient(90deg,#f85628,#F93469)]" style={{ width: `${Math.max(pct, 1)}%` }} />
              </div>
              <p className="mt-2 text-sm text-muted">{d.count.people.toLocaleString("en-US")} of a goal of {d.c.goal!.toLocaleString("en-US")} people</p>
            </div>
          )}
          {showLaunch && (
            <section aria-labelledby="live-h" className="flex flex-col gap-5 rounded-xl border border-line bg-success-tint p-5 sm:p-6">
              <div className="flex flex-col gap-2">
                <h2 id="live-h" className="font-display text-[26px] leading-tight font-semibold text-success">Your campaign is live</h2>
                <p className="text-[15px] leading-relaxed text-body">
                  Get your first supporters: share the link, or put the form on your own website.{trendingNote ? ` ${trendingNote}` : ""}
                </p>
              </div>
              <div className="flex flex-col gap-2">
                <h3 className="text-[15px] font-semibold text-ink">Share the link</h3>
                <ShareButtons url={shareUrl} text={`Write to Congress: ${d.c.title}`} />
              </div>
              <div id="embed" tabIndex={-1} aria-labelledby="embed-h" role="region" className="scroll-mt-6 border-t border-line pt-5 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink">
                <CampaignEmbed site={d.site} slug={d.c.slug} title={d.c.title} headingLevel={3} rows={4} />
              </div>
            </section>
          )}
          {d.joinable && (
            <a href="#join" className={buttonPrimary + " self-start lg:hidden"}>Add your voice</a>
          )}
          {d.c.body && (
            <section className="flex flex-col gap-3.5 rounded-[14px] border border-line p-7">
              <h2 className="text-[13px] font-semibold tracking-[0.06em] text-muted uppercase">Why this matters (from the organizer)</h2>
              <div className="flex flex-col gap-3 text-[17px] leading-relaxed">
                {d.c.body.split(/\n{2,}/).map((p, i) => <p key={i} className="whitespace-pre-line">{p}</p>)}
              </div>
            </section>
          )}
          {d.letter && (
            <section className="flex flex-col gap-3" aria-labelledby="letter-h">
              <h2 id="letter-h" className="font-display text-[26px] font-semibold">The letter</h2>
              <div className="rounded-xl border border-line bg-paper-2 p-6">
                <p className="text-sm font-semibold text-muted">Subject: {d.letter.subject}</p>
                {fieldTokens(d.letter.subject + "\n" + d.letter.text).length > 0 && (
                  <p className="mt-1 text-sm text-muted">We fill in the bracketed office fields for each recipient.</p>
                )}
                <p className="mt-3 text-[15px] text-muted">Dear [your legislator],</p>
                <div className="mt-2 flex flex-col gap-3 text-base leading-relaxed">
                  <LetterParagraphs text={d.letter.text} tail={d.letter.tail} attached={d.letter.attached} />
                </div>
              </div>
            </section>
          )}
          {d.letters.length > 0 && (
            <section className="flex flex-col gap-3.5" aria-labelledby="letters-h">
              <h2 id="letters-h" className="font-display text-[26px] font-semibold">Recent letters</h2>
              <p className="text-[15px] text-muted">Shown only for people who chose to make their letter public.</p>
              {d.letters.map((l) => (
                <article key={l.id} className="flex flex-col gap-1.5 border-t border-line pt-4">
                  <p className="text-[15px] font-semibold">{l.signature}</p>
                  <p className="line-clamp-6 text-base leading-relaxed whitespace-pre-line text-body">{l.text}</p>
                </article>
              ))}
            </section>
          )}
          {placement === "section" && (
            <section id="embed" tabIndex={-1} aria-labelledby="embed-h" className="mt-2 scroll-mt-6 rounded-[14px] border border-line bg-sand p-6 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink">
              <CampaignEmbed site={d.site} slug={d.c.slug} title={d.c.title} />
            </section>
          )}
          <details className="mt-4 text-sm">
            <summary className="cursor-pointer text-muted">Report this campaign</summary>
            {actionData?.intent === "report" && "done" in actionData ? (
              <p role="status" className="mt-2 text-body">Thanks. We've sent it for another review.</p>
            ) : (
              <Form method="post" className="mt-3 flex max-w-[480px] flex-col gap-2">
                <input type="hidden" name="intent" value="report" />
                {actionData?.intent === "report" && <ErrorList errors={actionData.errors} />}
                <label className={labelClass}>What's wrong?<textarea name="reason" rows={3} maxLength={1000} className={inputClass} /></label>
                <button className={buttonOutline + " self-start"}>Send report</button>
              </Form>
            )}
          </details>
        </main>

        <aside id="join" className="flex min-w-0 flex-[1_1_380px] scroll-mt-6 flex-col gap-[18px] rounded-2xl border border-line bg-paper p-[26px] shadow-[0_2px_12px_rgba(21,23,28,0.06)] lg:sticky lg:top-6">
          {d.joinable ? (
            <>
              <h2 className="font-display text-2xl font-semibold">Add your voice</h2>
              <p className="text-[15px] text-body">Enter your address and we'll send this letter to your own legislators. {d.c.allowStories ? "You can add your own story first." : ""}</p>
              <Form method="post" className="flex flex-col gap-3">
                <input type="hidden" name="intent" value="join" />
                {actionData?.intent === "join" && <ErrorList errors={actionData.errors} />}
                {actionData?.intent === "join" && "choices" in actionData && actionData.choices && (
                  <div className="flex flex-col gap-2" role="status">
                    <p className="text-[15px] font-semibold">Which of these is your address?</p>
                    {actionData.choices.map((ch) => <Link key={ch.href} to={ch.href} className={buttonOutline + " text-left"}>{ch.label}</Link>)}
                  </div>
                )}
                <AddressRow gapY="gap-y-3">
                  <StreetAddressField className={labelClass} inputClassName={inputClass} defaultValue={joinValues?.street} />
                  <ZipField labelClassName={labelClass} inputClassName={inputClass} defaultZip={joinValues?.zip} />
                </AddressRow>
                <button className={buttonPrimary} disabled={joining}>{joining ? "Finding your legislators…" : "Continue"}</button>
              </Form>
            </>
          ) : (
            <div className="flex flex-col gap-1.5">
              <h2 className="font-display text-2xl font-semibold">{d.c.status === "archived" || d.c.ends?.passed ? "This campaign has closed" : "Not taking letters"}</h2>
              <p className="text-[15px] text-body">
                {d.c.status === "published" && d.c.ends?.passed
                  ? `It stopped taking letters on ${d.c.ends.text}. Thank you to everyone who wrote.`
                  : d.c.status === "archived"
                    ? "The organizer ended it. Thank you to everyone who wrote."
                    : "This campaign isn't accepting letters right now."}
              </p>
              <p className="text-[15px] text-body">
                You can still <Link to="/">write to your legislators</Link> in your own words.
              </p>
            </div>
          )}
          {/* While the launch box shows, its share buttons and embed code replace these. */}
          {!showLaunch && (
            <div className="flex flex-col gap-2 border-t border-line pt-4">
              <p className="text-sm font-semibold">Share this campaign</p>
              <ShareButtons url={shareUrl} text={`Write to Congress: ${d.c.title}`} />
              {d.joinable &&
                (placement === "section" ? (
                  // A plain anchor: a router link would drop the rest of the URL.
                  <a href="#embed" className="inline-flex min-h-[44px] items-center self-start text-[15px] underline">
                    Embed this campaign on your site
                  </a>
                ) : (
                  <Link to={`/embed-code?c=${encodeURIComponent(d.c.slug)}`} className="inline-flex min-h-[44px] items-center self-start text-[15px] underline">
                    Embed this campaign on your site
                  </Link>
                ))}
            </div>
          )}
        </aside>
      </div>
    </Page>
  );
}

function OrganizerBar({ d, actionData, busy }: { d: Route.ComponentProps["loaderData"]; actionData: Route.ComponentProps["actionData"]; busy: boolean }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-sand p-4 text-[15px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          You organize this campaign · <strong>{d.c.statusLabel}</strong>
          {d.c.status === "published" && d.c.moderation === "pending" && " · content review pending"}
          {d.c.status === "published" && d.c.moderation === "limited" && " · live, but kept out of Trending"}
        </span>
        <span className="flex flex-wrap gap-2">
          {d.joinable && !d.justPublished && <a href="#embed" className={buttonOutline}>Embed on your site</a>}
          {d.c.status !== "draft" && <Link to={`/c/${d.c.slug}/stats`} className={buttonOutline}>See results</Link>}
          <Link to={`/c/${d.c.slug}/edit`} className={buttonOutline}>Edit campaign</Link>
        </span>
      </div>
      {d.c.moderation === "blocked" && (
        <div className="flex flex-col gap-2 rounded-lg border border-alert-line bg-paper p-3">
          <p className="font-semibold text-danger">This campaign is hidden by our automated content review.</p>
          {d.c.moderationReason && <p className="text-body">{d.c.moderationReason}</p>}
          {actionData?.intent === "appeal" && "done" in actionData ? (
            <p role="status">Your appeal was reviewed. Reload to see the result.</p>
          ) : d.appealed ? (
            <p className="text-sm text-muted">Your appeal was reviewed and the decision stands. Editing the campaign starts a fresh review.</p>
          ) : (
            <Form method="post" className="flex flex-col gap-2">
              <input type="hidden" name="intent" value="appeal" />
              {actionData?.intent === "appeal" && <ErrorList errors={actionData.errors} />}
              <label className={labelClass}>Why should this be reconsidered? (optional)<textarea name="note" rows={2} maxLength={1000} className={inputClass} /></label>
              <button className={buttonOutline + " self-start"} disabled={busy}>Appeal: ask for a second review</button>
            </Form>
          )}
        </div>
      )}
    </div>
  );
}

function previewOf(text: string) {
  const p = letterPreview(text);
  return { text: p.body, tail: p.tail, attached: p.attached };
}
