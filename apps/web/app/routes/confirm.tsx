import { data, Form, Link, redirect, useNavigation, type ShouldRevalidateFunctionArgs } from "react-router";
import type { Route } from "./+types/confirm";
import { ErrorList, Page, buttonOutline, buttonPrimary, inputClass, labelClass } from "~/components/site";
import { env } from "~/lib/config.server";
import { getUser, normalizeEmail } from "~/lib/auth.server";
import { hashIp, sha256Hex } from "~/lib/crypto.server";
import { guestSendHeaders, newReceipt, startedAsGuest } from "~/lib/receipts.server";
import { fillFields, officeFields } from "~/lib/office-fields";
import { officeFor, templateHash, campaignAllows, deliver, loadCampaign } from "~/lib/deliver.server";
import { readEmbed } from "~/lib/embed";
import { getLegislatorData } from "~/lib/legislators.server";
import { noFormLabel, noFormOffice } from "@dio/core";
import { letterBody, placeLine } from "~/lib/letter";
import { clientIp, currentAddress, formsFor, greetingFor, legislatorsFor, recipientName, sessionSecret } from "~/lib/flow.server";
import { cancelPendingSend, claimPendingSend, finishPendingSend, readPendingSend, releasePendingSend } from "~/lib/pending-sends.server";
import { officeErrors, prefixOptions } from "~/lib/potc.server";
import { saveWithRetry } from "~/lib/send.server";
import { hit } from "~/lib/rate-limit.server";

export function meta() {
  return [{ title: "Review and send your message · Democracy.io" }, { name: "robots", content: "noindex" }];
}

export function headers() {
  return { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
}

/**
 * Who a prepared message can go to now, the same way for the review page and for Send: this
 * address's legislators it was prepared for, allowed by the campaign, whose offices take messages.
 * Everyone else it was prepared for is listed, with why, so the page can show them.
 */
async function reviewedRecipients(p: { address: Parameters<typeof legislatorsFor>[0]; bioguideIds: string[] }, joined: Awaited<ReturnType<typeof loadCampaign>>) {
  const mine = await legislatorsFor(p.address);
  const listed = mine.filter((l) => p.bioguideIds.includes(l.bioguideId) && campaignAllows(joined, l));
  const lookup = await formsFor(listed.map((l) => l.bioguideId));
  const { forms } = lookup;
  const recipients = listed.filter((l) => forms.find((f) => f.bioguideId === l.bioguideId)?.supported !== false);
  const { index } = await getLegislatorData();
  const dropped = p.bioguideIds
    .filter((id) => !recipients.some((l) => l.bioguideId === id))
    .map((id) => {
      const l = index.byBioguideId(id);
      const reason = noFormOffice(id);
      const name = l ? recipientName(l) : "A member we no longer list";
      const call = l?.phone ? `call ${l.phone}` : "call the office";
      if (reason) return reason.reason === "unavailable" && reason.form_url ? `${name}: ${noFormLabel(reason.reason).toLowerCase()}. Use ${reason.form_url} or ${call}` : `${name}: ${noFormLabel(reason.reason).toLowerCase()}. You can ${call} instead`;
      if (listed.some((x) => x.bioguideId === id)) return `${name}: can't take messages through Democracy.io right now. You can ${call} instead`;
      if (!l) return `${name}: they may have left Congress`;
      if (p.address.houseUnknown && l.chamber === "house") return `${name}: we couldn't check which House district this address is in. You can reload this page to check again`;
      return `${name}: no longer one of this address's legislators${joined ? " for this campaign" : ""}`;
    });
  const kept = (id: string) => recipients.some((l) => l.bioguideId === id);
  return {
    recipients,
    forms: forms.filter((f) => kept(f.bioguideId)),
    dropped: [...new Set(dropped)],
    // Only the offices it goes to, so a dropped office's form (county options) can't shape the send.
    lookup: { ...lookup, forms: forms.filter((f) => kept(f.bioguideId)), failed: lookup.failed.filter(kept), cached: lookup.cached.filter(kept) },
  };
}

/** After a 409 (who can receive it changed) or 410 (closed or used), reload so the page shows where things stand. */
export function shouldRevalidate({ actionStatus, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  return actionStatus === 409 || actionStatus === 410 ? true : defaultShouldRevalidate;
}

export async function loader({ request }: Route.LoaderArgs) {
  const token = new URL(request.url).searchParams.get("t");
  const state = await readPendingSend(env.DB, token);
  if (state.status !== "ready") return { state: state.status, token: null, review: null };
  const p = { ...state.payload, address: await currentAddress(state.payload.address) };
  const campaign = p.campaignSlug ? await loadCampaign(p.campaignSlug) : null;
  // The campaign closed (or was taken down) since the assistant prepared it: say so before they press Send.
  // The token stays so they can delete the prepared message (and their details) at once.
  if (p.campaignSlug && !campaign) return { state: "closed" as const, token, review: null };
  const { recipients, forms, dropped } = await reviewedRecipients(p, campaign);
  const fields = campaign && recipients.length ? officeFields(recipients[0]) : undefined;
  const place = placeLine(p.address.components, p.address.state);
  return {
    state: "ready" as const,
    token,
    review: {
      to: recipients.map(recipientName),
      toIds: recipients.map((l) => l.bioguideId),
      dropped,
      from: `${p.sender.firstName} ${p.sender.lastName}`,
      address: p.address.address,
      subject: fillFields(p.subject, fields),
      // As the first office will get it: its greeting, their text, and the signature with their name and city.
      message: recipients.length ? letterBody(greetingFor(recipients[0]), fillFields(p.message, fields), p.sender, place) : p.message,
      eachGreeting: recipients.length > 1,
      campaign: campaign ? { slug: campaign.campaign.slug, title: campaign.campaign.title } : null,
      prefix: p.sender.namePrefix ?? "",
      prefixes: prefixOptions(forms.filter((f) => recipients.some((l) => l.bioguideId === f.bioguideId))),
      expiresAt: state.expiresAt,
    },
  };
}

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const token = String(form.get("t") ?? "");
  if (form.get("intent") === "cancel") {
    if (!(await cancelPendingSend(env.DB, token))) {
      return data({ errors: ["This link was already used, maybe in another tab, so there was nothing left to cancel. Your message may have been sent."] }, { status: 409 });
    }
    return { cancelled: true as const };
  }
  if (form.get("intent") !== "send") return data({ errors: ["Press Send to send your message."] }, { status: 400 });
  const prefix = String(form.get("prefix") ?? "").trim();
  const peek = await readPendingSend(env.DB, token);
  if (peek.status !== "ready") return data({ errors: ["This link was already used or has expired."] }, { status: 410 });
  const pending = { ...peek.payload, address: await currentAddress(peek.payload.address) };
  const joined = pending.campaignSlug ? await loadCampaign(pending.campaignSlug) : null;
  if (pending.campaignSlug && !joined) {
    return data({ errors: ["This campaign closed or was taken down after your assistant prepared the message, so it can't be sent."] }, { status: 410 });
  }
  if (joined && pending.campaignVersionId && (joined.version.id !== pending.campaignVersionId || (pending.templateHash && pending.templateHash !== await templateHash(joined)))) {
    return data({ errors: ["The organizer changed this campaign's letter after your assistant prepared it. Ask your assistant to prepare it again so you can review the new version."] }, { status: 409 });
  }
  const { recipients: picked, forms, lookup } = await reviewedRecipients(pending, joined);
  if (!picked.length) return data({ errors: ["None of the offices this was prepared for can receive it now."] }, { status: 409 });
  // Send only to the offices the person saw under "To"; if that changed, show them the new list first.
  const reviewed = new Set(form.getAll("to").map(String));
  if (reviewed.size !== picked.length || picked.some((l) => !reviewed.has(l.bioguideId))) {
    return data({ errors: ["Who can receive this message changed since you opened this page. Check the list below and press Send again."] }, { status: 409 });
  }
  const sender = { ...pending.sender, namePrefix: prefix || pending.sender.namePrefix };
  const errors = officeErrors(forms, picked.map((l) => officeFor(l, joined)), pending.message, sender, { subject: pending.subject, place: placeLine(pending.address.components, pending.address.state) });
  if (errors.length) return data({ errors }, { status: 400 });

  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  const ek = await sha256Hex(`email:${pending.sender.email.toLowerCase()}`);
  const limits = await Promise.all([
    ip ? hit(env.DB, `send:${ip}`, { limit: 20, windowSeconds: 3600 }) : { ok: true },
    hit(env.DB, `send:${ek}`, { limit: 10, windowSeconds: 3600 }),
  ]);
  if (limits.some((l) => !l.ok)) return data({ errors: ["You've sent a lot of messages in the last hour. Please try again later."] }, { status: 429 });

  const claimed = await claimPendingSend(env.DB, token);
  if (!claimed) return data({ errors: ["This message was already sent, or is being sent, from another tab."] }, { status: 409 });
  let user, owner, outcomes;
  try {
    // Make sure we can sign the receipt before contacting an office.
    sessionSecret();
    user = await getUser(env.DB, request);
    // Only add it to an account's history if it owns the email the link went to.
    owner = user && normalizeEmail(user.email) === normalizeEmail(pending.sender.email) ? user : null;
    outcomes = await deliver({
      address: pending.address,
      picked,
      sender,
      subject: pending.subject,
      message: pending.message,
      joined,
      lookup,
      userId: owner?.id ?? null,
      endpoint: "/mcp",
      ipHash: ip,
    });
  } catch {
    const released = await saveWithRetry("Could not reopen link", picked.map((l) => l.bioguideId).join(","), () => releasePendingSend(env.DB, claimed.id));
    return data({ errors: [released
      ? "Something went wrong before your message was sent. Nothing went out: please try again."
      : "Something went wrong before your message was sent. Nothing went out, but this link may not work again. If it doesn't, ask your assistant to prepare the message again."] }, { status: 500 });
  }
  await saveWithRetry("Could not clear pending message", picked.map((l) => l.bioguideId).join(","), () => finishPendingSend(env.DB, claimed.id));
  const addable = Boolean(owner) && startedAsGuest(outcomes);
  const result = await newReceipt(outcomes, joined?.campaign ?? null, Boolean(owner) && !addable);
  // A signed-in visitor with a different email is neither the owner nor a guest.
  const guest = (!user || addable) && !readEmbed(new URL(request.url).searchParams);
  const headers = guest ? await guestSendHeaders(request, outcomes, pending.sender.email) : undefined;
  throw redirect(`/sent?r=${encodeURIComponent(result)}`, { headers });
}

export default function Confirm({ loaderData, actionData }: Route.ComponentProps) {
  const nav = useNavigation();
  const busy = nav.state !== "idle";
  if (actionData && "cancelled" in actionData) {
    return (
      <Shell title="Not sent">
        <p className="text-lg text-body">We deleted the message. Nothing was sent, and the link no longer works.</p>
      </Shell>
    );
  }
  if (loaderData.state !== "ready" || !loaderData.review) {
    const text =
      loaderData.state === "closed"
        ? "This campaign closed or was taken down after your assistant prepared the message, so it can't be sent. You can still write to your legislators in your own words."
        : loaderData.state === "used"
        ? "This message was already sent or cancelled. Each link works once."
        : loaderData.state === "expired"
          ? "This link has expired. Ask your assistant to prepare the message again, or write it yourself."
          : "We couldn't find this message. The link may be incomplete: try copying the whole link from the email.";
    return (
      <Shell title={loaderData.state === "used" ? "Already used" : loaderData.state === "closed" ? "This campaign has closed" : "Link not valid"}>
        <p className="text-lg text-body">{text}</p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link to="/" className={buttonOutline}>Write a message yourself</Link>
          {loaderData.state === "closed" && loaderData.token && (
            <Form method="post">
              <input type="hidden" name="t" value={loaderData.token} />
              <button name="intent" value="cancel" className={buttonOutline}>Delete this message now</button>
            </Form>
          )}
        </div>
      </Shell>
    );
  }
  const r = loaderData.review;
  return (
    <Shell title="Review and send your message">
      <p className="text-[17px] text-body">
        An AI assistant prepared this message for you. <strong className="text-ink">Nothing has been sent yet.</strong> Read it
        through: it goes out under your name.
      </p>
      <ErrorList errors={actionData && "errors" in actionData ? actionData.errors : null} />
      <dl className="mt-6 grid grid-cols-[max-content_1fr] gap-x-5 gap-y-2 text-[15px]">
        <dt className="text-muted">To</dt>
        <dd>{r.to.join(", ") || "Nobody: none of these offices can take it now"}</dd>
        {r.dropped.length > 0 && (
          <>
            <dt className="text-muted">Not sent to</dt>
            <dd>
              <ul className="flex flex-col gap-1">
                {r.dropped.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            </dd>
          </>
        )}
        <dt className="text-muted">From</dt>
        <dd>{r.from}, {r.address}</dd>
        {r.campaign && (
          <>
            <dt className="text-muted">Campaign</dt>
            <dd><Link to={`/c/${r.campaign.slug}`}>{r.campaign.title}</Link></dd>
          </>
        )}
      </dl>
      <article className="mt-6 rounded-[14px] border border-line bg-sand p-5">
        <h2 className="font-semibold text-ink">{r.subject}</h2>
        <div className="mt-3 whitespace-pre-wrap text-[15px] leading-relaxed text-body">{r.message}</div>
        {r.eachGreeting && <p className="mt-3 text-sm text-muted">Each office gets its own greeting and name.</p>}
      </article>
      <Form method="post" className="mt-6 flex flex-col gap-4">
        <input type="hidden" name="t" value={loaderData.token ?? ""} />
        {r.toIds.map((id) => (
          <input key={id} type="hidden" name="to" value={id} />
        ))}
        {r.prefixes.length > 0 && (
          <label className={labelClass + " max-w-[220px]"}>
            Prefix (offices require one)
            <select name="prefix" defaultValue={r.prefixes.includes(r.prefix) ? r.prefix : ""} required className={inputClass}>
              <option value="" disabled>Choose…</option>
              {r.prefixes.map((p) => <option key={p}>{p}</option>)}
            </select>
          </label>
        )}
        <div className="flex flex-wrap gap-3">
          <button name="intent" value="send" className={buttonPrimary} disabled={busy || r.to.length === 0}>
            {busy && nav.formData?.get("intent") === "send" ? "Sending…" : `Send to ${r.to.length === 1 ? r.to[0] : `${r.to.length} offices`}`}
          </button>
          <button name="intent" value="cancel" formNoValidate className={buttonOutline} disabled={busy}>Don't send</button>
        </div>
        <p className="text-sm text-muted">
          Want to change something? Ask your assistant to prepare it again, or <Link to="/">write it here yourself</Link>.
        </p>
      </Form>
    </Shell>
  );
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Page>
      <main className="mx-auto max-w-[720px] px-6 pt-10 pb-20">
        <h1 className="mb-4 font-display text-[clamp(1.75rem,4vw,2.25rem)] leading-tight font-bold">{title}</h1>
        {children}
      </main>
    </Page>
  );
}
