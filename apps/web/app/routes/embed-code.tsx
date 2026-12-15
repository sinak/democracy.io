import { useEffect, useMemo, useState } from "react";
import { Form, Link } from "react-router";
import { legislatorPath, noFormOffice } from "@dio/core";
import type { Route } from "./+types/embed-code";
import { Breadcrumbs, Page, SITE_URL, SiteHeader, buttonOutline, inputClass, labelClass } from "~/components/site";
import { CopyCode } from "~/components/copy-code";
import { env, siteUrl } from "~/lib/config.server";
import { getCampaignBySlug, isJoinable } from "~/lib/campaigns.server";
import { getLegislatorData } from "~/lib/legislators.server";
import { getIssueBySlug } from "~/lib/issues.server";
import { recipientName } from "~/lib/flow.server";
import {
  MSG_SENT,
  DEFAULT_EMBED,
  accentColors,
  campaignEmbedTitle,
  embedSnippet,
  embedStartHref,
  startFromLink,
  type EmbedBackground,
  type EmbedFont,
  type EmbedOptions,
  type EmbedStart,
} from "~/lib/embed";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";

export function meta({ matches }: Route.MetaArgs) {
  const description = "Put Democracy.io's write-to-Congress form on your own website: for any message, a campaign, a legislator or a topic. Free, with your colors.";
  return [
    { title: "Embed a write-to-Congress form · Democracy.io" },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: `${SITE_URL}/embed-code` },
    ...siteSocialMeta("embed", { origin: siteOrigin(matches), path: "/embed-code", title: "Embed a write-to-Congress form", description }),
  ];
}

const SLUG = /^[\w-]{1,80}$/;

type Target =
  | { kind: "general" }
  | { kind: "campaign"; slug: string; title: string; joinable: boolean }
  | { kind: "legislator"; bioguideId: string; name: string; path: string; noForm: boolean }
  | { kind: "topic"; slug: string; name: string };

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const link = url.searchParams.get("link");
  let start: EmbedStart = {
    c: url.searchParams.get("c"),
    to: url.searchParams.get("to"),
    topic: url.searchParams.get("topic"),
  };
  let linkError: string | null = null;
  if (link?.trim()) {
    // On a bad link, the form you had picked (sent along as hidden fields) stays.
    const found = startFromLink(link, url.host);
    if (found) start = found;
    else linkError = "That doesn't look like a link to a Democracy.io campaign, topic or legislator page. Copy it from your browser's address bar.";
  }

  let target: Target = { kind: "general" };
  if (start.c && SLUG.test(start.c)) {
    const c = await getCampaignBySlug(env.DB, start.c);
    if (c && c.status !== "draft" && c.status !== "disabled" && c.moderation_status !== "blocked") {
      target = { kind: "campaign", slug: c.slug, title: c.title, joinable: isJoinable(c) };
    } else linkError = "We couldn't find a published campaign at that link.";
  } else if (start.to) {
    const { index } = await getLegislatorData();
    const l = start.to.startsWith("slug:") ? index.bySlugPath(start.to.slice(5).toLowerCase()) : index.byBioguideId(start.to.toUpperCase());
    if (l) target = { kind: "legislator", bioguideId: l.bioguideId, name: recipientName(l), path: legislatorPath(l), noForm: Boolean(noFormOffice(l.bioguideId)) };
    else linkError = "We couldn't find that legislator. They may no longer be in office.";
  } else if (start.topic && SLUG.test(start.topic)) {
    const t = await getIssueBySlug(env.DB, start.topic).catch(() => null);
    if (t && t.status === "active") target = { kind: "topic", slug: t.slug, name: t.name };
    else linkError = "We couldn't find that topic.";
  }
  return { target, linkError, link: linkError ? (link ?? "") : "", site: siteUrl() };
}

const FONTS: Array<{ value: EmbedFont; label: string }> = [
  { value: "site", label: "Democracy.io (Public Sans and Source Serif)" },
  { value: "system", label: "Your visitors' system font" },
  { value: "sans", label: "Public Sans only" },
  { value: "serif", label: "Georgia (classic serif)" },
];

function startOf(t: Target): EmbedStart {
  return t.kind === "campaign" ? { c: t.slug } : t.kind === "legislator" ? { to: t.bioguideId } : t.kind === "topic" ? { topic: t.slug } : {};
}

function titleFor(t: Target): string {
  return t.kind === "campaign"
    ? campaignEmbedTitle(t.title)
    : t.kind === "legislator"
      ? `${t.noForm ? "Contact" : "Write to"} ${t.name} (Democracy.io)`
      : t.kind === "topic"
        ? `Write to Congress about ${t.name} (Democracy.io)`
        : "Write to Congress (Democracy.io)";
}


export default function EmbedCode({ loaderData: d }: Route.ComponentProps) {
  const [accentOn, setAccentOn] = useState(false);
  const [accent, setAccent] = useState("1a5fb4");
  const [font, setFont] = useState<EmbedFont>("site");
  const [bg, setBg] = useState<EmbedBackground>("white");
  const [compact, setCompact] = useState(false);
  const [phone, setPhone] = useState(false);
  const [darkHost, setDarkHost] = useState(false);

  const options: EmbedOptions = { ...DEFAULT_EMBED, accent: accentOn && /^[0-9a-f]{6}$/i.test(accent) ? accent.toLowerCase() : null, font, bg, compact };
  const path = embedStartHref(options, startOf(d.target));
  const snippet = embedSnippet(d.site, options, startOf(d.target), titleFor(d.target));
  const colors = options.accent ? accentColors(options.accent) : null;

  // Typing a color reloads the preview only once you pause.
  const [previewSrc, setPreviewSrc] = useState(path);
  useEffect(() => {
    const t = setTimeout(() => setPreviewSrc(path), 350);
    return () => clearTimeout(t);
  }, [path]);

  const targetLabel = useMemo(() => {
    const t = d.target;
    return t.kind === "campaign" ? `Campaign: ${t.title}` : t.kind === "legislator" ? `Legislator: ${t.name}` : t.kind === "topic" ? `Topic: ${t.name}` : null;
  }, [d.target]);

  return (
    <Page header={<SiteHeader><Breadcrumbs items={[{ label: "Home", to: "/" }, { label: "Embed a form" }]} /></SiteHeader>}>
      <main className="mx-auto max-w-[1140px] px-5 pt-8 pb-20 sm:px-6 md:pt-12">
        <h1 className="font-display text-[clamp(2rem,5vw,2.75rem)] leading-tight font-semibold tracking-[-0.015em]">Put a write-to-Congress form on your site</h1>
        <p className="mt-3 max-w-[680px] text-[17px] leading-relaxed text-body">
          Your visitors enter their address, write (or join your campaign's letter) and send to their own legislators without leaving your page. It's free,
          and it can match your colors.
        </p>

        <div className="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
          <div className="flex flex-col gap-8">
            <section aria-labelledby="what-h" className="flex flex-col gap-3">
              <h2 id="what-h" className="font-display text-[22px] font-semibold">1. What the form is for</h2>
              {targetLabel ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-line bg-sand px-3.5 py-2.5 text-[15px]">
                  <span className="min-w-0 font-medium text-ink">
                    {d.target.kind === "campaign" ? (
                      <>
                        Campaign: <Link to={`/c/${d.target.slug}`}>{d.target.title}</Link>
                      </>
                    ) : (
                      targetLabel
                    )}
                  </span>
                  <Link to="/embed-code" className="inline-flex min-h-[44px] items-center text-[15px] underline" preventScrollReset>
                    Use a general form instead
                  </Link>
                </div>
              ) : (
                <p className="text-[15px] text-body">A general form: people write their own message about anything.</p>
              )}
              {d.target.kind === "legislator" && d.target.noForm && (
                <p role="status" className="rounded-[6px] border border-alert-line bg-alert-tint px-3.5 py-2.5 text-[15px] text-alert-ink">
                  {d.target.name}'s office has no contact form we can deliver to right now, so the form will say so and offer the office's phone number.
                </p>
              )}
              {d.target.kind === "campaign" && !d.target.joinable && (
                <p role="status" className="rounded-[6px] border border-alert-line bg-alert-tint px-3.5 py-2.5 text-[15px] text-alert-ink">
                  This campaign isn't taking letters right now, so the form will say so.
                </p>
              )}
              <Form method="get" className="flex flex-col gap-2" preventScrollReset key={`${d.link}|${targetLabel}`}>
                {Object.entries(startOf(d.target)).map(([k, v]) => (
                  <input key={k} type="hidden" name={k} value={v ?? ""} />
                ))}
                <label className={labelClass} htmlFor="link">
                  {targetLabel ? "Or use a different page" : "For a campaign, topic or legislator, paste its Democracy.io link"}
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    id="link"
                    name="link"
                    type="text"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    autoCapitalize="off"
                    defaultValue={d.link}
                    placeholder="https://democracy.io/c/your-campaign"
                    aria-invalid={d.linkError ? true : undefined}
                    aria-describedby={d.linkError ? "link-error" : undefined}
                    className={`${inputClass} min-w-0 flex-[1_1_14rem]`}
                  />
                  <button type="submit" className={buttonOutline}>
                    Use this link
                  </button>
                </div>
                {d.linkError && (
                  <p id="link-error" role="alert" className="text-[14.5px] text-danger">
                    {d.linkError}
                  </p>
                )}
              </Form>
            </section>

            <section aria-labelledby="style-h" className="flex flex-col gap-4">
              <h2 id="style-h" className="font-display text-[22px] font-semibold">2. Style</h2>
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-[15px] font-semibold text-ink">Button and link color</legend>
                <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5 text-[15px]">
                  <input type="radio" name="accentOn" checked={!accentOn} onChange={() => setAccentOn(false)} className="size-4 accent-link" />
                  Democracy.io's red gradient
                </label>
                <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5 text-[15px]">
                  <input type="radio" name="accentOn" checked={accentOn} onChange={() => setAccentOn(true)} className="size-4 accent-link" />
                  Your color
                </label>
                {accentOn && (
                  <div className="ml-6 flex flex-wrap items-center gap-2">
                    <input
                      type="color"
                      aria-label="Pick a color"
                      value={`#${/^[0-9a-f]{6}$/i.test(accent) ? accent : "1a5fb4"}`}
                      onChange={(e) => setAccent(e.target.value.slice(1))}
                      className="h-11 w-14 cursor-pointer rounded-[6px] border border-field bg-paper p-1"
                    />
                    <label className="flex items-center gap-1.5 text-[15px] text-muted">
                      <span aria-hidden="true">#</span>
                      <span className="sr-only">Hex color</span>
                      <input
                        value={accent}
                        // Pasting "#1a5fb4" works: the # is dropped.
                        onChange={(e) => setAccent(e.target.value.replace(/[^0-9a-f]/gi, "").slice(0, 6))}
                        maxLength={7}
                        spellCheck={false}
                        autoCapitalize="off"
                        className={`${inputClass} w-[8.5rem] font-mono`}
                        aria-describedby="accent-note"
                      />
                    </label>
                    <p id="accent-note" className="w-full text-[13.5px] text-muted" aria-live="polite">
                      {!/^[0-9a-f]{6}$/i.test(accent)
                        ? "Enter six hex digits, like 1a5fb4."
                        : colors && colors.fill !== options.accent
                          ? "Buttons and links use a slightly darker shade, so their text stays easy to read."
                          : colors && colors.link !== options.accent
                            ? `Buttons use your color with ${colors.onFill === "ffffff" ? "white" : "dark"} text; links use a darker shade so they stay easy to read.`
                            : ""}
                    </p>
                  </div>
                )}
              </fieldset>
              <label className={labelClass}>
                Font
                <select value={font} onChange={(e) => setFont(e.target.value as EmbedFont)} className={inputClass}>
                  {FONTS.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className={labelClass}>
                Background
                <select value={bg} onChange={(e) => setBg(e.target.value as EmbedBackground)} className={inputClass}>
                  <option value="white">White</option>
                  <option value="transparent">Transparent (your page shows around the form)</option>
                </select>
              </label>
              <label className="flex min-h-[40px] cursor-pointer items-start gap-2.5 text-[15px] leading-snug">
                <input type="checkbox" checked={compact} onChange={(e) => setCompact(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-link" />
                <span>
                  <span className="font-semibold text-ink">Compact</span>
                  <span className="block text-muted">Smaller heading, no intro text or progress steps. Good for sidebars.</span>
                </span>
              </label>
            </section>

            <section aria-labelledby="code-h" className="flex flex-col gap-3">
              <h2 id="code-h" className="font-display text-[22px] font-semibold">3. Copy the code</h2>
              <p className="text-[15px] text-body">Paste it into your page's HTML where the form should go. The script sizes the form to fit as people write.</p>
              <CopyCode code={snippet} label="Embed code" rows={9} />
              <details className="text-[15px]">
                <summary className="cursor-pointer font-medium text-link">Send visitors to your own page after sending</summary>
                <p className="my-3 text-body">
                  Give the iframe id="dio-form" and put this script below it. Change the destination to your own thank-you page.
                  The form sends only the event type and campaign slug (null for other messages) after any CAPTCHA steps.
                  Delivery can still be pending.
                </p>
                <CopyCode label="After sending" rows={10} code={`<script>
window.addEventListener("message", (event) => {
  const frame = document.getElementById("dio-form");
  if (!frame || event.source !== frame.contentWindow ||
      event.origin !== new URL(frame.src).origin) return;
  if (event.data?.type === "${MSG_SENT}" && event.data.slug === ${JSON.stringify(d.target.kind === "campaign" ? d.target.slug : null)}) {
    window.location.assign("/thank-you");
  }
});
</script>`} />
              </details>
              <div className="flex flex-col gap-2 rounded-[6px] border border-line bg-sand p-4 text-[14.5px] leading-relaxed text-body">
                <p>
                  <strong className="font-semibold text-ink">Please keep the "Powered by Democracy.io" line</strong> visible under the form. It tells your
                  visitors who delivers their message and where our <Link to="/privacy">privacy policy</Link> lives. See the{" "}
                  <Link to="/terms#embedding">embedding terms</Link>.
                </p>
                <p>
                  Can't use scripts (some site builders strip them)? The iframe alone works too: it keeps the height you set and scrolls inside. Keep
                  the <code className="text-[13px]">allow</code> part: voice notes and the share buttons need it.
                </p>
              </div>
            </section>
          </div>

          <section aria-labelledby="preview-h" className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="preview-h" className="font-display text-[22px] font-semibold">Preview</h2>
              <fieldset className="flex gap-1 rounded-[6px] border border-line bg-sand p-1">
                <legend className="sr-only">Preview width</legend>
                {[
                  { v: false, label: "Desktop" },
                  { v: true, label: "Phone" },
                ].map((o) => (
                  <label
                    key={o.label}
                    className={`flex min-h-[40px] cursor-pointer items-center rounded-[4px] px-3.5 text-[14.5px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ink ${
                      phone === o.v ? "bg-raised font-semibold text-ink shadow-xs ring-1 ring-inset ring-raised-line" : "font-medium text-muted hover:text-ink"
                    }`}
                  >
                    <input type="radio" name="previewWidth" className="sr-only" checked={phone === o.v} onChange={() => setPhone(o.v)} />
                    {o.label}
                  </label>
                ))}
              </fieldset>
            </div>
            <p className="text-[14px] text-muted">
              The preview works for real: what you send from it goes to your legislators.
            </p>
            {bg === "transparent" && (
              <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5 text-[15px]">
                <input type="checkbox" checked={darkHost} onChange={(e) => setDarkHost(e.target.checked)} className="size-4 accent-link" />
                Show it on a dark page
              </label>
            )}
            <div
              className="rounded-[8px] border border-dashed border-field p-3 sm:p-5"
              style={
                bg !== "transparent"
                  ? undefined
                  : darkHost
                    ? { background: "#1d2330", colorScheme: "dark" }
                    : { background: "repeating-conic-gradient(#f1f1f3 0 25%, #fff 0 50%) 0 0 / 20px 20px" }
              }
            >
              {/* Sized by the same embed.js your site loads. */}
              <iframe
                key={previewSrc}
                src={previewSrc}
                title={`Preview: ${titleFor(d.target)}`}
                allow="microphone; clipboard-write; web-share"
                className="mx-auto block w-full border-0 transition-[max-width]"
                style={{ maxWidth: phone ? 375 : 680, height: compact ? 560 : 720, colorScheme: "light" }}
              />
              <script src="/embed.js" async />
            </div>
          </section>
        </div>
      </main>
    </Page>
  );
}
