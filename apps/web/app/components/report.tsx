import { Link } from "react-router";
import { stateByCode } from "@dio/core";
import { buttonPrimary } from "./site";
import type { readReport } from "~/lib/reports.server";

type Report = Awaited<ReturnType<typeof readReport>>;
const fmt = (n: number) => n.toLocaleString("en-US");
const heading = "font-display text-[clamp(1.5rem,4vw,1.875rem)] font-semibold leading-tight";
const rule = "mt-12 border-t border-ink pt-5";

export function monthName(month: string) {
  return new Date(month + "-01").toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "long" });
}

interface Bar {
  label: string;
  letters: number;
  detail?: string;
  slug?: string;
}

function Bars({ rows }: { rows: Bar[] }) {
  if (!rows.length) return null;
  const max = Math.max(...rows.map(r => r.letters));
  return (
    <ol className="mt-5 space-y-4">
      {rows.map(({ label, letters, slug, detail }, i) => (
        <li key={i}>
          <div className="flex items-baseline justify-between gap-4">
            <div>
              {slug ? <Link to={`/topics/${slug}`} className="font-medium text-ink underline underline-offset-2">{label}</Link> : label}
            </div>
            <span className="font-semibold tabular-nums">{fmt(letters)}<span className="sr-only"> letters</span></span>
          </div>
          <div aria-hidden="true" className="mt-1.5 h-2 bg-sand-2">
            <div className="h-full bg-link" style={{ width: `${100 * letters / max}%` }} />
          </div>
          {detail && <p className="mt-1 text-sm text-muted tabular-nums">{detail}</p>}
        </li>
      ))}
    </ol>
  );
}

export function ReportArticle({ report: r, csv, nested = false }: { report: Report; csv?: string; nested?: boolean }) {
  const Title = nested ? "h2" : "h1";
  const Heading = nested ? "h3" : "h2";
  const Subheading = nested ? "h4" : "h3";
  const s = r.stats;
  const { written, campaign } = s;
  const campaigns = campaign.campaigns;
  const split = written.total && campaign.total ? { written: written.total, campaign: campaign.total } : null;
  const showTopics = campaign.topics.some(t => t.change !== null ||
    !campaigns.some(c => c.area === t.name && c.letters === t.letters));
  function topics(group: typeof written | typeof campaign, label: string) {
    if (!group.topics.length) return null;
    return <>
      <Subheading className="mt-7 text-xl font-semibold">Top topics</Subheading>
      <p className="mt-2 text-sm text-muted">Policy areas include their specific issues. A letter can appear in both rows.</p>
      <Bars rows={group.topics.map(t => ({
        slug: t.slug, label: t.name, letters: t.letters,
        detail: [
          t.kind === "issue" ? "Specific issue" : "Policy area", `${t.share}% of ${label}`,
          t.change !== null && `${t.change > 0 ? "+" : ""}${fmt(t.change)}% from last month`,
        ].filter(Boolean).join(" · "),
      }))} />
    </>;
  }
  function count(group: typeof written | typeof campaign) {
    return <p className="mt-3 text-body">{group.total ? <><strong>{fmt(group.total)} letters</strong>
      {group.previous && `, compared with ${fmt(group.previous)} the month before`}.</> : "Fewer than 5 letters."}</p>;
  }
  return (
    <article className="mx-auto max-w-3xl [overflow-wrap:anywhere]">
      <header className="border-t-2 border-ink pt-4">
        <p className="flex flex-wrap justify-between gap-2 text-sm font-semibold text-link">
          <Link to="/reports">Monthly reports</Link>
          <time dateTime={r.month}>{monthName(r.month)}</time>
        </p>
        <Title className="mt-7 font-display text-[clamp(2.25rem,6vw,3.75rem)] leading-[1.07] font-bold text-balance">{r.headline}</Title>
        <p className="mt-5 text-xl leading-relaxed text-body sm:text-2xl">{r.dek}</p>
      </header>
      {r.sections.map((section, i) => {
        const sources = section.cite && r.briefs.find(b => b.slug === section.topic)?.sources;
        return (
          <section key={i} className="mt-9 max-w-[65ch]">
            <Heading className={heading}>{section.heading}</Heading>
            {section.group && <p className="mt-1 text-sm text-muted">{section.group === "written" ? "Letters people wrote themselves" : "Campaign letters"}</p>}
            {section.paragraphs.map((p, j) => <p key={j} className="mt-3 text-lg leading-relaxed text-body">{p}</p>)}
            {sources && <ul aria-label="Sources" className="mt-3 space-y-1 text-sm">
              {sources.map(source => <li key={source.url}><a href={source.url} rel="noreferrer">{source.title}</a></li>)}
            </ul>}
          </section>
        );
      })}
      <section className={rule}>
        <Heading className={heading}>How the letters break down</Heading>
        {s.total && <p className="mt-3">{fmt(s.total)} letters in {monthName(s.month)}</p>}
        {split && <div aria-hidden="true" className="mt-5 flex h-4 gap-0.5">
          <div className="bg-link" style={{ flex: split.written }} />
          <div className="bg-ink" style={{ flex: split.campaign }} />
        </div>}
        <dl className="mt-4 grid gap-3 sm:grid-cols-2">
          <div><dt>{split && <span aria-hidden="true" className="mr-2 inline-block size-3 bg-link" />}Letters people wrote themselves</dt>
            <dd className="text-xl font-semibold">{written.total ? fmt(written.total) : "Fewer than 5"} letters</dd></div>
          <div><dt>{split && <span aria-hidden="true" className="mr-2 inline-block size-3 bg-ink" />}Campaign letters</dt>
            <dd className="text-xl font-semibold">{campaign.total ? fmt(campaign.total) : "Fewer than 5"} letters</dd></div>
        </dl>
      </section>
      {written.total && <section className={rule}>
        <Heading className={heading}>Letters people wrote themselves</Heading>
        {count(written)}
        {topics(written, "letters people wrote themselves")}
        {written.areas.length > 0 && <>
          <Subheading className="mt-8 text-xl font-semibold">Top requests</Subheading>
          <p className="mt-2 text-body">Some letters have no specific request or have yet to be classified.</p>
          {written.areas.map(t => <div className="mt-6" key={t.slug}>
            <p className="font-semibold">{t.name}</p>
            <Bars rows={t.asks} />
          </div>)}
        </>}
        {written.states.length > 0 && <>
          <Subheading className="mt-8 text-xl font-semibold">States with the most letters</Subheading>
          <Bars rows={written.states.map(t => ({ label: stateByCode(t.state)?.name ?? t.state, letters: t.letters }))} />
        </>}
      </section>}
      {campaign.total && <section className={rule}>
        <Heading className={heading}>Campaigns</Heading>
        {count(campaign)}
        {campaigns.length > 0 && <>
          <Subheading className="mt-7 text-xl font-semibold">Largest campaigns</Subheading>
          <ol className="mt-3 divide-y divide-ink/20">
            {campaigns.map((c,i) => <li key={i} className="flex items-baseline justify-between gap-4 py-3">
              <div>
                {c.href ? <Link to={c.href} className="font-medium underline underline-offset-2">{c.name}</Link> : <strong>{c.name}</strong>}
                <p className="mt-1 text-sm text-muted">{c.kind}{c.name !== c.area && " · " + c.area}</p>
              </div>
              <span className="shrink-0 font-semibold tabular-nums">{fmt(c.letters)} <span className="sr-only sm:not-sr-only">letters</span></span>
            </li>)}
          </ol>
        </>}
        {showTopics && topics(campaign, "campaign letters")}
      </section>}
      <section className={rule + " space-y-3 text-body"}>
        <Heading className={heading + " text-ink"}>How we count</Heading>
        <p>People chose to write through Democracy.io. This is not a poll. A letter to several offices counts once. We count a letter in the UTC month of its first delivered or queued submission. States with more people usually send more letters.</p>
        <p>We hide counts under 5 and round the rest to the nearest 5. We show state counts within a topic only if its rounded total is at least 25 letters. We use rounded counts for topic shares and month-to-month changes. We show a percentage change only when the previous month’s rounded count was at least 50.</p>
        <p>A letter sent from a Democracy.io campaign page counts as a campaign letter even if the sender rewrites it. We also count copies people paste in. We list campaigns with at least 25 letters.</p>
        <p>We compare letters on our own servers across all topics for the month and the previous 14 days. A pasted letter counts when at least half its eight-word phrases match a text that 5 or more letters share. For 8 to 19 words we require an exact match, ignoring greetings, punctuation, spacing and capitalization.</p>
        <p>Outside campaign pages, we count letters shorter than 8 words and text shared by fewer than 5 letters as written by the sender. That includes letters written with the site’s AI help unless they match a campaign. We don’t check who sent each letter, so one person sending the same text 5 times counts as a campaign. So can separate letters made mostly of the same quoted text.</p>
        {s.hasUnknown && <p>We left out letters with no text and no campaign page because we can’t tell which group they belong to.</p>}
        <p>AI sorts letters by topic and request and may help draft the story. A person reviews every edition before it is published. Labels can miss context.</p>
        {csv && <p><a href={csv} download>Download letters by topic, group and state (CSV)</a></p>}
      </section>
      <Link to="/#start" className={buttonPrimary + " mt-9"}>Write to your legislators</Link>
    </article>
  );
}
