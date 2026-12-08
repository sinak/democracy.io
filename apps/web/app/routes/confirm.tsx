import { data, Form, Link, redirect, useNavigation } from "react-router";
import type { Route } from "./+types/confirm";
import { ErrorList, Page, buttonOutline, buttonPrimary, inputClass, labelClass } from "~/components/site";
import { env } from "~/lib/config.server";
import { getUser } from "~/lib/auth.server";
import { hashIp, sha256Hex, signValue } from "~/lib/crypto.server";
import { deliver, loadCampaign } from "~/lib/deliver.server";
import { clientIp, formsFor, legislatorsFor, recipientName, sessionSecret } from "~/lib/flow.server";
import { cancelPendingSend, claimPendingSend, readPendingSend } from "~/lib/pending-sends.server";
import { prefixOptions } from "~/lib/potc.server";
import { hit } from "~/lib/rate-limit.server";

export function meta() {
  return [{ title: "Review and send your message · democracy.io" }, { name: "robots", content: "noindex" }];
}

export function headers() {
  return { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
}

export async function loader({ request }: Route.LoaderArgs) {
  const token = new URL(request.url).searchParams.get("t");
  const state = await readPendingSend(env.DB, token);
  if (state.status !== "ready") return { state: state.status, token: null, review: null };
  const p = state.payload;
  const mine = await legislatorsFor(p.address);
  const recipients = mine.filter((l) => p.bioguideIds.includes(l.bioguideId));
  const { forms } = await formsFor(recipients.map((l) => l.bioguideId));
  const campaign = p.campaignSlug ? await loadCampaign(p.campaignSlug) : null;
  return {
    state: "ready" as const,
    token,
    review: {
      to: recipients.map(recipientName),
      from: `${p.sender.firstName} ${p.sender.lastName}`,
      address: p.address.address,
      subject: p.subject,
      message: p.message,
      campaign: campaign ? { slug: campaign.campaign.slug, title: campaign.campaign.title } : null,
      prefix: p.sender.namePrefix ?? "",
      prefixes: prefixOptions(forms),
      expiresAt: state.expiresAt,
    },
  };
}

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const token = String(form.get("t") ?? "");
  if (form.get("intent") === "cancel") {
    await cancelPendingSend(env.DB, token);
    return { cancelled: true as const };
  }
  const prefix = String(form.get("prefix") ?? "").trim();
  const peek = await readPendingSend(env.DB, token);
  if (peek.status !== "ready") return data({ errors: ["This link was already used or has expired."] }, { status: 410 });
  const { forms } = await formsFor(peek.payload.bioguideIds);
  const prefixes = prefixOptions(forms);
  if (prefixes.length && !prefixes.includes(prefix)) return data({ errors: ["Choose a prefix. Congressional offices require one."] }, { status: 400 });

  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  const ek = await sha256Hex(`email:${peek.payload.sender.email.toLowerCase()}`);
  if (!(await hit(env.DB, `send:${ek}`, { limit: 10, windowSeconds: 3600 })).ok) {
    return data({ errors: ["You've sent a lot of messages in the last hour. Please try again later."] }, { status: 429 });
  }

  const p = await claimPendingSend(env.DB, token);
  if (!p) return data({ errors: ["This message was already sent from another tab."] }, { status: 409 });
  const joined = p.campaignSlug ? await loadCampaign(p.campaignSlug) : null;
  const picked = (await legislatorsFor(p.address)).filter((l) => p.bioguideIds.includes(l.bioguideId));
  const user = await getUser(env.DB, request);
  const outcomes = await deliver({
    address: p.address,
    picked,
    sender: { ...p.sender, namePrefix: prefix || p.sender.namePrefix },
    subject: p.subject,
    message: p.message,
    joined,
    userId: user?.id ?? null,
    endpoint: "/mcp",
    ipHash: ip,
  });
  const result = await signValue(
    sessionSecret(),
    {
      outcomes: outcomes.map((o) => ({ id: o.submissionId, name: o.recipientName, status: o.status, captchaUrl: o.captchaUrl, bioguideId: o.bioguideId })),
      campaign: joined ? { slug: joined.campaign.slug, title: joined.campaign.title } : null,
      subject: p.subject,
      signedIn: Boolean(user),
      email: user ? null : p.sender.email,
    },
    6 * 3600,
  );
  throw redirect(`/sent?r=${encodeURIComponent(result)}`);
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
      loaderData.state === "used"
        ? "This message was already sent or cancelled. Each link works once."
        : loaderData.state === "expired"
          ? "This link has expired. Ask your assistant to prepare the message again, or write it yourself."
          : "We couldn't find this message. The link may be incomplete: try copying the whole link from the email.";
    return (
      <Shell title={loaderData.state === "used" ? "Already used" : "Link not valid"}>
        <p className="text-lg text-body">{text}</p>
        <Link to="/" className={buttonOutline + " mt-6"}>Write a message yourself</Link>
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
        <dd>{r.to.join(", ")}</dd>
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
      </article>
      <Form method="post" className="mt-6 flex flex-col gap-4">
        <input type="hidden" name="t" value={loaderData.token ?? ""} />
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
          <button name="intent" value="send" className={buttonPrimary} disabled={busy}>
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
