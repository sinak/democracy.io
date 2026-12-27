import { Link } from "react-router";
import { stateByCode } from "@dio/core";
import { buttonPrimary } from "./site";
import { copySentence, copyShareText, discloses, sentences } from "~/lib/report-copy";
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
  const largest = s.topics[0];
  const withAsks = s.areas;
  // One line under the dek. The charts below repeat both shares.
  const lead = (largest?.copyShare ?? 0) >= 50 ? copySentence(largest.copyShare!, largest.name)
    : (s.copyShare ?? 0) >= 50 && copySentence(s.copyShare!);
  return (
    <article className="mx-auto max-w-3xl [overflow-wrap:anywhere]">
      <header className="border-t-2 border-ink pt-4">
        <p className="flex flex-wrap justify-between gap-2 text-sm font-semibold text-link">
          <Link to="/reports">Monthly reports</Link>
          <time dateTime={r.month}>{monthName(r.month)}</time>
        </p>
        <Title className="mt-7 font-display text-[clamp(2.25rem,6vw,3.75rem)] leading-[1.07] font-bold text-balance">{r.headline}</Title>
        <p className="mt-5 text-xl leading-relaxed text-body sm:text-2xl">{r.dek}</p>
        {lead && <p className="mt-3 font-medium">{lead}</p>}
      </header>
      {r.sections.map((section, i) => {
        const topic = s.topics.find(t => t.slug === section.topic);
        const sources = section.cite && r.briefs.find(b => b.slug === section.topic)?.sources;
        const share = topic?.copyShare ?? 0;
        const stated = [section.heading, ...section.paragraphs].flatMap(sentences).some(line => discloses(line, share));
        return (
          <section key={i} className="mt-9 max-w-[65ch]">
            <Heading className={heading}>{section.heading}</Heading>
            {section.paragraphs.map((p, j) => <p key={j} className="mt-3 text-lg leading-relaxed text-body">{p}</p>)}
            {topic && share >= 40 && !stated && <p className="mt-3 font-medium">{copySentence(share, topic.name)}</p>}
            {sources && <ul aria-label="Sources" className="mt-3 space-y-1 text-sm">
              {sources.map(source => <li key={source.url}><a href={source.url} rel="noreferrer">{source.title}</a></li>)}
            </ul>}
          </section>
        );
      })}
      <section className={rule}>
        <Heading className={heading}>What people wrote about</Heading>
        <p className="mt-3 text-body">
          {s.total ? <><strong>{fmt(s.total)} letters</strong> in {monthName(s.month)}{s.previous && `, compared with ${fmt(s.previous)} the month before`}.</> : "Fewer than 5 letters this month."}
          {s.copyShare !== null && " " + copySentence(s.copyShare)}
        </p>
        {s.topics.length > 0 && <p className="mt-2 text-sm text-muted">Policy areas include their specific issues. A letter can appear in both rows.</p>}
        <Bars rows={s.topics.map(t => ({
          slug: t.slug, label: t.name, letters: t.letters,
          detail: [
            t.kind === "issue" ? "Specific issue" : "Policy area", `${t.share}% of all letters`,
            t.copyShare === 0 ? copySentence(0) : t.copyShare !== null && `${copyShareText(t.copyShare)} shared text`,
            t.change !== null && `${t.change > 0 ? "+" : ""}${fmt(t.change)}% from last month`,
          ].filter(Boolean).join(" · "),
        }))} />
      </section>
      {withAsks.length > 0 && <section className={rule}>
        <Heading className={heading}>What letters asked Congress to do</Heading>
        <p className="mt-2 text-body">These are the most common requests we could identify. Some letters have no specific request or have yet to be classified.</p>
        {withAsks.map(t => <div className="mt-7" key={t.slug}>
          <Subheading className="font-display text-xl font-semibold">{t.name}</Subheading>
          {t.copyShare !== null && <p className="mt-1 text-sm text-muted">{copySentence(t.copyShare)}</p>}
          <Bars rows={t.asks} />
        </div>)}
      </section>}
      {s.states.length > 0 && <section className={rule}>
        <Heading className={heading}>States with the most letters</Heading>
        <Bars rows={s.states.map(t => ({ label: stateByCode(t.state)?.name ?? t.state, letters: t.letters }))} />
      </section>}
      <section className={rule + " space-y-3 text-body"}>
        <Heading className={heading + " text-ink"}>How we count</Heading>
        <p>People chose to write through Democracy.io. This is not a poll. A letter to several offices counts once. We count a letter in the UTC month of its first delivered or queued submission. States with more people usually send more letters.</p>
        <p>We hide counts under 5 and round the rest to the nearest 5. We show state counts within a topic only if its rounded total is at least 25 letters. We use rounded counts for topic shares and month-to-month changes. We show a percentage change only when the previous month’s rounded count was at least 50.</p>
        <p>Organized campaigns can move the numbers. We compare wording on our own servers. A letter uses shared text if at least half its eight-word phrases appear in five or more letters. For letters under 20 words we look for exact matches after removing greetings, punctuation and spacing differences.</p>
        <p>We measure shared text in groups of at least 25 letters when we have text for at least 80% of them. We divide the number that used shared text by the number with text, using unrounded counts. We round the result to the nearest 10 percentage points. We say “few or no letters used shared text” when fewer than 5 did or the share rounds to zero.</p>
        <p>AI sorted letters by topic and request and helped draft the story. A person reviews every edition before it is published. Labels can miss context.</p>
        {csv && <p><a href={csv} download>Download letters by topic and state (CSV)</a></p>}
      </section>
      <Link to="/#start" className={buttonPrimary + " mt-9"}>Write to your legislators</Link>
    </article>
  );
}
