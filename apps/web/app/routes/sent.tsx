import { noFormOffice, ownSenderOffice } from "@dio/core";
import { useEffect, useRef } from "react";
import { data, Form, Link, redirect, useNavigation, useRevalidator } from "react-router";
import { clearPageProblem, notePageProblem, openFeedback } from "~/lib/feedback-context";
import { ACTION_NETWORK_NOTE, ACTION_NETWORK_STATUS, NOT_SENT, notSentStatus } from "~/lib/message-copy";
import { DeliveryNote, OfficeFallback } from "~/components/delivery-note";
import type { Route } from "./+types/sent";
import { ErrorList, Page, SiteHeader, Steps, buttonDark, buttonOutline, buttonPrimary, inputClass } from "~/components/site";
import { env, siteUrl } from "~/lib/config.server";
import { getUser } from "~/lib/auth.server";
import { readReceipt, saveLettersHref, saveLettersRef, saveNeedsEmail, signReceipt, type Outcome } from "~/lib/receipts.server";
import { clientIp } from "~/lib/flow.server";
import { getLegislatorData } from "~/lib/legislators.server";
import { hashIp } from "~/lib/crypto.server";
import { hit } from "~/lib/rate-limit.server";
import { solveCaptcha } from "~/lib/send.server";
import { relayConfig } from "~/lib/potc.server";
import { cancelHeld, heldStatusSql } from "~/lib/held-letters.server";
import { HOLD_DAYS } from "~/lib/constants";
import { ShareButtons } from "~/components/share";
import { NoteFromSina } from "~/components/from-sina";
import { SiteSurvey } from "~/components/site-survey";
import { campaignUrl } from "~/lib/campaign-link";
import { getCampaignBySlug } from "~/lib/campaigns.server";
import { EmbedFrame, useEmbedSent, NewTab, outside, useEmbed } from "~/components/embed";
import { embedStartHref, readEmbed, withEmbed, type EmbedOptions } from "~/lib/embed";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";

export function meta({ matches }: Route.MetaArgs) {
  return [
    { title: "Message sent · Democracy.io" },
    { name: "robots", content: "noindex" },
    // These URLs can carry signed state: previews point at the home page instead.
    ...siteSocialMeta("home", { origin: siteOrigin(matches), path: "/", title: "Write to Congress in two minutes", description: "Write to your representative and senators in two minutes. Free and nonpartisan, and we never sell your information." }),
  ];
}

/** What an embedded form was about (?c=, ?to=, ?topic=), for "Write another message". */
function startOf(url: URL) {
  const v = (k: string) => {
    const x = url.searchParams.get(k);
    return x && /^[\w-]{1,80}$/.test(x) ? x : null;
  };
  return { c: v("c"), to: v("to"), topic: v("topic") };
}

/** A receipt URL that keeps an embedded page's options and start. */
function receiptHref(url: URL, embed: EmbedOptions | null, token: string, retry?: string) {
  const q = new URLSearchParams({ r: token });
  if (retry) q.set("retry", retry);
  if (embed) for (const [k, v] of Object.entries(startOf(url))) if (v) q.set(k, v);
  return withEmbed(`/sent?${q}`, embed);
}

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const embed = readEmbed(url.searchParams);
  const r = url.searchParams.get("r");
  const result = await readReceipt(r);
  if (!result) throw redirect(embed ? embedStartHref(embed, startOf(url)) : "/");
  // Phone numbers and links are extras: a letter that went must still show its receipt.
  const index = await getLegislatorData().then((d) => d.index).catch(() => null);
  const offices = Object.fromEntries(
    result.outcomes.map((o) => {
      const l = index?.byBioguideId(o.bioguideId);
      // An office with no contact form gets only its phone (or, if Phantom can't fill its form, a link to that form).
      const listed = noFormOffice(o.bioguideId);
      const contactUrl = listed ? (listed.reason === "unavailable" ? (listed.form_url ?? null) : null) : (l?.contactUrl ?? l?.website ?? null);
      return [o.bioguideId, { contactUrl, phone: l?.phone ?? null }];
    }),
  );
  const retry = new URL(request.url).searchParams.get("retry");
  // The receipt holds each office's status at send time; background deliveries finish later.
  const { outcomes, hasUnowned } = await currentOutcomes(result.outcomes);
  const campaign = result.campaign ? await getCampaignBySlug(env.DB, result.campaign.slug).catch(() => null) : null;
  const link = campaign?.status === "published" && campaign.moderation_status !== "blocked" && campaign.next_step_url
    ? campaignUrl(campaign.next_step_url, true) : null;
  const nextStep = link ? { href: link.href, domain: link.hostname, label: campaign?.next_step_label || "Learn more" } : null;
  const user = !result.signedIn && !embed ? await getUser(env.DB, request).catch(() => null) : null;
  const signedIn = result.signedIn || Boolean(user);
  const { allDone, onItsWay } = deliverySummary(outcomes);
  // Nothing to save until every letter has a record.
  const canSave = !embed && !result.signedIn && allDone && !outcomes.some((o) => o.awaitingResult) && (onItsWay > 0 || outcomes.some((o) => o.status === "submitted_unconfirmed"));
  const ref = canSave && (!user || hasUnowned) ? await saveLettersRef(request, outcomes, user?.email) : null;
  const saveHref = ref && !user ? saveLettersHref(ref) : null;
  const saveAccount = user && ref ? { email: user.email, id: user.id, ref } : null;
  const saveWithEmail = Boolean(ref && saveHref && await saveNeedsEmail(request, ref));
  return { nextStep, saveHref, saveWithEmail, saveAccount, r: r!, result: { campaign: result.campaign, signedIn, outcomes }, offices, retry, site: siteUrl(), start: startOf(url) };
}

/**
 * Overlays each office's status from the database onto the receipt's, so a queued letter shows
 * "Delivered" or "Didn't go through" once the background delivery is done. A CAPTCHA still waiting
 * shows its newest image; a database hiccup keeps the receipt as it was.
 */
async function currentOutcomes(outcomes: Outcome[]) {
  const ids = outcomes.map((o) => o.id).slice(0, 10);
  if (!ids.length) return { outcomes: [], hasUnowned: false };
  // With its hold, in one read: 'held' while we keep a letter its office's form rejected, 'cancelled' if the sender stopped it.
  const rows = await env.DB.prepare(`SELECT m.id, m.delivery_url, m.user_id IS NULL AS unowned, ${heldStatusSql("m.")} AS delivery_status FROM message_submissions m WHERE m.id IN (${ids.map(() => "?").join(",")})`)
    .bind(...ids)
    .all<{ id: string; delivery_status: string; delivery_url: string | null; unowned: number }>()
    .then((r) => r.results)
    .catch(() => []);
  const now = new Map(rows.map((r) => [r.id, r.delivery_status]));
  // A CAPTCHA still pending for an office that has since lost its contact form: record it as final.
  const dead = outcomes.filter((o) => now.get(o.id) === "captcha_needed" && noFormOffice(o.bioguideId)).map((o) => o.id);
  if (dead.length) {
    await env.DB.prepare(
      `UPDATE message_submissions SET delivery_status = 'error', delivery_error = 'no_contact_form' WHERE delivery_status = 'captcha_needed' AND id IN (${dead.map(() => "?").join(",")})`,
    )
      .bind(...dead)
      .run()
      .catch(() => {});
    for (const id of dead) now.set(id, "error");
  }
  // Another tab (or a repeat send's receipt) can have replaced the image since this receipt was signed.
  const latestImage = (o: Outcome) => rows.find((row) => row.id === o.id)?.delivery_url ?? o.captchaUrl;
  const current = outcomes.map((o): Outcome & { awaitingResult?: true; noRecord?: true } => {
    const status = now.get(o.id);
    // A repeat send can time out waiting for the first attempt, even before its CAPTCHA arrives.
    if (o.status === "submitted_unconfirmed") {
      if (!status && o.pendingUntil !== undefined) return { ...o, ...(Date.now() < o.pendingUntil ? { awaitingResult: true } : { noRecord: true }) };
      if (status === "captcha_needed") return { ...o, status, captchaUrl: latestImage(o) };
    }
    if (status === "queued_an" || status === "submitted_unconfirmed" || notSentStatus(status)) return { ...o, status, captchaUrl: undefined };
    // Even if the database read failed: a CAPTCHA for a listed office can't lead anywhere now.
    if (o.status === "captcha_needed" && noFormOffice(o.bioguideId) && status !== "success") return { ...o, status: "error", captchaUrl: undefined };
    if (status === "success" || status === "error" || status === "held" || status === "cancelled") return { ...o, status, captchaUrl: undefined };
    // A receipt that says it failed knows better: the queue refused the letter and we couldn't correct the row.
    if (status === "queued" && o.status !== "queued" && o.status !== "error") return { ...o, status: "queued", captchaUrl: undefined };
    if (o.status === "captcha_needed" && ownSenderOffice(o.bioguideId)) return { ...o, status: "captcha_required", captchaUrl: undefined };
    if (o.status === "captcha_needed" && status === "captcha_needed") return { ...o, captchaUrl: latestImage(o) };
    return o;
  });
  return { outcomes: current, hasUnowned: rows.some((row) => row.unowned && row.delivery_status !== "cancelled") };
}

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const url = new URL(request.url);
  const embed = readEmbed(url.searchParams);
  const r = String(form.get("r") ?? "");
  const result = await readReceipt(r);
  if (!result) throw redirect(embed ? embedStartHref(embed, startOf(url)) : "/");
  const id = String(form.get("id") ?? "");
  if (form.get("intent") === "cancel-held") {
    // Only a letter on this receipt. Once it's being resent it can't be stopped.
    if (!result.outcomes.some((o) => o.id === id)) return data({ error: "That message isn't on this page.", id }, { status: 400 });
    const res = await cancelHeld(env.DB, id);
    if (res === "sending") return data({ error: "We're trying to send this one right now, so it can't be stopped. Reload in a few minutes to see how it went.", id }, { status: 409 });
    // Delivered, or already cancelled or given up: the reloaded receipt shows which.
    throw redirect(receiptHref(url, embed, r));
  }
  // A late CAPTCHA can be on an unconfirmed receipt. solveCaptcha checks the live status and UID.
  const outcome = result.outcomes.find((o) => o.id === id && (o.status === "captcha_needed" || o.status === "submitted_unconfirmed"));
  if (!outcome) return data({ error: "There is no CAPTCHA to solve for that message.", id }, { status: 400 });
  const answer = String(form.get("answer") ?? "").trim();
  if (!answer) return data({ error: "Type the characters you see in the image.", id }, { status: 400 });
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (ip && !(await hit(env.DB, `captcha:${ip}`, { limit: 60, windowSeconds: 3600 })).ok) {
    return data({ error: "Too many attempts. Please wait a while, or use the office's own contact form.", id }, { status: 429 });
  }
  const res = await solveCaptcha({ db: env.DB, relay: relayConfig(env) }, id, answer);
  if (res.status === "error" && res.transient) return data({ error: "That didn't go through. Please try again in a moment.", id }, { status: 502 });
  const token = await signReceipt({
    ...result,
    outcomes: result.outcomes.map((o) =>
      o.id !== id
        ? o
        : res.status === "captcha_needed"
          ? { ...o, status: res.status, captchaUrl: res.captchaUrl ?? o.captchaUrl }
          : { ...o, status: res.status, captchaUrl: undefined },
    ),
  });
  // Always navigate to the new receipt so the page shows the office's current image.
  throw redirect(receiptHref(url, embed, token, res.status === "captcha_needed" ? id : undefined));
}

const STATUS: Record<Outcome["status"], { text: string; tone: string }> = {
  ...NOT_SENT,
  submitted_unconfirmed: { text: "Delivery unconfirmed", tone: "text-body" },
  success: { text: "Delivered", tone: "text-success" },
  queued_an: { text: ACTION_NETWORK_STATUS, tone: "text-body" },
  queued: { text: "Sending: we'll keep trying for you", tone: "text-body" },
  held: { text: "Waiting for a form fix", tone: "text-body" },
  cancelled: { text: "Not sent: you cancelled it", tone: "text-muted" },
  captcha_needed: { text: "Needs one more step", tone: "text-link" },
  error: { text: "Didn't go through", tone: "text-danger" },
};

function deliverySummary(outcomes: Outcome[]) {
  const captchas = outcomes.filter((o) => o.status === "captcha_needed");
  const allDone = captchas.length === 0;
  const delivered = outcomes.filter((o) => o.status === "success" || o.status === "queued" || o.status === "queued_an").length;
  const held = outcomes.filter((o) => o.status === "held");
  // Offices that have it, or will: what the share and thank-you sections are about.
  const onItsWay = delivered + held.length;
  return { captchas, allDone, delivered, held, onItsWay };
}

export default function Sent({ loaderData, actionData }: Route.ComponentProps) {
  const { result, site, nextStep } = loaderData;
  const r = loaderData.r;
  const embed = useEmbed();
  const nav = useNavigation();
  const { captchas, allDone, delivered, held, onItsWay } = deliverySummary(result.outcomes);
  // Still waiting to hear about one: it may yet need a CAPTCHA, so don't send the person elsewhere.
  const awaiting = result.outcomes.some((o) => o.awaitingResult);
  useEmbedSent(Boolean(embed) && allDone && !awaiting && onItsWay > 0, result.campaign?.slug ?? null, result.outcomes[0]?.id);
  const unconfirmed = result.outcomes.some((o) => o.status === "submitted_unconfirmed");
  const notSent = result.outcomes.some((o) => notSentStatus(o.status));
  const failed = result.outcomes.filter((o) => o.status === "error" || notSentStatus(o.status)).map((o) => o.bioguideId);
  // An office that didn't accept the message turns the Feedback button into "Report a problem", with those offices attached.
  const failedKey = failed.join(",");
  useEffect(() => {
    if (!failedKey) return;
    notePageProblem({ logged: false, offices: failedKey.split(",") });
    return clearPageProblem;
  }, [failedKey]);
  // Offices we're still retrying in the background: check again every 20 seconds for a few minutes.
  const queued = result.outcomes.some((o) => o.status === "queued") || awaiting;
  // A hidden tab doesn't check; it checks again as soon as it's shown.
  const { revalidate, state: revalidation } = useRevalidator();
  const idle = useRef(true);
  idle.current = revalidation === "idle";
  const checks = useRef(0);
  useEffect(() => {
    if (!queued) return;
    const check = () => {
      if (checks.current >= 15 || document.visibilityState !== "visible" || !idle.current) return;
      checks.current += 1;
      revalidate();
    };
    const t = setInterval(check, 20_000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", check);
    };
  }, [queued, revalidate]);
  const shareUrl = result.campaign ? `${site}/c/${result.campaign.slug}` : site;
  const shareText = result.campaign
    ? `I just wrote to Congress about "${result.campaign.title}". Add your voice:`
    : "I just wrote to my members of Congress. It takes two minutes:";

  const content = (
      <main
        className={
          embed
            ? `capitol-top flex flex-col rounded-[8px] ${embed.bg === "transparent" ? "border border-line" : ""} ${embed.compact ? "gap-5 px-4 pb-5 [&>:first-child]:mt-3" : "gap-6 px-5 pb-6 sm:px-7 [&>:first-child]:mt-3"}`
            : "mx-auto flex max-w-[760px] flex-col gap-7 px-6 pt-12 pb-18"
        }
      >
        {embed && !embed.compact && (
          <div className="flex justify-center">
            <Steps current={3} />
          </div>
        )}
        <div>
          <h1 className={`font-display leading-tight font-bold text-balance ${embed?.compact ? "text-[24px]" : "text-[clamp(2rem,5vw,2.75rem)]"}`}>
            {allDone ? headline(delivered, held.length, failed.length, result.outcomes.length, unconfirmed) : "Almost there."}
          </h1>
          <p className="mt-3 text-lg text-body">
            {allDone && held.length > 0
              ? `${held.length === 1 ? `${held[0].name}'s contact form isn't` : `${held.length} offices' contact forms aren't`} working right now, so we've saved your message. We usually fix broken forms within a day or two, then we'll send it and email you when it's delivered. If it still can't go through after ${HOLD_DAYS} days, we'll email you other ways to reach the office.${
                  unconfirmed || notSent ? " See each office's status below."
                    : failed.length > 0 ? ` ${failed.length === 1 ? "One more office" : `${failed.length} more offices`} didn't accept it: see below.` : ""
                }`
              : allDone && (unconfirmed || notSent)
                ? result.outcomes.length > 1 ? "See each office's status below." : null
                : allDone
                  ? onItsWay === 0
                    ? failed.length === 0
                      ? "You can still reach the office directly: see below."
                      : "Some offices' forms are temporarily broken. You can use their official contact form instead."
                    : failed.length > 0
                      ? `${failed.length === 1 ? "One office's form" : `${failed.length} offices' forms`} didn't accept it. ${
                          failed.some((id) => loaderData.offices[id]?.contactUrl || loaderData.offices[id]?.phone)
                            ? `You can still reach ${failed.length === 1 ? "that office" : "them"} directly: see below.`
                            : "See each office's status below."
                        } Thank you for speaking up.`
                      : "Offices log every constituent message by topic. Thank you for speaking up."
                  : captchas.length === 1
                    ? "One office asks you to prove you're a person before it accepts your message."
                    : `${captchas.length} offices ask you to prove you're a person before they accept your message.`}
          </p>
        </div>

        <ul className="flex flex-col divide-y divide-line rounded-xl border border-line" aria-label="Delivery status">
          {result.outcomes.map((o) => (
            <li key={o.id} className="flex flex-col gap-3 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-semibold">{o.name}</span>
                <span className={`text-sm font-medium ${STATUS[o.status].tone}`}>{STATUS[o.status].text}</span>
              </div>
              <DeliveryNote status={o.awaitingResult ? "awaiting_result" : o.noRecord ? "no_record" : o.status} office={loaderData.offices[o.bioguideId]} />
              {o.status === "queued_an" && <p className="text-sm text-body">{ACTION_NETWORK_NOTE}</p>}
              {o.status === "captcha_needed" && (
                <Form method="post" className="flex flex-col gap-2.5">
                  <input type="hidden" name="r" value={r} />
                  <input type="hidden" name="id" value={o.id} />
                  {actionData && "id" in actionData && actionData.id === o.id ? (
                    <ErrorList errors={[actionData.error]} />
                  ) : (
                    loaderData.retry === o.id && <ErrorList errors={["That wasn't quite right. Here's a new image to try."]} />
                  )}
                  {o.captchaUrl && (
                    <img key={o.captchaUrl} src={o.captchaUrl} alt="CAPTCHA image from the office's website. Type the characters it shows." className="max-w-[300px] rounded border border-line bg-white p-1 text-[#2b2b2e]" />
                  )}
                  <div className="flex flex-wrap gap-2">
                    <label className="sr-only" htmlFor={`ans-${o.id}`}>Characters in the image</label>
                    <input key={o.captchaUrl} id={`ans-${o.id}`} name="answer" autoComplete="off" autoCapitalize="off" spellCheck={false} required className={`${inputClass} max-w-[220px]`} placeholder="Type what you see" />
                    <button className={buttonDark} disabled={nav.state === "submitting"}>Submit</button>
                  </div>
                  <p className="text-[13px] text-muted">
                    This comes from the office's own website. An audio version isn't available, sorry.
                    {(loaderData.offices[o.bioguideId]?.contactUrl || loaderData.offices[o.bioguideId]?.phone) && " Can't read it? "}
                    <OfficeFallback office={loaderData.offices[o.bioguideId]} />
                  </p>
                </Form>
              )}
              {o.status === "held" && (
                <div className="flex flex-col gap-2 text-sm text-body">
                  {(!allDone || loaderData.offices[o.bioguideId]?.phone) && <p>
                    {/* Once nothing waits on a CAPTCHA, the text above the list already says this. */}
                    {!allDone && "We've saved your message. Once the office's form is fixed, we'll send it and email you when it's delivered. "}
                    {loaderData.offices[o.bioguideId]?.phone && (
                      <>
                        If it can't wait, call the office at <a href={`tel:${loaderData.offices[o.bioguideId]!.phone}`}>{loaderData.offices[o.bioguideId]!.phone}</a>.
                      </>
                    )}
                  </p>}
                  {actionData && "id" in actionData && actionData.id === o.id && <ErrorList errors={[actionData.error]} />}
                  <Form method="post" preventScrollReset>
                    <input type="hidden" name="r" value={r} />
                    <input type="hidden" name="id" value={o.id} />
                    <input type="hidden" name="intent" value="cancel-held" />
                    <button
                      className="-my-2 inline-flex min-h-[44px] items-center text-left text-link underline underline-offset-2 hover:no-underline disabled:opacity-60"
                      aria-label={`Don't send it to ${o.name}: I'll contact the office myself`}
                      disabled={nav.state !== "idle" && nav.formData?.get("id") === o.id}
                    >
                      Don't send it: I'll contact the office myself
                    </button>
                  </Form>
                </div>
              )}
              {o.status === "cancelled" && (
                <p className="text-sm text-body">
                  We deleted the saved copy and your contact details. <OfficeFallback office={loaderData.offices[o.bioguideId]} />
                </p>
              )}
              {o.status === "error" && (
                <p className="text-sm text-body">
                  The office's form didn't accept it. <OfficeFallback office={loaderData.offices[o.bioguideId]} />{" "}
                  We track these failures and fix broken forms; you can also{" "}
                  <Link
                    to={`/feedback?kind=problem&from=%2Fsent&offices=${o.bioguideId}`}
                    {...(embed ? outside : {})}
                    onClick={(e) => {
                      // With JavaScript running, the Feedback panel opens here, with the offices attached.
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                      if (openFeedback("problem", [o.bioguideId])) e.preventDefault();
                    }}
                  >
                    tell us what happened
                    {embed && <NewTab />}
                  </Link>
                  .
                </p>
              )}
            </li>
          ))}
        </ul>

        {allDone && !awaiting && onItsWay > 0 && nextStep && (
          <div className="flex flex-col items-start gap-2 wrap-anywhere">
            <a className={buttonPrimary + " max-w-full text-center"} href={nextStep.href} {...outside} rel="noopener noreferrer">
              {nextStep.label}<NewTab />
            </a>
            <p className="text-sm text-muted">
              Added by the campaign organizer. It goes to <bdi>{nextStep.domain}</bdi>{!/(^|\.)democracy\.io\.?$/.test(nextStep.domain) && ", a site Democracy.io doesn't run"}.
            </p>
          </div>
        )}

        {(loaderData.saveHref || loaderData.saveAccount) && !embed && (
          <section aria-labelledby="save-h" className="flex flex-col gap-2 rounded-xl border border-line p-6">
            <h2 id="save-h" className="font-display text-xl font-semibold">
              {result.signedIn ? "Add this message to your account" : "Save this message to your account"}
            </h2>
            {loaderData.saveAccount ? (
              <Form method="post" action="/account" className="flex flex-col gap-2">
                <input type="hidden" name="intent" value="save-guest" />
                <input type="hidden" name="ref" value={loaderData.saveAccount.ref} />
                <input type="hidden" name="account" value={loaderData.saveAccount.id} />
                <p className="text-[15px] text-body">You sent this before signing in. Add it to the history for {loaderData.saveAccount.email}.</p>
                <button className={buttonOutline + " self-start"} disabled={nav.state !== "idle"}>Add this message</button>
              </Form>
            ) : (
              <>
                <p className="text-[15px] text-body">Sign in or create a free account and we'll add this message to your history. No password: we email you a link.</p>
                <p className="text-sm text-muted">This works in this browser for 6 hours after sending.{loaderData.saveWithEmail && " Use the email address you put on the message."}</p>
                {loaderData.saveHref && <Link to={loaderData.saveHref} className={buttonOutline + " self-start"}>Sign in or create an account</Link>}
              </>
            )}
          </section>
        )}

        {/* Asked once per browser, and not inside another site's page, where "the old site" means nothing. */}
        {allDone && onItsWay > 0 && !embed && <SiteSurvey />}

        {allDone && onItsWay > 0 && (
          <section className="flex flex-col gap-3 rounded-xl bg-sand p-6" aria-labelledby="share-h">
            <h2 id="share-h" className="font-display text-xl font-semibold">Ask a friend to write too</h2>
            <p className="text-[15px] text-body">Offices pay attention to volume. One share often brings in two or three more messages.</p>
            <ShareButtons url={shareUrl} text={shareText} />
          </section>
        )}

        {!result.signedIn && allDone && !awaiting && !embed && !loaderData.saveHref && (
          <section className="flex flex-col gap-2 rounded-xl border border-line p-6">
            <h2 className="font-display text-xl font-semibold">Save time next time</h2>
            <p className="text-[15px] text-body">A free account remembers your details and keeps a history of messages you send while signed in. No password: we email you a sign-in link.</p>
            <Link to="/sign-in?next=/account" className={buttonOutline + " self-start"}>Create an account</Link>
            <p className="text-sm text-muted">Already have an account? <Link className="-my-2 inline-flex min-h-[44px] items-center underline" to="/sign-in?next=/account">Sign in</Link></p>
          </section>
        )}
        {allDone && <div className="flex flex-wrap gap-3">
          <Link to={embed ? embedStartHref(embed, loaderData.start) : "/"} className={buttonPrimary}>Write another message</Link>
          {!embed && <Link to="/campaigns" className={buttonOutline}>Browse campaigns</Link>}
        </div>}

        {allDone && onItsWay > 0 && !embed && <NoteFromSina />}
      </main>
  );
  return embed ? (
    <EmbedFrame options={embed}>{content}</EmbedFrame>
  ) : (
    <Page header={<SiteHeader minimal><Steps current={3} /></SiteHeader>}>{content}</Page>
  );
}

/** The page's heading once nothing waits on a CAPTCHA. Held letters count as on their way, but not as delivered. */
function headline(delivered: number, held: number, failed: number, total: number, unconfirmed: boolean): string {
  if (unconfirmed) return total === 1 ? "Delivery is unconfirmed." : "Your message status by office";
  if (delivered === 0 && held === 0) return failed === 0 ? "We won't send your message." : "Your message didn't go through.";
  if (delivered === 0) return held === total ? "We've saved your message, and we'll send it soon." : "Your message hasn't gone through yet.";
  if (delivered < total) return `Your message is on its way to ${delivered} of ${total} offices.`;
  return "Your message is on its way.";
}
