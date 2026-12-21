import { Link } from "react-router";
import type { Bill, MemberBills } from "~/lib/bills";
import type { CommitteeSeat } from "~/lib/committees";

const date = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function TopicLink({ name, slug }: { name: string; slug: string | undefined }) {
  return slug ? (
    <Link to={`/topics/${slug}`} className="font-medium underline">
      {name}
    </Link>
  ) : (
    <>{name}</>
  );
}

/** "Health (12), Education (7) and Energy (4)", each linked to its topic page. */
function Areas({ areas, slugs }: { areas: MemberBills["areas"]; slugs: Record<string, string> }) {
  return areas.map((a, i) => (
    <span key={a.name}>
      {i === 0 ? "" : i === areas.length - 1 ? " and " : ", "}
      <TopicLink name={a.name} slug={slugs[a.name]} />
    </span>
  ));
}

function BillItem({ b, slugs }: { b: Bill; slugs: Record<string, string> }) {
  return (
    <li className="flex flex-col gap-1 py-3.5">
      <a href={b.url} rel="noopener" className="text-[16px] leading-snug font-medium text-ink underline decoration-line underline-offset-4 hover:decoration-current">
        {b.title}
      </a>
      <p className="text-[14px] leading-relaxed text-muted">
        <span className="whitespace-nowrap">{b.label}</span> · Introduced {date(b.introduced)}
        {b.area && (
          <>
            {" · "}
            <TopicLink name={b.area} slug={slugs[b.area]} />
          </>
        )}
        {b.law && <span className="ml-2 inline-flex rounded-full bg-success-tint px-2 py-0.5 text-[12.5px] font-semibold text-success">Became law</span>}
      </p>
    </li>
  );
}

/** Committee seats and recent bills. Renders nothing when we have neither. */
export function LegislatorWork({
  who,
  committees,
  bills,
  topics,
}: {
  /** "Rep. Kim" */
  who: string;
  committees: CommitteeSeat[];
  bills: MemberBills | null;
  /** Broad topic name → slug of its page. */
  topics: Record<string, string>;
}) {
  const hasBills = Boolean(bills && bills.recent.length > 0);
  if (committees.length === 0 && !hasBills) return null;
  const topicNames = Object.fromEntries(Object.entries(topics).map(([name, slug]) => [slug, name]));
  return (
    <section className="flex flex-col gap-6 border-t border-line pt-7" aria-labelledby="work-h">
      <h2 id="work-h" className="font-display text-[25px] leading-snug font-semibold text-ink sm:text-[27px]">
        What {who} works on
      </h2>

      {committees.length > 0 && (
        <div>
          <h3 className="text-[17px] font-semibold text-ink">Committees</h3>
          <ul className="mt-1 divide-y divide-line border-b border-line">
            {committees.map((c) => (
              <li key={c.name} className="py-3.5">
                <p className="text-[16px] leading-snug font-medium text-ink">
                  {c.name}
                  {c.title && <span className="ml-2 inline-flex rounded-full border border-line bg-sand px-2 py-0.5 text-[12.5px] font-semibold text-body">{c.title}</span>}
                </p>
                {c.subcommittees.length > 0 && (
                  <p className="mt-1 text-[14px] leading-relaxed text-muted">
                    {c.subcommittees.length === 1 ? "Subcommittee: " : "Subcommittees: "}
                    {c.subcommittees.map((s) => s.name + (s.title ? ` (${s.title})` : "")).join("; ")}
                  </p>
                )}
                {c.topic && topicNames[c.topic] && (
                  <p className="mt-1 text-[14px] text-muted">
                    Topic: <TopicLink name={topicNames[c.topic]} slug={c.topic} />
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {hasBills && (
        <div>
          <h3 className="text-[17px] font-semibold text-ink">Recent bills</h3>
          <p className="mt-1 text-[15.5px] leading-relaxed text-body">
            {who} has introduced {bills!.total === 1 ? "1 bill" : `${bills!.total.toLocaleString("en-US")} bills`} in the last two years
            {bills!.areas.length > 1 && bills!.total > RECENT_ENOUGH ? (
              <>
                , most often on <Areas areas={bills!.areas} slugs={topics} />
              </>
            ) : null}
            .
          </p>
          <ul className="mt-1 divide-y divide-line border-b border-line">
            {bills!.recent.map((b) => (
              <BillItem key={b.url} b={b} slugs={topics} />
            ))}
          </ul>
          {bills!.laws.length > 0 && (
            <>
              <h4 className="mt-5 text-[15.5px] font-semibold text-ink">Also became law in the last two years</h4>
              <ul className="divide-y divide-line border-b border-line">
                {bills!.laws.map((b) => (
                  <BillItem key={b.url} b={b} slugs={topics} />
                ))}
              </ul>
            </>
          )}
          <p className="mt-3 text-[14px] text-muted">
            Bills {who} sponsored, from{" "}
            <a href="https://www.congress.gov/" rel="noopener" className="underline">
              Congress.gov
            </a>
            . Updated about once a day.
          </p>
        </div>
      )}
    </section>
  );
}

/** With only a handful of bills, "most often on" says nothing the list doesn't. */
const RECENT_ENOUGH = 5;
