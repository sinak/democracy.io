import { useEffect, useMemo, useRef, useState } from "react";
import { data, Form, Link, redirect, useFetcher, useNavigation } from "react-router";
import type { Route } from "./+types/write";
import { ErrorList, Page, SiteHeader, Steps, buttonPrimary, inputClass, labelClass } from "~/components/site";
import { WritingHelp } from "~/components/writing-help";
import { env } from "~/lib/config.server";
import { getUser } from "~/lib/auth.server";
import { hashIp, sha256Hex, signValue } from "~/lib/crypto.server";
import {
  clientIp,
  districtLabel,
  formsFor,
  greetingFor,
  legislatorsFor,
  lookupAddress,
  readAddress,
  recipientName,
  sessionSecret,
  signAddress,
} from "~/lib/flow.server";
import { countyChoice, messageMaxLength, prefixOptions, topicOptions } from "~/lib/potc.server";
import { formatPhone, MAX_MESSAGE, sendMessages, validateSend, type CampaignRef } from "~/lib/send.server";
import { suggestTopics } from "~/lib/topics.server";
import { hit } from "~/lib/rate-limit.server";
import { sendEmail, simpleHtml } from "~/lib/email.server";
import { currentVersion, followCampaign, getCampaignBySlug, isJoinable } from "~/lib/campaigns.server";
import { honorific } from "~/lib/legislator-page";

export function meta() {
  return [{ title: "Write your message · democracy.io" }, { name: "robots", content: "noindex" }];
}

async function loadCampaign(slug: string | null) {
  if (!slug) return null;
  const c = await getCampaignBySlug(env.DB, slug);
  if (!c || !isJoinable(c)) return null;
  const v = await currentVersion(env.DB, c);
  if (!v) return null;
  return { campaign: c, version: v };
}

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  let token = url.searchParams.get("a");

  // Arriving from a legislator page form: look the address up first.
  if (!token && url.searchParams.get("street")) {
    const found = await lookupAddress({
      street: url.searchParams.get("street") ?? "",
      city: url.searchParams.get("city") ?? undefined,
      zip: url.searchParams.get("zip") ?? "",
    }).catch(() => []);
    if (found.length === 0) throw redirect("/?notfound=1");
    const next = new URLSearchParams(url.searchParams);
    for (const k of ["street", "city", "zip"]) next.delete(k);
    next.set("a", await signAddress(found[0]));
    throw redirect(`/write?${next}`);
  }

  const address = await readAddress(token);
  if (!address) {
    const c = url.searchParams.get("c");
    throw redirect(c ? `/c/${encodeURIComponent(c)}#join` : "/");
  }

  const joined = await loadCampaign(url.searchParams.get("c"));
  let legislators = await legislatorsFor(address);
  if (joined?.campaign.recipients === "senate") legislators = legislators.filter((l) => l.chamber === "senate");
  if (joined?.campaign.recipients === "house") legislators = legislators.filter((l) => l.chamber === "house");

  const { forms, relayDown } = await formsFor(legislators.map((l) => l.bioguideId));
  const to = url.searchParams.get("to");
  const user = await getUser(env.DB, request);
  const saved = user
    ? await env.DB.prepare("SELECT name_prefix, first_name, last_name, phone FROM saved_details WHERE user_id = ?").bind(user.id).first<{
        name_prefix: string | null; first_name: string | null; last_name: string | null; phone: string | null;
      }>()
    : null;
  const facts = user
    ? (await env.DB.prepare("SELECT text FROM about_facts WHERE user_id = ? ORDER BY created_at").bind(user.id).all<{ text: string }>()).results.map((f) => f.text)
    : [];

  return {
    token: token!,
    address: { label: address.address, state: address.state },
    offices: legislators.map((l) => {
      const form = forms.find((f) => f.bioguideId === l.bioguideId)!;
      return {
        bioguideId: l.bioguideId,
        name: recipientName(l),
        label: `${recipientName(l)} (${districtLabel(l)})`,
        honorific: `${honorific(l)} ${l.lastName}`,
        supported: form.supported,
        contactUrl: form.contactUrl ?? l.contactUrl,
        checked: form.supported && (!to || to === l.bioguideId),
        topics: topicOptions(form),
      };
    }),
    relayDown,
    prefixes: prefixOptions(forms),
    maxLength: Math.min(messageMaxLength(forms) ?? MAX_MESSAGE, MAX_MESSAGE),
    signedIn: Boolean(user),
    userEmail: user?.email ?? null,
    saved,
    facts,
    campaign: joined
      ? {
          slug: joined.campaign.slug,
          title: joined.campaign.title,
          subject: joined.version.subject,
          letter: joined.version.letter_text,
          allowStories: Boolean(joined.campaign.allow_stories),
          showPublicLetters: Boolean(joined.campaign.show_public_letters),
          askForUpdates: Boolean(joined.campaign.ask_for_updates),
        }
      : null,
    mode: url.searchParams.get("mode") === "own" ? "own" : "as-written",
  };
}

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const s = (k: string) => String(form.get(k) ?? "");
  const address = await readAddress(s("a"));
  if (!address) return data({ errors: ["Your session expired. Please enter your address again."] }, { status: 400 });

  const joined = await loadCampaign(s("c") || null);
  const legislators = await legislatorsFor(address);
  const chosen = new Set(form.getAll("to").map(String));
  const picked = legislators.filter((l) => chosen.has(l.bioguideId));

  // A campaign letter is the campaign's text plus, optionally, the person's own story.
  let message = s("message").replace(/\r\n/g, "\n");
  let subject = s("subject").trim();
  if (joined && s("mode") !== "own") {
    message = joined.version.letter_text;
    subject = joined.version.subject;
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
  if (errors.length) return data({ errors }, { status: 400 });

  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  const emailKey = await sha256Hex(`email:${sender.email.toLowerCase()}`);
  const limits = await Promise.all([
    ip ? hit(env.DB, `send:${ip}`, { limit: 20, windowSeconds: 3600 }) : { ok: true },
    hit(env.DB, `send:${emailKey}`, { limit: 10, windowSeconds: 3600 }),
  ]);
  if (limits.some((l) => !l.ok)) return data({ errors: ["You've sent a lot of messages in the last hour. Please try again later."] }, { status: 429 });

  // Topics: use what the person picked, otherwise suggest one per office.
  const { forms } = await formsFor(picked.map((l) => l.bioguideId));
  const areas = (await env.DB.prepare("SELECT id, name FROM issues WHERE kind = 'policy_area'").all<{ id: string; name: string }>()).results;
  const campaignArea = joined?.campaign.issue_id ? areas.find((a) => a.id === joined.campaign.issue_id)?.name : undefined;
  const suggestion = await suggestTopics(
    { baseUrl: env.OPENROUTER_BASE_URL, apiKey: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL },
    `${campaignArea ? `${campaignArea}\n` : ""}${subject}\n\n${message}`,
    forms.map((f) => ({ bioguideId: f.bioguideId, options: topicOptions(f) })),
    areas.map((a) => a.name),
  );
  const issueId = joined?.campaign.issue_id ?? areas.find((a) => a.name === suggestion.policyArea)?.id ?? null;
  const user = await getUser(env.DB, request);

  const campaignRef: CampaignRef | null = joined
    ? {
        campaignId: joined.campaign.id,
        letterVersionId: joined.version.id,
        cwcCampaignUuid: joined.version.cwc_campaign_uuid,
        tag: `democracy.io-c-${joined.campaign.slug}`.slice(0, 64),
        orgName: joined.campaign.organization_name ?? undefined,
        orgUrl: joined.campaign.organization_url ?? undefined,
      }
    : null;

  const isPublic = Boolean(joined?.campaign.show_public_letters) && form.get("public") === "on";
  const outcomes = await sendMessages(
    {
      address,
      sender: { ...sender, county: countyChoice(forms, sender.county ?? address.county) },
      subject,
      message,
      recipients: picked.map((l) => {
        const chosenTopic = s(`topic_${l.bioguideId}`);
        const opts = topicOptions(forms.find((f) => f.bioguideId === l.bioguideId)!);
        const topic = opts.some((o) => o.value === chosenTopic) ? chosenTopic : suggestion.perOffice[l.bioguideId];
        return { bioguideId: l.bioguideId, recipientName: recipientName(l), greeting: greetingFor(l), topic };
      }),
      campaign: campaignRef,
      userId: user?.id ?? null,
      issueId,
      isPublic,
      publicSignature: isPublic ? `${sender.firstName}, ${address.components.stateName ?? address.state}` : null,
      endpoint: joined ? "/write?c" : "/write",
      requestIpHash: ip,
    },
    {
      db: env.DB,
      relay: { url: env.RELAY_URL, secret: env.RELAY_SECRET },
      queue: env.DELIVERY_QUEUE as never,
      defaultCampaignTag: env.CAMPAIGN_TAG ?? "democracy.io",
    },
  );

  if (joined && joined.campaign.ask_for_updates && form.get("followUpdates") === "on") {
    await followCampaign(env.DB, joined.campaign.id, sender.email);
  }

  if (user && form.get("saveDetails") === "on") {
    await env.DB.prepare(
      `INSERT INTO saved_details (user_id, name_prefix, first_name, last_name, phone, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET name_prefix = excluded.name_prefix, first_name = excluded.first_name,
         last_name = excluded.last_name, phone = excluded.phone, updated_at = excluded.updated_at`,
    )
      .bind(user.id, sender.namePrefix ?? null, sender.firstName, sender.lastName, sender.phone ?? null, new Date().toISOString())
      .run();
  }

  if (form.get("copy") === "on") {
    const delivered = outcomes.filter((o) => o.status !== "error").map((o) => o.recipientName);
    await sendEmail({
      to: sender.email,
      subject: `Your message to Congress: ${subject}`,
      text: `Here is a copy of the message you sent to ${delivered.join(", ")} through democracy.io.\n\nSubject: ${subject}\n\n${message}\n\n— democracy.io`,
      html: simpleHtml([`Here is a copy of the message you sent to ${delivered.join(", ")} through democracy.io.`, `Subject: ${subject}`, ...message.split(/\n{2,}/)]),
    }).catch(() => {});
  }

  const result = await signValue(
    sessionSecret(),
    {
      outcomes: outcomes.map((o) => ({ id: o.submissionId, name: o.recipientName, status: o.status, captchaUrl: o.captchaUrl, bioguideId: o.bioguideId })),
      campaign: joined ? { slug: joined.campaign.slug, title: joined.campaign.title } : null,
      subject,
      signedIn: Boolean(user),
      email: user ? null : sender.email,
    },
    6 * 3600,
  );
  throw redirect(`/sent?r=${encodeURIComponent(result)}`);
}

type Office = Route.ComponentProps["loaderData"]["offices"][number];

function TopicPicker({ office, value, suggested, onChange }: { office: Office; value: string; suggested: boolean; onChange: (v: string) => void }) {
  if (!office.topics.length) return null;
  const label = office.topics.find((t) => t.value === value)?.label;
  return (
    <label className="flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-[140px] font-medium">{office.name}</span>
      <select
        name={`topic_${office.bioguideId}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="max-w-full min-w-0 flex-1 rounded-lg border border-field bg-white px-2.5 py-2 text-[15px]"
      >
        <option value="">Pick for me when I send</option>
        {office.topics.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </select>
      {suggested && label && <span className="text-xs text-muted">suggested</span>}
    </label>
  );
}

export default function Write({ loaderData, actionData }: Route.ComponentProps) {
  const d = loaderData;
  const nav = useNavigation();
  const sending = nav.state === "submitting";
  const [mode, setMode] = useState<"as-written" | "own">(d.campaign ? (d.mode as "as-written" | "own") : "own");
  const [checked, setChecked] = useState<Record<string, boolean>>(() => Object.fromEntries(d.offices.map((o) => [o.bioguideId, o.checked])));
  const [subject, setSubject] = useState(d.campaign?.subject ?? "");
  const [message, setMessage] = useState(d.campaign?.letter ?? "");
  const [topics, setTopics] = useState<Record<string, string>>({});
  const [suggested, setSuggested] = useState<Record<string, boolean>>({});
  const topicFetcher = useFetcher<{ perOffice: Record<string, string> }>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const count = Object.values(checked).filter(Boolean).length;
  const editable = !d.campaign || mode === "own";
  const over = message.length > d.maxLength;

  // Suggest each office's topic as the person writes (debounced).
  useEffect(() => {
    clearTimeout(timer.current);
    const text = `${subject}\n\n${message}`;
    if (text.trim().split(/\s+/).length < 7) return;
    timer.current = setTimeout(() => {
      topicFetcher.submit(
        { message: text, offices: d.offices.filter((o) => o.topics.length).map((o) => ({ bioguideId: o.bioguideId, options: o.topics })) },
        { method: "post", action: "/api/topics", encType: "application/json" },
      );
    }, 1200);
    return () => clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject, message]);

  useEffect(() => {
    const per = topicFetcher.data?.perOffice;
    if (!per) return;
    setTopics((prev) => {
      const next = { ...prev };
      const marks: Record<string, boolean> = {};
      for (const [id, v] of Object.entries(per)) {
        if (!prev[id] || suggested[id]) {
          next[id] = v;
          marks[id] = true;
        }
      }
      setSuggested((s) => ({ ...s, ...marks }));
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicFetcher.data]);

  const recipientsForHelp = useMemo(() => d.offices.filter((o) => checked[o.bioguideId]).map((o) => o.honorific), [d.offices, checked]);

  return (
    <Page header={<SiteHeader minimal><Steps current={2} /></SiteHeader>}>
      <div className="mx-auto flex max-w-[1180px] flex-wrap items-start gap-8 px-6 pt-9 pb-18">
        <Form method="post" className="flex min-w-0 flex-[999_1_600px] flex-col gap-[22px]" aria-labelledby="write-h">
          <input type="hidden" name="a" value={d.token} />
          {d.campaign && <input type="hidden" name="c" value={d.campaign.slug} />}
          {d.campaign && <input type="hidden" name="mode" value={mode} />}
          <div>
            {d.campaign && (
              <p className="mb-2 text-sm font-semibold text-link">
                Campaign: <Link to={`/c/${d.campaign.slug}`}>{d.campaign.title}</Link>
              </p>
            )}
            <h1 id="write-h" className="font-display text-[clamp(2rem,4.5vw,2.5rem)] leading-tight font-bold">
              {d.campaign ? "Review and send" : "Write your message"}
            </h1>
            <p className="mt-2 text-[15px] text-muted">
              From {d.address.label} · <Link to="/">change address</Link>
            </p>
          </div>

          <ErrorList errors={actionData?.errors} />
          {d.relayDown && (
            <p role="status" className="rounded-lg border border-line bg-sand p-3 text-sm text-body">
              The delivery service is slow right now. You can still send: we'll keep trying in the background and email you if anything fails.
            </p>
          )}

          <fieldset className="flex flex-col gap-2.5">
            <legend className="mb-2.5 text-[15px] font-semibold">To</legend>
            <div className="flex flex-wrap gap-2.5">
              {d.offices.map((o) =>
                o.supported ? (
                  <label key={o.bioguideId} className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-field px-3.5 py-2 text-[15px] has-[:checked]:border-ink has-[:checked]:bg-sand">
                    <input
                      type="checkbox"
                      name="to"
                      value={o.bioguideId}
                      checked={checked[o.bioguideId]}
                      onChange={(e) => setChecked((c) => ({ ...c, [o.bioguideId]: e.target.checked }))}
                      className="size-4 accent-[#D23C17]"
                    />
                    {o.label}
                  </label>
                ) : (
                  <span key={o.bioguideId} className="inline-flex items-center gap-2 rounded-full border border-dashed border-field px-3.5 py-2 text-[15px] text-muted">
                    {o.label}: {o.contactUrl ? <a href={o.contactUrl} rel="noopener">use their own form</a> : "not available yet"}
                  </span>
                ),
              )}
            </div>
          </fieldset>

          {d.campaign && (
            <div className="flex gap-1.5 rounded-[10px] bg-[#F4F1EC] p-1" role="radiogroup" aria-label="How to send">
              {(["as-written", "own"] as const).map((m) =>
                m === "own" && !d.campaign!.allowStories ? null : (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={mode === m}
                    onClick={() => setMode(m)}
                    className={`flex-1 cursor-pointer rounded-lg border-0 px-3 py-2.5 text-sm ${mode === m ? "bg-white font-semibold text-ink shadow-sm" : "bg-transparent font-medium text-muted"}`}
                  >
                    {m === "as-written" ? "Send as written" : "Make it my own"}
                  </button>
                ),
              )}
            </div>
          )}

          <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
            Subject
            <input name="subject" required maxLength={200} value={subject} readOnly={!editable} onChange={(e) => setSubject(e.target.value)} className={`${inputClass} ${editable ? "" : "bg-sand"}`} />
          </label>

          <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
            Message
            <span className="text-[13px] font-normal text-muted">We add "Dear Senator …," for each office, so start with what you want to say.</span>
            <textarea
              name="message"
              required
              rows={12}
              value={message}
              readOnly={!editable}
              onChange={(e) => setMessage(e.target.value)}
              aria-describedby="msg-count"
              aria-invalid={over || undefined}
              className={`${inputClass} leading-relaxed ${editable ? "" : "bg-sand"}`}
            />
            <span id="msg-count" className={`text-[13px] font-normal ${over ? "text-[#A3201A]" : "text-muted"}`}>
              {editable ? "In your words. " : "The campaign letter. Switch to \"Make it my own\" to add your story. "}
              {message.length.toLocaleString()} of {d.maxLength.toLocaleString()} characters.
            </span>
          </label>

          {d.offices.some((o) => o.topics.length && checked[o.bioguideId]) && (
            <details className="rounded-xl border border-line p-4">
              <summary className="cursor-pointer text-[15px] font-semibold">
                Topic for each office <span className="font-normal text-muted">(filled in for you)</span>
              </summary>
              <div className="mt-3 flex flex-col gap-2.5">
                {d.offices
                  .filter((o) => checked[o.bioguideId])
                  .map((o) => (
                    <TopicPicker
                      key={o.bioguideId}
                      office={o}
                      value={topics[o.bioguideId] ?? ""}
                      suggested={Boolean(suggested[o.bioguideId])}
                      onChange={(v) => {
                        setTopics((t) => ({ ...t, [o.bioguideId]: v }));
                        setSuggested((s) => ({ ...s, [o.bioguideId]: false }));
                      }}
                    />
                  ))}
              </div>
            </details>
          )}

          <section className="flex flex-col gap-3.5 rounded-xl border border-line p-[22px]" aria-labelledby="details-h">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="details-h" className="font-display text-xl font-semibold">Your details</h2>
              <span className="rounded-full bg-[#F4F1EC] px-2.5 py-1 text-sm text-body">
                {d.signedIn ? "Signed in" : "Sending as a guest · no account needed"}
              </span>
            </div>
            <p className="text-sm text-muted">Congressional offices require these to accept a message. We never make them public.</p>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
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
                <input name="firstName" required autoComplete="given-name" defaultValue={d.saved?.first_name ?? ""} className={inputClass} />
              </label>
              <label className={labelClass}>
                Last name
                <input name="lastName" required autoComplete="family-name" defaultValue={d.saved?.last_name ?? ""} className={inputClass} />
              </label>
              <label className={labelClass}>
                Email
                <input name="email" type="email" required autoComplete="email" defaultValue={d.userEmail ?? ""} className={inputClass} />
              </label>
              <label className={labelClass}>
                Phone
                <input name="phone" type="tel" autoComplete="tel" placeholder="Some offices require it" defaultValue={d.saved?.phone ?? ""} className={inputClass} />
              </label>
            </div>
            {d.signedIn ? (
              <Check name="saveDetails" defaultChecked>Save these details to my account for next time</Check>
            ) : (
              <p className="text-sm text-muted">
                Want us to remember these? <Link to="/sign-in?next=/write">Create a free account</Link> (optional).
              </p>
            )}
            <Check name="copy">Email me a copy of my message</Check>
            {d.campaign?.showPublicLetters && <Check name="public">Show my letter on the campaign page (first name and state only)</Check>}
            {d.campaign?.askForUpdates && <Check name="followUpdates">The organizer may email me updates about this campaign</Check>}
          </section>

          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" className={buttonPrimary} disabled={sending || count === 0 || over}>
              {sending ? "Sending…" : count === 1 ? "Send to 1 office" : `Send to ${count} offices`}
            </button>
            <Link to={d.campaign ? `/c/${d.campaign.slug}` : "/"} className="text-[15px]">Back</Link>
          </div>
          <p className="text-[13px] text-muted">
            By sending you agree to our <Link to="/terms">terms</Link>. Your message goes to each office's official contact form. See our <Link to="/privacy">privacy policy</Link>.
          </p>
        </Form>

        {editable && (
          <WritingHelp
            recipients={recipientsForHelp}
            maxLength={d.maxLength}
            draft={message}
            subject={subject}
            facts={d.facts}
            campaignLetter={d.campaign?.letter ?? null}
            onApply={(text) => setMessage(text)}
          />
        )}
      </div>
    </Page>
  );
}

function Check({ name, children, defaultChecked }: { name: string; children: React.ReactNode; defaultChecked?: boolean }) {
  return (
    <label className="flex items-start gap-2.5 text-sm leading-snug">
      <input type="checkbox" name={name} defaultChecked={defaultChecked} className="mt-0.5 size-4 accent-[#D23C17]" />
      <span>{children}</span>
    </label>
  );
}
