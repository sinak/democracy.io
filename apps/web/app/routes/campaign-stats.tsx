// A campaign's results, for its organizer only: how many sends, sends per day, and
// letters by state (Senate) and House district. Counts only (lib/campaign-stats.server.ts).
import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { data, Link } from "react-router";
import type { Route } from "./+types/campaign-stats";
import { Breadcrumbs, Page } from "~/components/site";
import { env } from "~/lib/config.server";
import { requireUser } from "~/lib/auth.server";
import { getCampaignBySlug, isJoinable } from "~/lib/campaigns.server";
import { campaignStats } from "~/lib/campaign-stats.server";
import { campaignStatusLabel } from "~/lib/campaign-status";
import { END_TIME_ZONES, formatEnd, hasEnded } from "~/lib/campaign-end";

export function meta() {
  return [{ title: "Campaign results · Democracy.io" }, { name: "robots", content: "noindex" }];
}

export async function loader({ params, request }: Route.LoaderArgs) {
  const user = await requireUser(env.DB, request);
  const c = await getCampaignBySlug(env.DB, params.slug);
  if (!c || c.organizer_user_id !== user.id) throw data(null, { status: 404 });
  const now = Date.now();
  const stats = await campaignStats(env.DB, c, { now });
  const zone = END_TIME_ZONES.find((z) => z.id === stats.timeZone);
  return {
    slug: c.slug,
    title: c.title,
    status: campaignStatusLabel(c.status, c.ends_at),
    // Only a published campaign closes by date; an archived, taken-down or draft one says so instead.
    ends: c.status === "published" && c.ends_at ? { text: formatEnd(c.ends_at, c.ends_tz), passed: hasEnded(c.ends_at, now) } : null,
    joinable: isJoinable(c, now),
    goal: c.goal,
    zoneName: zone ? `${zone.label} time` : stats.timeZone.replace(/_/g, " "),
    stats,
  };
}

const fmt = (n: number) => n.toLocaleString("en-US");
/** No senators: their rows show a dash, not 0. */
const NO_SENATORS = new Set(["DC", "PR", "GU", "VI", "AS", "MP"]);

export default function CampaignStats({ loaderData: d }: Route.ComponentProps) {
  const s = d.stats;
  const submissions = s.delivered + s.onTheWay + s.failed;
  return (
    <Page>
      <main className="mx-auto flex max-w-[1000px] flex-col gap-8 px-6 pt-4 pb-20">
        <div className="flex flex-col gap-2">
          <Breadcrumbs items={[{ label: "Your account", to: "/account" }, { label: d.title, to: `/c/${d.slug}` }, { label: "Results" }]} />
          <h1 className="font-display text-[clamp(2rem,4.5vw,2.5rem)] leading-tight font-bold">Campaign results</h1>
          <p className="text-[15px] text-muted">
            {d.title} ·{" "}
            {d.ends?.passed ? (
              <strong className="font-semibold text-ink">Closed {d.ends.text}</strong>
            ) : (
              <>
                <strong className="font-semibold text-ink">{d.status[0].toUpperCase() + d.status.slice(1)}</strong>
                {d.ends && d.joinable && ` · closes ${d.ends.text}`}
              </>
            )}
          </p>
          <p className="text-[15px] text-body">
            Only you can see this page. It shows counts only: we never share supporters' names, emails or street addresses with organizers.
          </p>
        </div>

        {submissions === 0 ? (
          <section className="rounded-xl border border-line bg-sand p-6">
            <h2 className="font-display text-xl font-semibold">No letters yet</h2>
            <p className="mt-2 text-[15px] text-body">
              {d.joinable ? (
                <>
                  Once people write through your campaign, you'll see how many letters went out each day, and where.{" "}
                  <Link to={`/c/${d.slug}#embed`}>Share it or put it on your website</Link> to get started.
                </>
              ) : (
                <>
                  Nobody wrote through this campaign, and it isn't taking letters now.{" "}
                  <Link to={`/c/${d.slug}/edit`}>Edit it</Link> to open it again.
                </>
              )}
            </p>
          </section>
        ) : (
          <>
            <section aria-label="Totals" className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-3">
              <Tile value={s.sends} label={s.sends === 1 ? "send" : "sends"} note={d.goal ? `Goal: ${fmt(d.goal)}, counted the same way` : "Each time someone wrote, if any office got it or will"} />
              <Tile value={s.delivered} label={s.delivered === 1 ? "letter delivered" : "letters delivered"} note="One per office" />
              {s.onTheWay > 0 && <Tile value={s.onTheWay} label="on the way" note="Still sending, or waiting on an office's form" />}
              {s.failed > 0 && <Tile value={s.failed} label="didn't go through" note="The office's form refused it, or the sender cancelled" />}
            </section>

            <section aria-labelledby="edits-h" className="flex flex-col gap-3">
              <h2 id="edits-h" className="font-display text-[25px] font-semibold">Sent as written vs. edited</h2>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Tile value={s.personalization.written} label="as written" />
                <Tile value={s.personalization.edited} label="edited" />
                <Tile value={s.personalization.unrecorded} label="not recorded" note="Earlier sends" />
              </div>
              <p className="text-[15px] text-body">
                Of the edited sends, <strong>{fmt(s.personalization.added)}</strong> added their own words and kept the campaign text.
                {" "}<strong>{fmt(s.personalization.changed)}</strong> changed the campaign text or subject.
              </p>
            </section>

            <PeriodChart periods={s.periods} grain={s.grain} zoneName={d.zoneName} />

            {s.states.length > 0 && (
              <section className="flex flex-col gap-3" aria-labelledby="states-h">
                <h2 id="states-h" className="font-display text-[25px] font-semibold">By state</h2>
                <p className="text-[15px] text-muted">
                  {s.senate
                    ? "Sends from each state, and how many letters its two senators got or are about to get. DC and the territories have no senators."
                    : "Sends from each state."}
                </p>
                <CountTable
                  caption={s.senate ? "Sends and Senate letters by state" : "Sends by state"}
                  headers={s.senate ? ["State", "Sends", "Letters to senators"] : ["State", "Sends"]}
                  rows={s.states.map((r) => (s.senate ? [r.name, r.sends, NO_SENATORS.has(r.state) && !r.senateLetters ? "—" : r.senateLetters] : [r.name, r.sends]))}
                />
              </section>
            )}

            {s.districts.length > 0 && (
              <section className="flex flex-col gap-3" aria-labelledby="districts-h">
                <h2 id="districts-h" className="font-display text-[25px] font-semibold">By House district</h2>
                <p className="text-[15px] text-muted">Sends from each congressional district, and how many letters its representative got or is about to get.</p>
                <CountTable
                  caption="Sends and House letters by congressional district"
                  headers={["District", "Representative", "Sends", "Letters"]}
                  rows={s.districts.map((r) => [r.district, r.representative ?? "No letter to this office", r.sends, r.houseLetters])}
                />
              </section>
            )}

            <p className="text-[15px]">
              <a href={`/c/${d.slug}/stats.csv`} download className="inline-flex min-h-[44px] items-center font-medium">
                Download these counts (CSV)
              </a>
            </p>
          </>
        )}
      </main>
    </Page>
  );
}

function Tile({ value, label, note }: { value: number; label: string; note?: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-xl border border-line bg-paper-2 p-4">
      <span className="font-display text-[32px] leading-none font-bold text-ink tabular-nums">{fmt(value)}</span>
      <span className="text-[15px] font-semibold text-ink">{label}</span>
      {note && <span className="text-[13px] text-muted">{note}</span>}
    </div>
  );
}

/** A table that starts with its top rows and shows the rest on request. */
function CountTable({ caption, headers, rows }: { caption: string; headers: string[]; rows: Array<Array<string | number>> }) {
  const [all, setAll] = useState(false);
  const LIMIT = 15;
  const shown = all ? rows : rows.slice(0, LIMIT);
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto rounded-[8px] border border-line">
        <table className="w-full text-left text-[15px] tabular-nums">
          <caption className="sr-only">{caption}</caption>
          <thead className="bg-sand text-[14px] text-muted">
            <tr>
              {headers.map((h, i) => (
                <th key={h} scope="col" className={`px-3 py-2 font-semibold ${typeof rows[0]?.[i] === "number" || rows[0]?.[i] === "—" ? "text-right" : ""}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {shown.map((r, k) => (
              <tr key={k}>
                {r.map((v, i) =>
                  i === 0 ? (
                    <th key={i} scope="row" className="px-3 py-2 font-medium whitespace-nowrap text-ink">{v}</th>
                  ) : (
                    <td key={i} className={`px-3 py-2 ${typeof v === "number" || v === "—" ? "text-right text-ink" : "text-body"}`}>{typeof v === "number" ? fmt(v) : v}</td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > LIMIT && (
        <button type="button" onClick={() => setAll(!all)} aria-expanded={all} className="inline-flex min-h-[44px] items-center self-start text-[15px] font-medium text-link underline">
          {all ? "Show fewer" : `Show all ${fmt(rows.length)}`}
        </button>
      )}
    </div>
  );
}

/** Sends per day, week or month: plain HTML bars, a readout that follows the pointer or arrow keys, and the numbers as a table. */
function PeriodChart({ periods: days, grain, zoneName }: { periods: Array<{ start: string; label: string; sends: number; current: boolean }>; grain: "day" | "week" | "month"; zoneName: string }) {
  const [active, setActive] = useState<number | null>(null);
  const n = days.length;
  if (!n) return null;
  const peakDay = days.reduce((a, b) => (b.sends > a.sends ? b : a), days[0]);
  const step = niceStep(peakDay.sends);
  const max = Math.max(step, Math.ceil(peakDay.sends / step) * step);
  // Before anyone writes today, start on the last whole period rather than a 0.
  const resting = n > 1 && days[n - 1].current && !days[n - 1].sends ? n - 2 : n - 1;
  const index = active !== null && active < n ? active : resting;
  const day = days[index];
  const gridlines = Array.from({ length: Math.round(max / step) }, (_, k) => (k + 1) * step);
  const track = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" && e.type === "pointermove" && e.buttons === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setActive(Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * n))));
  };
  const onKey = (e: KeyboardEvent) => {
    const move = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    const to = move ? index + move : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : null;
    if (to === null) return;
    e.preventDefault();
    setActive(Math.min(n - 1, Math.max(0, to)));
  };
  const label = (x: (typeof days)[number]) => (x.current ? `${x.label} (so far)` : x.label);
  const value = (x: (typeof days)[number]) => `${fmt(x.sends)} ${x.sends === 1 ? "send" : "sends"}, ${label(x)}`;
  const per = { day: "day", week: "week", month: "month" }[grain];
  // A few dates under the axis: the first, the last, and evenly between.
  const tickCount = Math.min(n, 5);
  const ticks = [...new Set(Array.from({ length: tickCount }, (_, k) => Math.round((k * (n - 1)) / Math.max(1, tickCount - 1))))];
  const short = (ymd: string) =>
    new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", grain === "month" ? { month: "short", year: "numeric", timeZone: "UTC" } : { month: "short", day: "numeric", timeZone: "UTC" });
  return (
    <section className="flex flex-col gap-3" aria-labelledby="daily-h">
      <h2 id="daily-h" className="font-display text-[25px] font-semibold">Sends each {per}</h2>
      <p className="min-h-[28px] text-[16px] text-body" aria-live="polite" aria-atomic="true">
        <strong className="text-[19px] font-semibold text-ink">{fmt(day.sends)}</strong> {day.sends === 1 ? "send" : "sends"}
        <span className="text-muted"> · {label(day)}</span>
      </p>
      <div>
        <div
          role="slider"
          aria-label={`Sends each ${per}. Most: ${fmt(peakDay.sends)}, ${peakDay.label}`}
          aria-orientation="horizontal"
          aria-valuemin={0}
          aria-valuemax={n - 1}
          aria-valuenow={index}
          aria-valuetext={value(day)}
          tabIndex={0}
          onKeyDown={onKey}
          onPointerDown={track}
          onPointerMove={track}
          onPointerLeave={(e) => e.pointerType === "mouse" && setActive(null)}
          className="relative h-[150px] cursor-crosshair overflow-hidden touch-pan-y outline-offset-4 select-none focus-visible:outline-2 focus-visible:outline-ink sm:h-[190px]"
        >
          {gridlines.map((v) => (
            <div key={v} aria-hidden="true" className="absolute inset-x-0 border-t border-line" style={{ bottom: `${(v / max) * 100}%` }} />
          ))}
          <div aria-hidden="true" className="absolute inset-x-0 bottom-0 border-t border-field" />
          <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 flex justify-center" style={{ left: `${(index / n) * 100}%`, width: `${100 / n}%` }}>
            <div className="h-full w-px bg-ink/60" />
          </div>
          <div aria-hidden="true" className={`pointer-events-none absolute inset-0 flex items-end ${n > 60 ? "gap-px" : "gap-[2px]"}`}>
            {days.map((x, i) => (
              <div key={x.start} className="flex h-full min-w-0 flex-1 items-end justify-center">
                {x.sends > 0 && (
                  <div className={`w-full max-w-[24px] rounded-t-[4px] ${i === index ? "bg-link-hover" : "bg-link"}`} style={{ height: `max(2px, ${(x.sends / max) * 100}%)` }} />
                )}
              </div>
            ))}
          </div>
          {gridlines.map((v) => (
            <span
              key={v}
              aria-hidden="true"
              className="pointer-events-none absolute left-0 rounded-sm bg-paper/85 pr-1 text-[12px] leading-none text-muted tabular-nums"
              style={{ bottom: `calc(${(v / max) * 100}% - 15px)` }}
            >
              {fmt(v)}
            </span>
          ))}
        </div>
        <div aria-hidden="true" className="relative mt-1.5 h-4 text-[12px] leading-none text-muted">
          {ticks.map((t) => {
            const at = (t + 0.5) / n;
            const align = at < 0.08 ? "" : at > 0.92 ? "-translate-x-full" : "-translate-x-1/2";
            const left = at < 0.08 ? t / n : at > 0.92 ? (t + 1) / n : at;
            return (
              <span key={t} className={`absolute whitespace-nowrap ${align}`} style={{ left: `${left * 100}%` }}>
                {short(days[t].start)}
              </span>
            );
          })}
        </div>
      </div>
      <p className="text-[14px] text-muted">
        {grain === "day" ? "Days" : grain === "week" ? "Weeks (Monday to Sunday)" : "Months"} in {zoneName}. Each send counts once, however many offices it went to, so someone who writes twice counts twice.
      </p>
      <details className="text-[15px]">
        <summary className="inline-flex min-h-[44px] cursor-pointer items-center font-medium text-link">Show the numbers</summary>
        <div className="mt-2 max-h-[320px] overflow-y-auto rounded-[6px] border border-line">
          <table className="w-full text-left tabular-nums">
            <caption className="sr-only">Sends each {per}</caption>
            <thead className="sticky top-0 bg-sand text-[14px] text-muted">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">{per[0].toUpperCase() + per.slice(1)}</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Sends</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {[...days].reverse().map((x) => (
                <tr key={x.start}>
                  <td className="px-3 py-1.5 text-body">{label(x)}</td>
                  <td className="px-3 py-1.5 text-right text-ink">{fmt(x.sends)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

/** A round gridline step giving about four lines. */
function niceStep(peak: number): number {
  const raw = Math.max(1, peak / 4);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const m = raw / pow;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * pow;
}
