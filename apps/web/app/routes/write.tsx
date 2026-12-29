import { useEffect, useMemo, useRef, useState } from "react";
import { data, Form, Link, redirect, useNavigation, useRevalidator, type ShouldRevalidateFunctionArgs } from "react-router";
import type { Route } from "./+types/write";
import { ErrorList, Page, SiteHeader, Steps, buttonPrimary, inputClass, labelClass } from "~/components/site";
import { WritingHelp, type MessageNote } from "~/components/writing-help";
import { env } from "~/lib/config.server";
import { getUser } from "~/lib/auth.server";
import { hashIp, sha256Hex } from "~/lib/crypto.server";
import { guestSendHeaders, mayStillSave, newReceipt, startedAsGuest } from "~/lib/receipts.server";
import {
  clientIp,
  districtLabel,
  formsFor,
  currentAddress,
  legislatorsFor,
  readAddress,
  greetingFor,
  recipientName,
} from "~/lib/flow.server";
import { messageMaxLength, officeErrors, phoneRequired, prefixOptions, topicOptions } from "~/lib/potc.server";
import { formatPhone, logSendError, validateSend } from "~/lib/send.server";
import { hasUnit, withUnit } from "~/lib/address.server";
import { MAX_MESSAGE, MAX_NAME, MAX_SUBJECT, ORGANIZER_UPDATES } from "~/lib/constants";
import { officeFor, templateHash, campaignAllows, deliver, loadCampaign } from "~/lib/deliver.server";
import { getLegislatorData, membersChanging } from "~/lib/legislators.server";
import { getIssueBySlug } from "~/lib/issues.server";
import { hit } from "~/lib/rate-limit.server";
import { requestTopics } from "~/lib/topic-suggestions";
import { letterBody, placeLine, withoutGreeting } from "~/lib/letter";
import { fillFields, fieldTokens, officeFields } from "~/lib/office-fields";
import { formatEnd } from "~/lib/campaign-end";
import { notSentStatus, senderOutcome } from "~/lib/message-copy";
import { sendCopy } from "~/lib/message-copy.server";
import { honorific, shortTitle } from "~/lib/legislator-page";
import { MSG_SCROLL, embedStartHref, readEmbed, withEmbed } from "~/lib/embed";
import { legislatorPath, noFormLabel, noFormOffice, noFormReasonText } from "@dio/core";
import { EmbedFrame, NewTab, outside, reveal, useEmbed } from "~/components/embed";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";

export function meta({ matches }: Route.MetaArgs) {
  return [
    { title: "Write your message · Democracy.io" },
    { name: "robots", content: "noindex" },
    // These URLs can carry signed state: previews point at the home page instead.
    ...siteSocialMeta("home", { origin: siteOrigin(matches), path: "/", title: "Write to Congress in two minutes", description: "Write to your representative and senators in two minutes. Free and nonpartisan, and we never sell your information." }),
  ];
}


export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  let token = url.searchParams.get("a");

  const embed = readEmbed(url.searchParams);
  const start = { c: url.searchParams.get("c"), to: url.searchParams.get("to"), topic: url.searchParams.get("topic") };

  const signed = await readAddress(token);
  if (!signed) {
    if (embed) throw redirect(embedStartHref(embed, start));
    throw redirect(await siteStartHref(start));
  }

  const address = await currentAddress(signed);
  const joined = await loadCampaign(url.searchParams.get("c"));
  // The campaign closed (its end time passed, or the organizer ended it) after they started: its page or embed says so.
  if (start.c && !joined) {
    if (embed) throw redirect(embedStartHref(embed, start));
    throw redirect(`/c/${encodeURIComponent(start.c)}`);
  }
  const campaignTopicSlug = joined?.campaign.issue_id
    ? ((await env.DB.prepare("SELECT slug FROM issues WHERE id = ? AND status = 'active'").bind(joined.campaign.issue_id).first<{ slug: string }>())?.slug ?? null)
    : null;
  let legislators = await legislatorsFor(address);
  if (joined?.campaign.recipients === "senate") legislators = legislators.filter((l) => l.chamber === "senate");
  if (joined?.campaign.recipients === "house") legislators = legislators.filter((l) => l.chamber === "house");

  const { forms, relayDown } = await formsFor(legislators.map((l) => l.bioguideId));
  const to = url.searchParams.get("to")?.toUpperCase() || null;
  // Arrived for an office that can't take messages (no contact form): say so, and leave the others for the person to pick.
  // (Also when that office doesn't represent this address: nobody gets picked for them.)
  const toLeg = to ? (legislators.find((l) => l.bioguideId === to) ?? (await getLegislatorData()).index.byBioguideId(to)) : undefined;
  const toForm = toLeg ? forms.find((f) => f.bioguideId === toLeg.bioguideId) : undefined;
  const toListed = toLeg ? noFormOffice(toLeg.bioguideId) : undefined;
  const toBlocked =
    toLeg && (toListed || (toForm && !toForm.supported))
      ? {
          name: recipientName(toLeg),
          why: toListed
            ? noFormReasonText(toListed.reason, shortTitle(toLeg), toLeg.termEnd)
            : `${shortTitle(toLeg)}'s office can't take messages through Democracy.io yet.`,
          phone: toLeg.phone ?? null,
          formUrl: toListed?.reason === "unavailable" ? (toListed.form_url ?? null) : null,
          represents: legislators.some((l) => l.bioguideId === toLeg.bioguideId),
        }
      : null;
  // Arrived from a legislator's page, but that legislator doesn't represent this address.
  const toMissing = to && !toBlocked && !legislators.some((l) => l.bioguideId === to) ? (await getLegislatorData()).index.byBioguideId(to) : undefined;
  const topicSlug = url.searchParams.get("topic");
  const topic = topicSlug ? await getIssueBySlug(env.DB, topicSlug) : null;
  // An embedded form never acts as a signed-in visitor: another site's frame
  // mustn't be able to show (or send with) someone's saved details.
  const user = embed ? null : await getUser(env.DB, request);
  const saved = user
    ? await env.DB.prepare("SELECT name_prefix, first_name, last_name, phone FROM saved_details WHERE user_id = ?").bind(user.id).first<{
        name_prefix: string | null; first_name: string | null; last_name: string | null; phone: string | null;
      }>()
    : null;
  const facts = user
    ? (await env.DB.prepare("SELECT text FROM about_facts WHERE user_id = ? ORDER BY created_at").bind(user.id).all<{ text: string }>()).results.map((f) => f.text)
    : [];

  const place = placeLine(address.components, address.state);
  return {
    token: token!,
    place,
    // The unit field: none once the address has a unit; tucked behind a link for what the
    // Postal Service lists as one delivery point (houses, but also some duplexes); else shown.
    address: {
      label: address.address,
      state: address.state,
      unit: hasUnit(address) ? ("none" as const) : address.units === false ? ("offer" as const) : ("ask" as const),
      units: address.units === true,
    },
    offices: legislators.map((l) => {
      const form = forms.find((f) => f.bioguideId === l.bioguideId)!;
      return {
        bioguideId: l.bioguideId,
        name: recipientName(l),
        label: `${recipientName(l)} (${districtLabel(l)})`,
        honorific: `${honorific(l)} ${l.lastName}`,
        supported: form.supported,
        noForm: form.noForm ? noFormLabel(form.noForm) : null,
        // Offices without a form get their website; one whose form Phantom can't fill gets that form.
        contactUrl: form.noForm
          ? form.noForm === "unavailable"
            ? noFormOffice(l.bioguideId)?.form_url
            : undefined
          : (form.contactUrl ?? l.contactUrl),
        phone: l.phone ?? null,
        website: l.website ?? null,
        checked: form.supported && !toBlocked && (!to || Boolean(toMissing) || to === l.bioguideId),
        topics: topicOptions(form),
        // The office's own limit on the whole letter, or null when it has none.
        maxLength: messageMaxLength([form]) ?? null,
        subjectLimit: Math.min(MAX_SUBJECT, form.elements.find((e) => e.value === "$SUBJECT")?.maxLength ?? MAX_SUBJECT),
        greeting: greetingFor(l),
        fields: joined ? officeFields(l) : undefined,
      };
    }),
    relayDown,
    membersChanging: await membersChanging(),
    houseUnknown: Boolean(address.houseUnknown),
    // Only offices the person can pick decide which titles and details are needed.
    prefixes: prefixOptions(forms.filter((f) => f.supported)),
    phoneRequired: phoneRequired(forms.filter((f) => f.supported)),
    toMissing: toMissing ? recipientName(toMissing) : null,
    toBlocked,
    topicName: topic?.status === "active" ? topic.name : null,
    topicSlug: (topic?.status === "active" ? topic.slug : null) ?? campaignTopicSlug,
    restrictedTo: joined && joined.campaign.recipients !== "all" ? joined.campaign.recipients : null,
    signedIn: Boolean(user),
    userEmail: user?.email ?? null,
    saved,
    facts,
    campaign: joined
      ? {
          slug: joined.campaign.slug,
          title: joined.campaign.title,
          versionId: joined.version.id,
          templateHash: await templateHash(joined),
          subject: joined.version.subject,
          // Without the organizer's own "Dear …," line: each office gets its own greeting (lib/letter.ts).
          letter: withoutGreeting(joined.version.letter_text),
          allowStories: Boolean(joined.campaign.allow_stories),
          showPublicLetters: Boolean(joined.campaign.show_public_letters),
          askForUpdates: Boolean(joined.campaign.ask_for_updates),
          closes: joined.campaign.ends_at ? formatEnd(joined.campaign.ends_at, joined.campaign.ends_tz) : null,
        }
      : null,
    mode: url.searchParams.get("mode") === "own" ? "own" : "as-written",
    start,
    // Where "Change address" and "Back" go outside an embed.
    startHref: await siteStartHref(start),
  };
}

/** Background API calls should never reload the office forms. */
export function shouldRevalidate({ formAction, actionStatus, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  if (formAction?.startsWith("/api/")) return false;
  // 409: the offices changed under the person; reload them so the page shows the new list.
  if (actionStatus === 409) return true;
  // 410: the campaign closed while they wrote. Reloading would take them to its page and lose their words.
  if (actionStatus === 410) return false;
  return defaultShouldRevalidate;
}

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const s = (k: string) => String(form.get(k) ?? "");
  const url = new URL(request.url);
  const embed = readEmbed(url.searchParams);
  const verified = await readAddress(s("a"));
  if (!verified) return data({ errors: ["Your session expired. Please enter your address again."] }, { status: 400 });
  const unit = s("unit").trim();
  const address = withUnit(await currentAddress(verified), unit);

  const joined = await loadCampaign(s("c") || null);
  const legislators = await legislatorsFor(address);
  const chosen = new Set(form.getAll("to").map(String));
  const picked = legislators.filter((l) => chosen.has(l.bioguideId) && campaignAllows(joined, l));
  // Someone they ticked can't get it any more (the address's legislators changed): never send to fewer people quietly.
  if (picked.length !== chosen.size) {
    const changed = address.houseUnknown
      ? "We couldn't check which House district this address is in, so nothing was sent. Check the recipients below and send again."
      : "The offices for this address changed since the page loaded. Check the recipients and send again.";
    return data({ errors: [changed], unit: unit.slice(0, 40) }, { status: 409 });
  }

  // A campaign letter is the campaign's text plus, optionally, the person's own story.
  let message = s("message").replace(/\r\n/g, "\n");
  let subject = s("subject").trim();
  if (joined && s("mode") !== "own") {
    message = joined.version.letter_text;
    subject = joined.version.subject;
  }

  if (joined && ((s("v") && s("v") !== joined.version.id) || (s("templateHash") && s("templateHash") !== await templateHash(joined)))) {
    return data({ errors: ["The organizer just updated this campaign's letter. We've loaded the new version: please read it again before sending."], unit: unit.slice(0, 40) }, { status: 409 });
  }
  if (!joined && s("c")) {
    return data(
      {
        errors: ["This campaign closed while you were writing, so nothing was sent. The letter is yours to edit now: press Send to send it as your own message."],
        unit: unit.slice(0, 40),
        closed: true as const,
      },
      { status: 410 },
    );
  }

  const phone = formatPhone(s("phone"));
  const sender = {
    namePrefix: s("prefix") || undefined,
    firstName: s("firstName").trim(),
    lastName: s("lastName").trim(),
    email: s("email").trim(),
    ...phone,
    county: s("county") || undefined,
  };
  const errors = validateSend({ subject, message, recipients: picked, sender });
  if (s("phone").trim() && !phone.phone) errors.push("Check your phone number: it needs 10 digits.");
  let lookup: Awaited<ReturnType<typeof formsFor>> | undefined;
  if (!errors.length) {
    lookup = await formsFor(picked.map((l) => l.bioguideId));
    const { forms } = lookup;
    errors.push(...officeErrors(forms, picked.map((l) => officeFor(l, joined)), message, sender, { subject, place: placeLine(address.components, address.state) }));
  }
  if (errors.length) return data({ errors, unit: unit.slice(0, 40) }, { status: 400 });

  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  const emailKey = await sha256Hex(`email:${sender.email.toLowerCase()}`);
  const limits = await Promise.all([
    ip ? hit(env.DB, `send:${ip}`, { limit: 20, windowSeconds: 3600 }) : { ok: true },
    hit(env.DB, `send:${emailKey}`, { limit: 10, windowSeconds: 3600 }),
  ]);
  if (limits.some((l) => !l.ok)) return data({ errors: ["You've sent a lot of messages in the last hour. Please try again later."], unit: unit.slice(0, 40) }, { status: 429 });

  const user = embed ? null : await getUser(env.DB, request);
  const chosenTopics = Object.fromEntries(picked.map((l) => [l.bioguideId, s(`topic_${l.bioguideId}`)]));
  const outcomes = await deliver({
    address,
    picked,
    sender,
    subject,
    message,
    joined,
    lookup,
    chosenTopics,
    userId: user?.id ?? null,
    wantsPublic: form.get("public") === "on",
    followUpdates: form.get("followUpdates") === "on",
    endpoint: embed ? (joined ? "/embed?c" : "/embed") : joined ? "/write?c" : "/write",
    ipHash: ip,
  });

  if (user && form.get("saveDetails") === "on") {
    try {
      await env.DB.prepare(
        `INSERT INTO saved_details (user_id, name_prefix, first_name, last_name, phone, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET name_prefix = excluded.name_prefix, first_name = excluded.first_name,
           last_name = excluded.last_name, phone = excluded.phone, updated_at = excluded.updated_at`,
      )
        .bind(user.id, sender.namePrefix ?? null, sender.firstName, sender.lastName, sender.phone ?? null, new Date().toISOString())
        .run();
    } catch (err) {
      logSendError("Could not save contact details", picked.map((l) => l.bioguideId).join(","), err);
    }
  }

  // People may need their text to use the office's own form.
  const kept = outcomes.map((o) => ({ ...o, status: senderOutcome(o.error) ?? o.status }))
    .filter((o) => o.status !== "error" && (user || !o.unsaved || o.pendingUntil !== undefined));
  // A guest's copy is a link to the saved letter, so it needs one that's saved or may still be.
  if (form.get("copy") === "on" && kept.some((o) => user || !o.unsaved || mayStillSave(o))) {
    const offices = kept.map((o) => picked.find((l) => l.bioguideId === o.bioguideId)!);
    await sendCopy({
      user, typedEmail: sender.email, subject, message, signer: sender, place: placeLine(address.components, address.state),
      greeting: greetingFor(offices[0]), fields: joined ? officeFields(offices[0]) : undefined,
      unconfirmed: offices.flatMap((l, index) => kept[index].status === "submitted_unconfirmed"
        ? [{ name: recipientName(l), phone: l.phone, index, pending: kept[index].pendingUntil !== undefined }] : []),
      notSent: offices.flatMap((l, index) => {
        const { status, recipientName: name } = kept[index];
        return notSentStatus(status) ? [{ name, status, index, phone: l.phone, contactUrl: user ? l.contactUrl ?? l.website : undefined }] : [];
      }),
      delayed: kept.flatMap((o, index) => o.outage ? [index] : []),
      queuedWithAn: kept.filter((o) => o.status === "queued_an").map((o) => o.recipientName),
      recipients: offices.map((l) => officeFields(l).MEMBER), submissionIds: kept.map((o) => o.submissionId),
    }).catch(() => {});
  }

  const guest = !user || startedAsGuest(outcomes);
  const result = await newReceipt(outcomes, joined?.campaign ?? null, !guest);
  if (!embed) {
    const headers = guest ? await guestSendHeaders(request, outcomes, sender.email) : undefined;
    throw redirect(`/sent?r=${encodeURIComponent(result)}`, { headers });
  }
  // Embedded: keep the options, and what the form was about for "Write another message".
  const start = new URLSearchParams({ r: result });
  for (const k of ["c", "to", "topic"]) {
    const v = url.searchParams.get(k);
    if (v && /^[\w-]{1,80}$/.test(v)) start.set(k, v);
  }
  throw redirect(withEmbed(`/sent?${start}`, embed));
}

type Office = Route.ComponentProps["loaderData"]["offices"][number];

function TopicPicker({ office, value, suggested, onChange }: { office: Office; value: string; suggested: boolean; onChange: (v: string) => void }) {
  if (!office.topics.length) return null;
  const label = office.topics.find((t) => t.value === value)?.label;
  return (
    <label className="flex flex-wrap items-center gap-2.5 text-sm">
      <span className="min-w-[140px] font-medium text-ink">{office.name}</span>
      <select
        name={`topic_${office.bioguideId}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-[44px] max-w-full min-w-0 flex-1 rounded-[6px] border border-field bg-paper px-3 py-2 text-base text-ink focus:border-ink"
      >
        <option value="">Pick for me when I send</option>
        {office.topics.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </select>
      {suggested && label && <span className="text-xs font-medium text-muted">suggested</span>}
    </label>
  );
}

export default function Write({ loaderData, actionData }: Route.ComponentProps) {
  const d = loaderData;
  const embed = useEmbed();
  // "Change address" and "Back" return to where the person started (campaign, legislator or topic page), not the home page.
  const startHref = embed ? embedStartHref(embed, d.start) : d.startHref;
  // In an embed the error box can be screens above the Send button, and only the host page can scroll.
  const errorsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (embed && actionData?.errors?.length) reveal(errorsRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionData]);
  const nav = useNavigation();
  const recheck = useRevalidator();
  // Until the receipt is on screen: a second press while it loads would send again.
  const sending = nav.state !== "idle" && nav.formMethod === "POST";
  const [mode, setMode] = useState<"as-written" | "own">(d.campaign ? (d.mode as "as-written" | "own") : "own");
  // The campaign closed while they wrote: what's on screen becomes their own message.
  // Latched: a later error (a missing phone) mustn't hand the letter back to the closed campaign.
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    if (actionData && "closed" in actionData && actionData.closed) {
      setClosed(true);
      setMode("own");
    }
  }, [actionData]);
  const [checked, setChecked] = useState<Record<string, boolean>>(() => Object.fromEntries(d.offices.map((o) => [o.bioguideId, o.checked])));
  // The boxes are uncontrolled so a tick or untick made before the page finished loading (slow phones)
  // isn't silently undone by hydration. Read what the boxes say once React takes over, and again
  // whenever the set of offices that can be ticked changes (boxes mount ticked by default).
  const recipientsRef = useRef<HTMLFieldSetElement>(null);
  const officesKey = d.offices.map((o) => `${o.bioguideId}:${o.supported ? 1 : 0}`).join(",");
  useEffect(() => {
    const boxes = recipientsRef.current?.querySelectorAll<HTMLInputElement>('input[name="to"]') ?? [];
    const next: Record<string, boolean> = {};
    boxes.forEach((b) => (next[b.value] = b.checked));
    setChecked(next);
  }, [officesKey]);
  /** Ticked, and the office can take the message: the same rule the form's checkboxes send by. */
  const isOn = (o: { bioguideId: string; supported: boolean }) => o.supported && Boolean(checked[o.bioguideId]);
  // What the person typed. In "Send as written" mode the campaign's own text is shown (and sent) instead.
  const [customSubject, setSubject] = useState(d.campaign?.subject ?? d.topicName ?? "");
  const [customMessage, setMessage] = useState(d.campaign?.letter ?? "");
  const [note, setNote] = useState<MessageNote | null>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  // Writing help at work: the Message box pulses while it writes, then types the result in.
  const [writing, setWriting] = useState(false);
  const [typing, setTyping] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  const typingTimer = useRef<ReturnType<typeof setInterval>>(undefined);
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearInterval(typingTimer.current);
      clearTimeout(flashTimer.current);
    },
    [],
  );
  const reducedMotion = () => Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  function showOff(box: HTMLElement | null) {
    // Bring the box into view (on a phone, Writing help sits below it), so they see it fill in.
    if (!box) return;
    // In an embed that embed.js sizes to fit, only the host page can scroll.
    if (window.parent !== window) {
      window.parent.postMessage({ type: MSG_SCROLL, top: Math.max(0, box.getBoundingClientRect().top + window.scrollY - 80) }, "*");
    }
    const r = box.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) box.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
  }
  function writingChanged(on: boolean) {
    setWriting(on);
    if (on) showOff(messageRef.current);
  }
  /** In an embed, a link to Writing help has to ask the host page to scroll. */
  function toHelp(ev: React.MouseEvent) {
    if (window.parent === window) return;
    ev.preventDefault();
    reveal(document.getElementById("writing-help"));
  }
  /** Stops typing the text in and shows all of it. */
  function finishTyping() {
    clearInterval(typingTimer.current);
    setTyping(null);
  }
  /** Types the text into the Message box over a second or so. The real value is set at once. */
  function typeIn(text: string) {
    clearInterval(typingTimer.current);
    clearTimeout(flashTimer.current);
    const done = () => {
      setTyping(null);
      setFlash(true);
      flashTimer.current = setTimeout(() => setFlash(false), 1800);
      // Back to the top, where the new words start.
      requestAnimationFrame(() => messageRef.current && (messageRef.current.scrollTop = 0));
    };
    // Already in the box (they clicked in while we wrote): don't type over their cursor.
    if (reducedMotion() || document.activeElement === messageRef.current) return done();
    const parts = text.split(/(\s+)/);
    // By the clock, not by ticks: a background tab slows timers right down.
    const start = performance.now();
    const length = 1200;
    setTyping("");
    typingTimer.current = setInterval(() => {
      const shown = Math.ceil(((performance.now() - start) / length) * parts.length);
      const box = messageRef.current;
      if (shown >= parts.length) {
        clearInterval(typingTimer.current);
        done();
        return;
      }
      setTyping(parts.slice(0, shown).join(""));
      if (box) box.scrollTop = box.scrollHeight;
    }, 22);
  }
  // What was typed in the unit field, kept when the form comes back with an error.
  const typedUnit = (actionData as { unit?: string } | undefined)?.unit;
  const [topics, setTopics] = useState<Record<string, { value: string; suggested: boolean }>>({});
  const count = d.offices.filter(isOn).length;
  // Before scripts load, ticking a box can't update `count`: keep Send usable (the action refuses an empty pick).
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const noneTicked = count === 0 && (hydrated || !d.offices.some((o) => o.supported));
  const editable = !d.campaign || mode === "own";
  const [names, setNames] = useState({ first: d.saved?.first_name ?? "", last: d.saved?.last_name ?? "" });
  // Names typed before the page finished loading, or restored by the browser, count too.
  useEffect(() => {
    const read = (n: string) => document.querySelector<HTMLInputElement>(`input[name="${n}"]`)?.value;
    const first = read("firstName");
    const last = read("lastName");
    if (first !== undefined || last !== undefined) setNames((was) => ({ first: first ?? was.first, last: last ?? was.last }));
    // So do a subject and message. Not on a campaign: Back could restore an older letter the organizer has since
    // changed, and it would send as if it were the new one.
    if (d.campaign) return;
    setSubject((was) => read("subject") ?? was);
    setMessage((was) => messageRef.current?.value ?? was);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The campaign letter, shown as written, is never typed over.
  useEffect(() => {
    if (!editable) finishTyping();
  }, [editable]);
  const subject = editable ? customSubject : d.campaign!.subject;
  const message = editable ? customMessage : d.campaign!.letter;
  const firstOffice = d.offices.find(isOn);
  const hasFields = d.campaign && !closed && fieldTokens(subject + "\n" + message).length > 0;
  const preview = hasFields ? firstOffice?.fields : undefined;
  const filledSubject = fillFields(subject, preview);
  const filledMessage = fillFields(message, preview);
  // Each office has its own limit, and we add a greeting ("Dear Senator …,") and a signature
  // with their name and city, as typed (a typical length until they type it), exactly as the send does.
  const signer = { firstName: names.first.trim() || "Firstname", lastName: names.last.trim() || "Lastname" };
  // Show the remaining room in the tightest office, including field expansion.
  const limits = d.offices.filter(isOn).map((o) => {
    const fields = closed ? undefined : o.fields;
    const filled = fillFields(message, fields);
    const room = o.maxLength === null ? Infinity : o.maxLength - letterBody(o.greeting, filled, signer, d.place).length;
    return {
      name: o.name,
      remaining: Math.min(MAX_MESSAGE - filled.trim().length, room),
      subjectLimit: o.subjectLimit,
      subjectLength: fillFields(subject.trim(), fields).length,
    };
  });
  const longSubject = limits.find((o) => o.subjectLength > o.subjectLimit);
  const remaining = Math.min(MAX_MESSAGE - message.length, ...limits.map((o) => o.remaining));
  const maxLength = Math.max(0, message.length + remaining);
  const displayLength = editable ? message.length : filledMessage.length;
  const over = remaining < 0;
  const tightest = limits.find((o) => o.remaining === remaining)?.name;

  // Suggest each office's topic as the person writes (debounced).
  useEffect(() => {
    const text = `${subject}\n\n${message}`;
    if (text.trim().split(/\s+/).length < 7) return;
    const offices = d.offices.filter((o) => o.supported && o.topics.length).map((o) => ({ bioguideId: o.bioguideId, options: o.topics }));
    if (!offices.length) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const perOffice = await requestTopics(text, offices, controller.signal);
      if (!perOffice) return;
      setTopics((prev) => {
        const next = { ...prev };
        for (const [id, value] of Object.entries(perOffice)) {
          // Keep manual choices, including any made while the request was pending.
          if (!prev[id]?.value || prev[id].suggested) next[id] = { value, suggested: true };
        }
        return next;
      });
    }, 1200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // Only edits should trigger a new lookup, not reloading the office list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject, message]);

  const recipientsForHelp = useMemo(() => d.offices.filter(isOn).map((o) => o.honorific), [d.offices, checked]);

  const content = (
      <div className={embed ? "" : "min-h-full bg-sand"}>
        <div className={embed ? "flex flex-wrap items-start gap-4" : "mx-auto flex max-w-[1140px] flex-wrap items-start gap-7 px-4 py-6 sm:px-6 md:py-10"}>
          {/* The main landmark is the letter form alone: the writing help beside it is its own complementary landmark. */}
          <main className="flex min-w-0 flex-[999_1_600px] flex-col">
          <Form
            method="post"
            className="flex min-w-0 flex-col overflow-hidden rounded-[8px] border border-line bg-paper shadow-[0_12px_30px_-16px_rgba(43,43,46,0.12)]"
            aria-labelledby="write-h"
          >
            <div className="capitol-bar h-[4px] w-full" aria-hidden="true" />
            <div className={`flex flex-col ${embed?.compact ? "gap-5 p-4" : "gap-6 p-5 sm:p-8"}`}>
              {/* The form's default button, disabled: Enter in a field (the unit, the subject)
                  never sends the letter, with or without JavaScript. Only the Send button does. */}
              <button type="submit" disabled hidden aria-hidden="true" tabIndex={-1} />
              {/* Inside the card, so it stays readable on any host page. */}
              {embed && !embed.compact && (
                <div className="-mt-2 -mb-3 flex justify-center">
                  <Steps current={2} />
                </div>
              )}
              <input type="hidden" name="a" value={d.token} />
              {d.campaign && !closed && <input type="hidden" name="c" value={d.campaign.slug} />}
              {d.campaign && !closed && <input type="hidden" name="mode" value={mode} />}
              {d.campaign && !closed && <input type="hidden" name="templateHash" value={d.campaign.templateHash} />}
              {d.campaign && !closed && <input type="hidden" name="v" value={d.campaign.versionId} />}

              <div className="border-b border-line pb-5">
                {d.campaign && (
                  <p className="mb-2 text-[12.5px] font-semibold tracking-[0.07em] text-link uppercase">
                    Campaign:{" "}
                    <Link to={`/c/${d.campaign.slug}`} {...(embed ? outside : {})} className="normal-case tracking-normal underline">
                      {d.campaign.title}
                      {embed && <NewTab />}
                    </Link>
                    {d.campaign.closes && !closed && <span className="normal-case tracking-normal text-muted"> · closes {d.campaign.closes}</span>}
                  </p>
                )}
                <h1
                  id="write-h"
                  className={`font-display leading-[1.12] font-semibold tracking-[-0.015em] text-ink ${embed?.compact ? "text-[22px]" : "text-[clamp(1.85rem,4.5vw,2.45rem)]"}`}
                >
                  {d.campaign ? "Review and send" : "Write your message"}
                </h1>
                <div className="mt-3 flex items-start justify-between gap-4 text-[15px] leading-snug">
                  <p className="text-body">
                    <span className="mb-0.5 block text-[12px] font-semibold tracking-[0.1em] text-muted uppercase">From</span>
                    {/* In its own element, so a browser that links part of it (root.tsx, format-detection) leaves
                        its text the same and React keeps the page. */}
                    <span>{d.address.label}</span>
                  </p>
                  <Link to={startHref} className="shrink-0 font-medium underline">
                    Change address
                  </Link>
                </div>
                {d.address.unit !== "none" &&
                  // Not on the address form (every unit is in the same district), but
                  // offices use the full address to write back by post.
                  (d.address.unit === "offer" ? (
                    <details className="mt-3" open={Boolean(typedUnit)}>
                      <summary className="w-fit cursor-pointer list-none text-[15px] font-medium underline [&::-webkit-details-marker]:hidden">Add an apartment or unit</summary>
                      <UnitField typedUnit={typedUnit} hint="If you have one, add it so replies by mail reach you." />
                    </details>
                  ) : (
                    <UnitField
                      typedUnit={typedUnit}
                      hint={
                        d.address.units
                          ? "This address has more than one unit. Add yours so replies by mail reach you."
                          : "Leave it blank for a house. If you have one, add it so replies by mail reach you."
                      }
                    />
                  ))}
              </div>

              <div ref={errorsRef} className="empty:hidden focus:outline-none">
                <ErrorList errors={actionData?.errors} />
              </div>
              {d.toMissing && (
                <p role="status" className="rounded-[6px] border border-line bg-sand p-3.5 text-[15px] text-body">
                  {d.toMissing} doesn't represent this address. Offices answer mail from their own constituents, so we've picked the legislators who do.
                </p>
              )}
              {d.offices.length === 0 && !(d.houseUnknown && d.restrictedTo !== "senate") && (
                <p role="alert" className="rounded-[6px] border border-line bg-sand p-3.5 text-[15px] text-body">
                  {d.restrictedTo === "senate"
                    ? "This campaign only goes to senators, and this address has no senators in Congress."
                    : "We couldn't find anyone in Congress for this address."}{" "}
                  <Link to={startHref}>Try another address</Link>.
                </p>
              )}
              {d.toBlocked && (
                <p role="status" className="rounded-[6px] border border-line bg-sand p-3.5 text-[15px] text-body">
                  {d.toBlocked.why} Democracy.io can't deliver there
                  {d.toBlocked.formUrl ? (
                    <>
                      , but you can use the office's{" "}
                      <a href={d.toBlocked.formUrl} {...(embed ? outside : { rel: "noopener" })} className="underline">
                        own form{embed && <NewTab />}
                      </a>
                      {d.toBlocked.phone ? " or call it" : ""}
                    </>
                  ) : d.toBlocked.phone ? (
                    ", but you can call the office"
                  ) : null}
                  {d.toBlocked.phone && (
                    <>
                      {" "}at{" "}
                      <a href={`tel:${d.toBlocked.phone.replace(/[^0-9+]/g, "")}`} className="whitespace-nowrap underline tabular-nums">
                        {d.toBlocked.phone}
                      </a>
                    </>
                  )}
                  .{" "}
                  {d.offices.some((o) => o.supported) &&
                    (d.toBlocked.represents ? "Tick your other legislators below to write to them instead." : `${d.toBlocked.name} doesn't represent this address anyway; tick your own legislators below to write to them.`)}
                </p>
              )}
              {d.offices.length > 0 && !d.offices.some((o) => o.supported) && !d.toBlocked && (
                <p role="alert" className="rounded-[6px] border border-line bg-sand p-3.5 text-[15px] text-body">
                  {d.offices.length === 1
                    ? "This office can't take messages through Democracy.io right now. You can still reach it using the links below."
                    : `None of these ${d.offices.length} offices can take messages through Democracy.io right now. You can still reach them using the links below.`}
                </p>
              )}
              {d.houseUnknown && d.restrictedTo !== "senate" && (
                <p role="status" className="rounded-[6px] border border-line bg-sand p-3.5 text-[15px] text-body">
                  We couldn't check which House district this address is in, so your representative isn't listed.{" "}
                  {/* Not a page reload: that would lose what they've written. */}
                  <button type="button" onClick={() => void recheck.revalidate()} disabled={recheck.state !== "idle"} className="cursor-pointer underline">
                    {recheck.state === "idle" ? "Check again" : "Checking…"}
                  </button>
                  , or{" "}
                  <a href="https://www.house.gov/representatives/find-your-representative" target="_blank" rel="noreferrer" className="underline">
                    find your representative on house.gov
                  </a>
                  .
                </p>
              )}
              {d.membersChanging && d.offices.length > 0 && (
                <p role="note" className="rounded-[6px] border border-line bg-sand p-3.5 text-[15px] text-body">
                  A new Congress starts on January 3. We're still listing the last one's members, and we'll switch as soon as the new list is
                  published, usually within a day or two. If one of yours is leaving office, you may want to wait until then.
                </p>
              )}
              {d.relayDown && d.offices.some((o) => o.supported) && (
                <p role="status" className="rounded-[6px] border border-line bg-sand p-3.5 text-[15px] text-body">
                  The delivery service is slow right now. You can still send: we'll keep trying in the background for a few hours.
                </p>
              )}

              <fieldset ref={recipientsRef} className="flex flex-col gap-2.5">
                <legend className="mb-2 text-[15px] font-semibold text-ink">Recipients</legend>
                <div className="flex flex-col divide-y divide-line overflow-hidden rounded-[6px] border border-line">
                  {d.offices.map((o) =>
                    o.supported ? (
                      <label
                        key={o.bioguideId}
                        className="flex min-h-[46px] cursor-pointer items-center gap-3 bg-paper px-3.5 py-2 text-[15.5px] font-medium text-ink transition-colors hover:bg-sand has-[:checked]:bg-tint/60"
                      >
                        <input
                          type="checkbox"
                          name="to"
                          value={o.bioguideId}
                          defaultChecked={o.checked}
                          onChange={(e) => setChecked((c) => ({ ...c, [o.bioguideId]: e.target.checked }))}
                          className="size-4 accent-link"
                        />
                        {o.label}
                      </label>
                    ) : (
                      <div key={o.bioguideId} className="flex min-h-[46px] items-start gap-3 bg-sand/60 px-3.5 py-2.5 text-[15px] text-muted">
                        <input
                          type="checkbox"
                          id={`off-${o.bioguideId}`}
                          disabled
                          checked={false}
                          readOnly
                          className="mt-[3px] size-4 shrink-0 cursor-not-allowed"
                        />
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <label htmlFor={`off-${o.bioguideId}`} className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-body">
                            <span>{o.label}</span>
                            <span className="rounded-full border border-line bg-paper px-2 py-px text-[12.5px] font-semibold whitespace-nowrap text-muted">
                              {o.noForm ?? "Not available yet"}
                            </span>
                          </label>
                          {(o.phone || o.website || o.contactUrl) && (
                            <span className="flex flex-wrap gap-x-4 text-[14px]">
                              {o.phone && (
                                <a href={`tel:${o.phone.replace(/[^0-9+]/g, "")}`} className="inline-flex min-h-[36px] items-center underline tabular-nums">
                                  Call {o.phone}
                                  <span className="sr-only"> ({o.name}'s office)</span>
                                </a>
                              )}
                              {o.contactUrl ? (
                                <a href={o.contactUrl} {...(embed ? outside : { rel: "noopener" })} className="inline-flex min-h-[36px] items-center underline">
                                  Use their own form
                                  <span className="sr-only"> ({o.name})</span>
                                  {embed && <NewTab />}
                                </a>
                              ) : (
                                o.website && (
                                  <a href={o.website} {...(embed ? outside : { rel: "noopener" })} className="inline-flex min-h-[36px] items-center underline">
                                    Website
                                    <span className="sr-only"> ({o.name})</span>
                                    {embed && <NewTab />}
                                  </a>
                                )
                              )}
                            </span>
                          )}
                        </div>
                      </div>
                    ),
                  )}
                </div>
              </fieldset>

              {d.campaign && !closed && (
                <div className="flex gap-1.5 rounded-[6px] border border-line bg-sand p-1" role="radiogroup" aria-label="How to send">
                  {(["as-written", "own"] as const).map((m) =>
                    m === "own" && !d.campaign!.allowStories ? null : (
                      <button
                        key={m}
                        type="button"
                        role="radio"
                        aria-checked={mode === m}
                        onClick={() => setMode(m)}
                        className={`min-h-[44px] flex-1 cursor-pointer rounded-[4px] border-0 px-3 py-2 text-[15px] transition-colors ${
                          mode === m ? "bg-raised font-semibold text-ink shadow-xs ring-1 ring-inset ring-raised-line" : "bg-transparent font-medium text-muted hover:text-ink"
                        }`}
                      >
                        {m === "as-written" ? "Send as written" : "Make it my own"}
                      </button>
                    ),
                  )}
                </div>
              )}

              <label className={labelClass}>
                Subject
                <input
                  name="subject"
                  required
                  maxLength={MAX_SUBJECT}
                  aria-invalid={Boolean(longSubject) || undefined}
                  value={editable ? subject : filledSubject}
                  readOnly={!editable}
                  onChange={(e) => setSubject(e.target.value)}
                  className={`${inputClass} ${editable ? "" : "bg-sand"}`}
                />
                {longSubject && (
                  <span className="text-sm text-danger">
                    {longSubject.name}'s office accepts subjects up to {longSubject.subjectLimit} characters.
                    {!editable && d.campaign?.allowStories && ' Switch to "Make it my own" to shorten it.'}
                  </span>
                )}
              </label>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="message" className="text-[15px] font-semibold text-ink">
                  Message
                </label>
                <span id="msg-help" className="text-[14px] leading-snug font-normal text-muted">
                  {greetingHelp(d.offices.filter(isOn), d.place, editable)}
                  {preview && ` We fill in each office's name and details separately. ${editable ? "Keep the bracketed fields to use them." : `Showing the letter for ${preview.MEMBER}.`}`}
                  {editable && (
                    <>
                      {" "}
                      <a href="#writing-help" onClick={toHelp} className="font-medium underline lg:hidden">
                        Need help finding your words?
                      </a>
                    </>
                  )}
                </span>
                <div className="relative mt-1">
                <textarea
                  ref={messageRef}
                  id="message"
                  name="message"
                  required
                  rows={embed?.compact ? 7 : 11}
                  value={editable ? (typing ?? message) : filledMessage}
                  readOnly={!editable || typing !== null}
                  // Clicking in while it types in shows the whole text at once, ready to edit.
                  onFocus={() => typing !== null && finishTyping()}
                  aria-busy={writing || typing !== null || undefined}
                  placeholder={writing ? "Writing your message…" : undefined}
                  onChange={(e) => {
                    setMessage(e.target.value);
                    setNote(null);
                  }}
                  aria-describedby={editable && note && !writing && typing === null ? "msg-help msg-note msg-count" : "msg-help msg-count"}
                  aria-invalid={over || undefined}
                  className={`${inputClass} w-full leading-relaxed ${editable ? "" : "bg-sand"} ${editable && (writing || typing !== null) ? "msg-writing" : ""} ${editable && flash ? "msg-done" : ""}`}
                />
                {editable && (writing || typing !== null) && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -top-3 right-3 flex items-center gap-1.5 rounded-full bg-[#C2340F] px-2.5 py-1 text-[12.5px] font-semibold text-white shadow-sm"
                  >
                    <span className="msg-dot inline-block h-1.5 w-1.5 rounded-full bg-white" />
                    {writing ? "Writing your message" : "Adding it here"}
                  </span>
                )}
                </div>
                <span role="status" className="sr-only">
                  {editable && writing && "Writing help is writing your message."}
                </span>
                {editable && !writing && typing === null && note && (
                <span id="msg-note" className="text-[14px] font-medium text-success">
                  {note === "placed" && <>Writing help put this in your message. Read it through and change anything.</>}
                  {note === "written" && (
                    <>
                      Writing help put this in your message. Read it through and change anything.{" "}
                      <a href="#writing-help" onClick={toHelp} className="underline">Writing help</a> can switch back to your own words.
                    </>
                  )}
                  {note === "fuller" && (
                    <>
                      AI wrote this from your words. Check every fact, and that it says what you mean.{" "}
                      <a href="#writing-help" onClick={toHelp} className="underline">Writing help</a> can switch back to your own words.
                    </>
                  )}
                </span>
                )}
                <span id="msg-count" className={`text-[13.5px] font-normal tabular-nums ${over ? "font-medium text-danger" : "text-muted"}`}>
                  {editable ? "" : d.campaign?.allowStories ? "The campaign letter. Switch to \"Make it my own\" to add your story. " : "The campaign letter. "}
                  {displayLength.toLocaleString("en-US")} of {Math.max(0, displayLength + remaining).toLocaleString("en-US")} characters.
                  {over &&
                    !editable &&
                    (d.campaign?.allowStories
                      ? " This letter is longer than one of your offices accepts. Switch to \"Make it my own\" to shorten it."
                      : d.offices.filter(isOn).length > 1 && tightest
                        ? ` This letter is longer than ${tightest}'s office accepts. Untick that office to send to the others.`
                        : ` This letter is longer than ${tightest ? `${tightest}'s office` : "this office"} accepts, so it can't go through Democracy.io. You could send it through the office's own website.`)}
                </span>
              </div>

              {editable && preview && (
                <section className="rounded-lg border border-line bg-sand p-4 text-[15px] leading-relaxed wrap-anywhere">
                  <h3 className="font-semibold">Preview for {preview.MEMBER}</h3>
                  <p className="mt-2 font-medium">{filledSubject}</p>
                  <p className="mt-2 whitespace-pre-wrap">{filledMessage}</p>
                </section>
              )}

              {d.offices.some((o) => o.topics.length && isOn(o)) && (
                <details className="capitol-faq group rounded-[6px] border border-line bg-paper-2 px-4 py-2.5">
                  <summary className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 text-[15px] font-semibold text-ink">
                    <span>
                      Topic for each office <span className="font-normal text-muted">(filled in for you)</span>
                    </span>
                    <span
                      aria-hidden="true"
                      className="flex size-6 shrink-0 items-center justify-center rounded-full border border-line bg-paper text-ink transition-transform group-open:rotate-180"
                    >
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M2.5 4.5 6 8l3.5-3.5" />
                      </svg>
                    </span>
                  </summary>
                  <p className="mt-2 text-[14px] leading-relaxed text-muted">
                    Each office asks which topic your message is about. As you write, an AI model reads your message to suggest one; you can change it.
                    Your name and street address aren't sent to it.
                  </p>
                  <div className="mt-3 flex flex-col gap-3">
                    {d.offices
                      .filter(isOn)
                      .map((o) => (
                        <TopicPicker
                          key={o.bioguideId}
                          office={o}
                          value={topics[o.bioguideId]?.value ?? ""}
                          suggested={Boolean(topics[o.bioguideId]?.suggested)}
                          onChange={(value) => setTopics((t) => ({ ...t, [o.bioguideId]: { value, suggested: false } }))}
                        />
                      ))}
                  </div>
                </details>
              )}

              <section className="flex flex-col gap-4 rounded-[6px] border border-line bg-sand/70 p-5 sm:p-6" aria-labelledby="details-h">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 id="details-h" className="font-display text-[22px] font-semibold text-ink">
                    Your details
                  </h2>
                  <span className="rounded-full border border-line bg-paper px-2.5 py-1 text-[13px] font-medium text-body">
                    {d.signedIn ? "Signed in" : "Sending as a guest · no account needed"}
                  </span>
                </div>
                <p className="text-[15px] leading-snug text-muted">
                  Congressional offices require these to accept a message. We never make them public.
                </p>
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 md:grid-cols-3">
                  <label className={labelClass}>
                    Prefix
                    <select name="prefix" defaultValue={d.saved?.name_prefix ?? ""} required className={inputClass}>
                      <option value="" disabled>Choose…</option>
                      {d.prefixes.map((p) => (
                        <option key={p}>{p}</option>
                      ))}
                    </select>
                  </label>
                  <label className={labelClass}>
                    First name
                    <input name="firstName" required maxLength={MAX_NAME} autoComplete="given-name" defaultValue={d.saved?.first_name ?? ""} onChange={(e) => setNames((n) => ({ ...n, first: e.target.value }))} className={inputClass} />
                  </label>
                  <label className={labelClass}>
                    Last name
                    <input name="lastName" required maxLength={MAX_NAME} autoComplete="family-name" defaultValue={d.saved?.last_name ?? ""} onChange={(e) => setNames((n) => ({ ...n, last: e.target.value }))} className={inputClass} />
                  </label>
                  <label className={`${labelClass} sm:col-span-2 md:col-span-2`}>
                    Email
                    <input name="email" type="email" required autoComplete="email" defaultValue={d.userEmail ?? ""} className={inputClass} />
                  </label>
                  <label className={labelClass}>
                    Phone
                    <input
                      name="phone"
                      type="tel"
                      autoComplete="tel"
                      placeholder={d.phoneRequired ? "Required by one of your offices" : "Optional"}
                      required={d.phoneRequired}
                      defaultValue={d.saved?.phone ?? ""}
                      className={inputClass}
                    />
                  </label>
                </div>
                <div className="flex flex-col gap-2.5 pt-1">
                  {d.signedIn ? (
                    <Check name="saveDetails" defaultChecked>Save these details to my account for next time</Check>
                  ) : embed ? null : (
                    <p className="text-[14px] text-muted">
                      Want us to remember these next time? You can create a free account after sending.
                    </p>
                  )}
                  <Check name="copy">{d.userEmail ? `Email a copy of my message to ${d.userEmail}` : "Email me a copy of my message"}</Check>
                  {d.campaign?.showPublicLetters && !closed && <Check name="public">Show my letter on the campaign page (first name and state only)</Check>}
                  {ORGANIZER_UPDATES && d.campaign?.askForUpdates && <Check name="followUpdates">The organizer may email me updates about this campaign</Check>}
                </div>
              </section>

              <div className="flex flex-row items-center gap-4 border-t border-line pt-6 sm:gap-5">
                <button type="submit" className={buttonPrimary + " flex-1 sm:flex-none sm:min-w-[200px]"} disabled={sending || noneTicked || over || Boolean(longSubject) || (editable && (writing || typing !== null))}>
                  {sending ? "Sending…" : editable && (writing || typing !== null) ? "Writing your message…" : count === 1 ? "Send to 1 office" : `Send to ${count} offices`}
                </button>
                <Link
                  to={startHref}
                  className="inline-flex min-h-[44px] items-center justify-center px-2 text-[15px] font-medium underline"
                >
                  Back
                </Link>
              </div>
              <p className="text-[13.5px] leading-relaxed text-muted">
                By sending you agree to our{" "}
                <Link to="/terms" {...(embed ? outside : {})}>
                  terms
                  {embed && <NewTab />}
                </Link>
                . Your message goes to each office's official contact form. See our{" "}
                <Link to="/privacy" {...(embed ? outside : {})}>
                  privacy policy
                  {embed && <NewTab />}
                </Link>
                .
              </p>
            </div>
          </Form>
          </main>

          {/* Stays mounted while a campaign letter is shown as written, so the way back to their own words survives. */}
          {(!d.campaign || d.campaign.allowStories) && (
            <WritingHelp
              hidden={!editable}
              recipients={recipientsForHelp}
              maxLength={maxLength}
              draft={message}
              subject={subject}
              facts={d.facts}
              campaignLetter={d.campaign?.letter ?? null}
              topicSlug={d.topicSlug}
              addressToken={d.token}
              onApply={(text, next, opts) => {
                // Focus stays in Writing help; the Message box shows the change, and its note links back.
                setMessage(text);
                if (next !== undefined) setNote(next);
                if (opts?.animate) typeIn(text);
                else {
                  clearInterval(typingTimer.current);
                  setTyping(null);
                }
              }}
              onWriting={writingChanged}
            />
          )}
        </div>
      </div>
  );
  return embed ? (
    <EmbedFrame options={embed}>{content}</EmbedFrame>
  ) : (
    <Page header={<SiteHeader minimal><Steps current={2} /></SiteHeader>}>{content}</Page>
  );
}

function Check({ name, children, defaultChecked }: { name: string; children: React.ReactNode; defaultChecked?: boolean }) {
  return (
    <label className="flex min-h-[36px] cursor-pointer items-start gap-2.5 py-1 text-[15px] leading-snug text-body">
      <input type="checkbox" name={name} defaultChecked={defaultChecked} className="mt-0.5 size-4 shrink-0 accent-link" />
      <span>{children}</span>
    </label>
  );
}

const START_SLUG = /^[\w-]{1,80}$/;
/**
 * Where "Change address" and "Back" go outside an embed: the address form the person filled in.
 * Links straight to the legislator's page (not /l/:id, whose redirect would drop the #write-h anchor).
 */
async function siteStartHref(start: { c: string | null; to: string | null; topic: string | null }): Promise<string> {
  if (start.c && START_SLUG.test(start.c)) return `/c/${start.c}#join`;
  if (start.to && START_SLUG.test(start.to)) {
    const l = (await getLegislatorData()).index.byBioguideId(start.to.toUpperCase());
    if (l) return `${legislatorPath(l)}#write-h`;
  }
  if (start.topic && START_SLUG.test(start.topic)) return `/?topic=${start.topic}#start`;
  return "/#start";
}

/** The greeting and signature we add, named for the offices actually ticked, so the person doesn't write their own. */
function greetingHelp(offices: { greeting: string }[], place: string, editable: boolean): string {
  const start = editable ? "Start with your message. " : "";
  const sign = `sign it with your name${place ? ` and ${place}` : ""}`;
  if (offices.length === 1) return `${start}We'll add "${offices[0].greeting}" at the top and ${sign}.`;
  return `${start}We'll add each office's greeting ("Dear Senator …,") and ${sign}.`;
}

/** The optional apartment or unit, added to the verified address on send (withUnit). */
function UnitField({ typedUnit, hint }: { typedUnit?: string; hint: string }) {
  return (
    <div className="mt-3 flex flex-col gap-1">
      <label htmlFor="unit" className="text-[14.5px] font-semibold text-ink">
        Apartment or unit <span className="font-normal text-muted">(optional)</span>
      </label>
      <p id="unit-hint" className="text-[14px] text-muted">
        {hint}
      </p>
      <input
        id="unit"
        name="unit"
        // Its own autofill section, so filling in "Your details" below can't drop an old address line in here.
        autoComplete="section-unit address-line2"
        enterKeyHint="done"
        maxLength={40}
        // No placeholder: on a phone a grey "Apt 4B" reads as a unit we added.
        defaultValue={typedUnit}
        aria-describedby="unit-hint"
        className={`${inputClass} max-w-[14rem]`}
      />
    </div>
  );
}
