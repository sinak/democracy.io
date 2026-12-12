import { useEffect, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Link } from "react-router";
import type { Route } from "./+types/admin.sends";
import { Page } from "~/components/site";
import { AdminNav } from "~/components/admin-nav";
import { env } from "~/lib/config.server";
import { requireUser } from "~/lib/auth.server";
import { isAdmin } from "~/lib/issues.server";
import { parseRange, sendHealth } from "~/lib/send-health.server";
import { bucketHours, deliveredPct, SEND_RANGES, STUCK_AFTER_MINUTES, type Bucket, type SendRange } from "~/lib/send-health";

export function meta() {
  return [{ title: "Sends · Democracy.io admin" }, { name: "robots", content: "noindex" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const user = await requireUser(env.DB, request);
  if (!isAdmin(user, env.ADMIN_EMAIL)) throw new Response("Not found", { status: 404 });
  const url = new URL(request.url);
  const range = parseRange(url.searchParams.get("range"));
  const includeTests = url.searchParams.get("tests") === "1";
  const forms = await env.DB.prepare("SELECT bioguide_id, github_issue FROM form_health WHERE github_issue IS NOT NULL").all<{
    bioguide_id: string;
    github_issue: number;
  }>();
  const health = await sendHealth(env.DB, { range, includeTests, issues: new Map(forms.results.map((f) => [f.bioguide_id, f.github_issue])) });
  const repo = env.TRIAGE_REPO && env.TRIAGE_GITHUB_TOKEN ? env.TRIAGE_REPO : null;
  return { ...health, repo };
}

const fmt = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;

/** Server renders UTC; after hydration, times switch to the viewer's own zone. */
function useTimeZone() {
  const [tz, setTz] = useState("UTC");
  useEffect(() => {
    try {
      setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    } catch {
      /* keep UTC */
    }
  }, []);
  return tz;
}

function formatTime(iso: string, timeZone: string) {
  return new Date(iso).toLocaleString("en-US", { timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function zoneName(timeZone: string) {
  const part = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName");
  return part?.value ?? timeZone;
}

function hrefFor(range: SendRange, tests: boolean) {
  const q = new URLSearchParams();
  if (range !== "7d") q.set("range", range);
  if (tests) q.set("tests", "1");
  const s = q.toString();
  return s ? `/admin/sends?${s}` : "/admin/sends";
}

export default function AdminSends({ loaderData }: Route.ComponentProps) {
  const d = loaderData;
  const tz = useTimeZone();
  const t = d.totals;
  const settled = t.delivered + t.failed;
  const pct = deliveredPct(t);
  const prevPct = deliveredPct(d.previous);
  const rangeLabel = SEND_RANGES[d.range].label;
  const waiting = t.queued + t.captcha;
  // The part of the failures that's ours to fix: offices with no form are expected.
  const fixable = t.failed - t.failedNoForm;
  const tone = !settled ? "none" : t.failed === 0 ? "good" : fixable / settled > 0.1 ? "bad" : "ok";

  return (
    <Page>
      <main className="mx-auto flex max-w-[1180px] flex-col gap-10 px-5 pt-8 pb-20 sm:px-6">
        <div className="flex flex-col gap-4">
          <AdminNav />
          <div>
            <h1 className="font-display text-3xl font-bold">Sends</h1>
            <p className="mt-2 max-w-2xl text-body">
              Whether people's messages are reaching Congress. One send is one person pressing Send; it becomes one message per office they chose.{" "}
              {d.includeTests ? "Test sends are included." : <>Test sends (subject “TEST - please ignore”) are left out.</>}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <nav aria-label="Time range" className="inline-flex rounded-full border border-line bg-sand p-0.5 text-[14px]">
              {(Object.keys(SEND_RANGES) as SendRange[]).map((r) => (
                <Link
                  key={r}
                  to={hrefFor(r, d.includeTests)}
                  aria-current={d.range === r ? "page" : undefined}
                  preventScrollReset
                  className={
                    "inline-flex min-h-[40px] items-center rounded-full px-3.5 font-medium no-underline transition-colors " +
                    (d.range === r
                      ? "bg-raised font-semibold !text-ink shadow-[0_1px_3px_rgba(0,0,0,0.14)] ring-1 ring-raised-line ring-inset"
                      : "!text-muted hover:!text-ink")
                  }
                >
                  {SEND_RANGES[r].label}
                </Link>
              ))}
            </nav>
            <Link to={hrefFor(d.range, !d.includeTests)} preventScrollReset className="inline-flex min-h-[40px] items-center text-[15px]">
              {d.includeTests ? "Hide test sends" : "Include test sends"}
            </Link>
          </div>
        </div>

        <section aria-labelledby="summary-h" className="flex flex-col gap-5">
          <h2 id="summary-h" className="sr-only">
            Summary
          </h2>
          <div className="flex flex-col gap-1">
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="font-display text-[44px] leading-none font-bold text-ink tabular-nums">{pct}</span>
              <span className="text-[19px] font-semibold text-ink">delivered</span>
              {tone !== "none" && <Verdict tone={tone} />}
            </p>
            <p className="text-body">
              {settled ? (
                <>
                  {fmt(t.delivered)} of {plural(settled, "office message")} that finished in the last {rangeLabel}.{" "}
                  <span className="text-muted">
                    {prevPct === "–"
                      ? `Nothing finished in the ${rangeLabel} before.`
                      : `The ${rangeLabel} before: ${prevPct} of ${fmt(d.previous.delivered + d.previous.failed)}.`}
                  </span>
                </>
              ) : (
                <>No messages finished sending in the last {rangeLabel}.</>
              )}
            </p>
          </div>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <Tile
              label="People"
              value={fmt(t.people)}
              note={t.noHash ? `Not counted for ${plural(t.noHash, "message")} from the old site` : "Counted by hashed network address"}
            />
            <Tile label="Sends" value={fmt(t.sends)} note="Letters people sent" />
            <Tile label="Office messages" value={fmt(t.messages)} note={t.sends ? `${(t.messages / t.sends).toFixed(1)} offices per send` : "One per office"} />
            <Tile
              label="Failed"
              value={fmt(t.failed)}
              alert={fixable > 0}
              note={t.failedNoForm ? `${fmt(t.failedNoForm)} to offices with no contact form` : t.failed ? "See reasons below" : "None"}
            />
            <Tile
              label="Waiting"
              wide
              value={fmt(waiting)}
              alert={t.stuck > 0}
              note={
                waiting === 0
                  ? "Nothing in flight"
                  : [
                      t.queued ? `${fmt(t.queued)} queued for retry${t.stuck ? ` (${fmt(t.stuck)} for over ${STUCK_AFTER_MINUTES} min)` : ""}` : "",
                      t.captcha ? `${fmt(t.captcha)} waiting on a CAPTCHA` : "",
                    ]
                      .filter(Boolean)
                      .join(", ")
              }
            />
          </dl>
        </section>

        <SendsChart hours={d.hours} range={d.range} since={d.since} until={d.until} timeZone={tz} />

        <section aria-labelledby="reasons-h">
          <h2 id="reasons-h" className="font-display text-2xl font-semibold">
            Why messages failed
          </h2>
          {d.reasons.length === 0 ? (
            <p className="mt-3 text-body">No failures in the last {rangeLabel}.</p>
          ) : (
            <ul className="mt-3 flex flex-col divide-y divide-line border-y border-line">
              {d.reasons.map((r) => (
                <li key={r.label} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:gap-5">
                  <span className="shrink-0 text-[19px] font-semibold text-ink tabular-nums sm:w-14 sm:text-right">{fmt(r.count)}</span>
                  <div className="min-w-0">
                    <p className="font-medium text-ink">{r.label}</p>
                    {r.raw && <code className="mt-0.5 block text-[13px] break-words text-muted">{r.raw}</code>}
                    <p className="mt-0.5 text-[15px] text-muted">
                      {r.officeCount === 1 ? "1 office" : `${fmt(r.officeCount)} offices`}: {r.offices.join(", ")}
                      {r.officeCount > r.offices.length ? `, and ${fmt(r.officeCount - r.offices.length)} more` : ""}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="offices-h">
          <h2 id="offices-h" className="font-display text-2xl font-semibold">
            Offices with failures
          </h2>
          {d.offices.length === 0 ? (
            <p className="mt-3 text-body">Every office got every message that finished.</p>
          ) : (
            <>
              <p className="mt-2 max-w-2xl text-[15px] text-muted">
                Worst first. The bar shows the share of that office's messages that failed. Senate offices use their own web forms, so a broken form shows up
                here first; the <Link to="/admin/feedback">form checker</Link> files them as issues.
              </p>
              <ul className="mt-3 flex flex-col divide-y divide-line border-y border-line">
                {d.offices.map((o) => (
                  <li
                    key={o.bioguideId}
                    className="grid grid-cols-1 gap-x-5 gap-y-1 py-3 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1.2fr)_minmax(0,1.3fr)] sm:items-center"
                  >
                    <div className="min-w-0">
                      <a href={`/l/${o.bioguideId}`} className="font-medium">
                        {o.name}
                      </a>
                      {o.noForm && <span className="ml-2 rounded-full bg-sand-2 px-2 py-0.5 text-[13px] text-muted">No contact form</span>}
                      {o.issue && (
                        <span className="ml-2 text-[14px]">
                          <IssueLink repo={d.repo} n={o.issue} />
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      <ShareBar failed={o.failed} total={o.delivered + o.failed} />
                      <span className="min-w-0 text-[15px] text-body tabular-nums">
                        <strong className="text-ink">{fmt(o.failed)}</strong> of {fmt(o.delivered + o.failed)} failed
                        {o.waiting ? <span className="text-muted">, {fmt(o.waiting)} waiting</span> : null}
                      </span>
                    </div>
                    <p className="text-[15px] text-muted">{o.topReason}</p>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section aria-labelledby="sources-h">
          <h2 id="sources-h" className="font-display text-2xl font-semibold">
            Where sends came from
          </h2>
          {d.sources.length === 0 ? (
            <p className="mt-3 text-body">No sends in the last {rangeLabel}.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[420px] text-left text-[15px] tabular-nums">
                <thead className="text-[14px] text-muted">
                  <tr>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      From
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">
                      Sends
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">
                      Office messages
                    </th>
                    <th scope="col" className="py-2 text-right font-medium">
                      Delivered
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {d.sources.map((s) => (
                    <tr key={s.source} className="border-t border-line">
                      <th scope="row" className="py-2 pr-4 font-normal text-ink">
                        {s.source}
                      </th>
                      <td className="py-2 pr-4 text-right">{fmt(s.sends)}</td>
                      <td className="py-2 pr-4 text-right">{fmt(s.messages)}</td>
                      <td className="py-2 text-right">{deliveredPct(s)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section aria-labelledby="recent-h">
          <h2 id="recent-h" className="font-display text-2xl font-semibold">
            Recent failed messages
          </h2>
          {d.recent.length === 0 ? (
            <p className="mt-3 text-body">None in the last {rangeLabel}.</p>
          ) : (
            <>
              <p className="mt-2 text-[15px] text-muted">
                Newest first{d.recent.length === 50 ? ", the latest 50" : ""}. Times in {zoneName(tz)}. Message text and senders' details are left out.
              </p>
              <ul className="mt-3 flex flex-col divide-y divide-line border-y border-line">
                {d.recent.slice(0, RECENT_SHOWN).map((r) => (
                  <FailedItem key={r.id} r={r} tz={tz} />
                ))}
              </ul>
              {d.recent.length > RECENT_SHOWN && (
                <details className="group">
                  <summary className="inline-flex min-h-[44px] cursor-pointer items-center font-medium text-link">
                    <span className="group-open:hidden">Show {d.recent.length - RECENT_SHOWN} more</span>
                    <span className="hidden group-open:inline">Show fewer</span>
                  </summary>
                  <ul className="flex flex-col divide-y divide-line border-b border-line">
                    {d.recent.slice(RECENT_SHOWN).map((r) => (
                      <FailedItem key={r.id} r={r} tz={tz} />
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </section>
      </main>
    </Page>
  );
}

const RECENT_SHOWN = 10;

function FailedItem({ r, tz }: { r: Route.ComponentProps["loaderData"]["recent"][number]; tz: string }) {
  return (
    <li className="flex flex-col gap-0.5 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <a href={`/l/${r.bioguideId}`} className="font-medium">
          {r.name}
        </a>
        <time dateTime={r.at} className="text-[14px] text-muted tabular-nums">
          {formatTime(r.at, tz)}
        </time>
      </div>
      <p className="text-ink">{r.reason}</p>
      {r.raw && <code className="block text-[13px] break-words text-muted">{r.raw}</code>}
      <p className="text-[14px] text-muted">
        {[
          r.source,
          r.place,
          r.topic ? `topic “${r.topic}”` : "no topic",
          r.others
            ? `${fmt(r.othersDelivered)} of ${fmt(r.others)} other ${r.others === 1 ? "office" : "offices"} in this send got it`
            : "only office in this send",
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
    </li>
  );
}

function Verdict({ tone }: { tone: "good" | "ok" | "bad" }) {
  const v = {
    good: { icon: "✓", text: "All good", cls: "bg-success-tint text-success" },
    ok: { icon: "!", text: "A few failures", cls: "bg-sand-2 text-ink" },
    bad: { icon: "!", text: "More than 1 in 10 failing", cls: "bg-alert-tint text-alert-ink" },
  }[tone];
  return (
    <span className={`inline-flex items-center gap-1.5 self-center rounded-full px-2.5 py-1 text-[14px] font-semibold ${v.cls}`}>
      <span aria-hidden="true">{v.icon}</span>
      {v.text}
    </span>
  );
}

function Tile({ label, value, note, alert, wide }: { label: string; value: string; note: ReactNode; alert?: boolean; wide?: boolean }) {
  return (
    <div
      className={`${wide ? "col-span-2 sm:col-span-1 " : ""}flex flex-col gap-1 rounded-[12px] border p-3.5 ${alert ? "border-alert-line bg-alert-tint" : "border-line bg-paper-2"}`}
    >
      <dt className={`text-[14px] font-medium ${alert ? "text-alert-ink" : "text-muted"}`}>{label}</dt>
      <dd className="font-display text-[28px] leading-tight font-bold text-ink tabular-nums">{value}</dd>
      <dd className={`text-[13px] leading-snug ${alert ? "text-alert-ink" : "text-muted"}`}>{note}</dd>
    </div>
  );
}

function ShareBar({ failed, total }: { failed: number; total: number }) {
  const share = total ? failed / total : 0;
  return (
    <div aria-hidden="true" className="h-2 w-24 shrink-0 overflow-hidden rounded-full bg-sand-2 sm:w-full sm:max-w-[140px]">
      <div className="h-full rounded-full bg-danger" style={{ width: `${Math.max(share * 100, failed ? 4 : 0)}%` }} />
    </div>
  );
}

function IssueLink({ repo, n }: { repo: string | null; n: number }) {
  return repo ? <a href={`https://github.com/${repo}/issues/${n}`}>Issue #{n}</a> : <span className="text-muted">Issue #{n}</span>;
}

// Waiting segments are hatched as well as colored, so they don't rely on color alone.
const WAITING_FILL = "repeating-linear-gradient(135deg, var(--color-warn) 0 2px, transparent 2px 5px)";

function SendsChart({
  hours,
  range,
  since,
  until,
  timeZone,
}: {
  hours: Route.ComponentProps["loaderData"]["hours"];
  range: SendRange;
  since: string;
  until: string;
  timeZone: string;
}) {
  const bars = bucketHours(hours, { range, since, until, timeZone });
  const [active, setActive] = useState<number | null>(null);
  const n = bars.length;
  const total = (b: Bucket) => b.delivered + b.failed + b.waiting;
  const max = Math.max(1, ...bars.map(total));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const gridlines = Array.from({ length: Math.round(top / step) }, (_, k) => (k + 1) * step);
  const index = active !== null && active < n ? active : lastWithData(bars);
  const bar = bars[index];
  const grain = SEND_RANGES[range].grain;
  const anyWaiting = bars.some((b) => b.waiting > 0);

  const track = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" && e.type === "pointermove" && e.buttons === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setActive(Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * n))));
  };
  const onKey = (e: KeyboardEvent) => {
    const s = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    const to = s ? index + s : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : null;
    if (to === null) return;
    e.preventDefault();
    setActive(Math.min(n - 1, Math.max(0, to)));
  };
  const readout = (b: Bucket) =>
    `${b.label}: ${plural(total(b), "office message")}, ${fmt(b.delivered)} delivered, ${fmt(b.failed)} failed${b.waiting ? `, ${fmt(b.waiting)} waiting` : ""}`;

  return (
    <section aria-labelledby="chart-h" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <h2 id="chart-h" className="font-display text-2xl font-semibold">
          Office messages per {grain}
        </h2>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[14px] text-body" aria-label="Legend">
          <li className="flex items-center gap-1.5">
            <span aria-hidden="true" className="inline-block h-3 w-3 rounded-[3px] bg-field" />
            Delivered
          </li>
          <li className="flex items-center gap-1.5">
            <span aria-hidden="true" className="inline-block h-3 w-3 rounded-[3px] bg-danger" />
            Failed
          </li>
          {anyWaiting && (
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="inline-block h-3 w-3 rounded-[3px] border border-warn" style={{ background: WAITING_FILL }} />
              Waiting
            </li>
          )}
        </ul>
      </div>

      <p className="min-h-[28px] text-[16px] text-body" aria-live="polite" aria-atomic="true">
        {bar && total(bar) > 0 ? (
          <>
            <strong className="text-[19px] font-semibold text-ink tabular-nums">{fmt(total(bar))}</strong> office {total(bar) === 1 ? "message" : "messages"}
            <span className="text-muted"> · {bar.label}</span>
            <span className="block text-[15px] sm:ml-2 sm:inline">
              {fmt(bar.delivered)} delivered, <span className={bar.failed ? "font-semibold text-danger" : undefined}>{fmt(bar.failed)} failed</span>
              {bar.waiting ? `, ${fmt(bar.waiting)} waiting` : ""}
              {bar.delivered + bar.failed ? ` (${deliveredPct(bar)} delivered)` : ""}
            </span>
          </>
        ) : (
          <>
            <strong className="font-semibold text-ink">No messages</strong>
            <span className="text-muted"> · {bar?.label}</span>
          </>
        )}
      </p>

      <div>
        <div
          role="slider"
          aria-label={`Office messages per ${grain}`}
          aria-valuemin={0}
          aria-valuemax={n - 1}
          aria-valuenow={index}
          aria-valuetext={bar ? readout(bar) : ""}
          aria-orientation="horizontal"
          tabIndex={0}
          onKeyDown={onKey}
          onPointerDown={track}
          onPointerMove={track}
          onPointerLeave={(e) => e.pointerType === "mouse" && setActive(null)}
          className="relative h-[170px] cursor-crosshair touch-pan-y outline-offset-4 select-none focus-visible:outline-2 focus-visible:outline-ink sm:h-[210px]"
        >
          {gridlines.map((v) => (
            <div key={v} aria-hidden="true" className="absolute inset-x-0 border-t border-line" style={{ bottom: `${(v / top) * 100}%` }} />
          ))}
          <div aria-hidden="true" className="absolute inset-x-0 bottom-0 border-t border-field" />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 flex justify-center"
            style={{ left: `${(index / n) * 100}%`, width: `${100 / n}%` }}
          >
            <div className="h-full w-px bg-ink/50" />
          </div>
          <div aria-hidden="true" className={`pointer-events-none absolute inset-0 flex items-end ${n > 60 ? "gap-px" : "gap-[2px]"}`}>
            {bars.map((b, i) => (
              <div key={b.key} className="flex h-full min-w-0 flex-1 flex-col-reverse items-center">
                {/* Bottom to top: delivered, waiting, failed. A 2px gap separates segments. */}
                {b.delivered > 0 && <Segment value={b.delivered} top={top} className={i === index ? "bg-muted" : "bg-field"} first />}
                {b.waiting > 0 && (
                  <Segment value={b.waiting} top={top} className="border border-b-0 border-warn" style={{ background: WAITING_FILL }} first={!b.delivered} />
                )}
                {b.failed > 0 && <Segment value={b.failed} top={top} className="bg-danger" first={!b.delivered && !b.waiting} />}
              </div>
            ))}
          </div>
          {gridlines.map((v) => (
            <span
              key={v}
              aria-hidden="true"
              className="pointer-events-none absolute left-0 rounded-sm bg-paper/85 pr-1 text-[12px] leading-none text-muted tabular-nums"
              style={{ bottom: `calc(${(v / top) * 100}% - 15px)` }}
            >
              {fmt(v)}
            </span>
          ))}
        </div>
        <div aria-hidden="true" className="relative mt-1.5 h-4 text-[12px] leading-none text-muted">
          {bars.map((b, i) => {
            if (!b.tick) return null;
            const at = (i + 0.5) / n;
            const align = at < 0.06 ? "" : at > 0.94 ? "-translate-x-full" : "-translate-x-1/2";
            const left = at < 0.06 ? i / n : at > 0.94 ? (i + 1) / n : at;
            return (
              <span key={b.key} className={`absolute whitespace-nowrap ${align}`} style={{ left: `${left * 100}%` }}>
                {b.tick}
              </span>
            );
          })}
        </div>
      </div>
      <p className="text-[14px] text-muted">
        Times in {zoneName(timeZone)}. The first and last bars can be partial. Hover, drag or use the arrow keys to read a bar.
      </p>
      <details className="text-[15px]">
        <summary className="inline-flex min-h-[36px] cursor-pointer items-center font-medium text-link">Show the numbers</summary>
        <div className="mt-2 max-h-[340px] overflow-y-auto rounded-[6px] border border-line">
          <table className="w-full text-left tabular-nums">
            <caption className="sr-only">Office messages per {grain}</caption>
            <thead className="sticky top-0 bg-sand text-[14px] text-muted">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">
                  {grain[0].toUpperCase() + grain.slice(1)}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">
                  Delivered
                </th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">
                  Failed
                </th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">
                  Waiting
                </th>
              </tr>
            </thead>
            <tbody>
              {[...bars].reverse().map((b) => (
                <tr key={b.key} className="border-t border-line">
                  <th scope="row" className="px-3 py-1.5 font-normal">
                    {b.label}
                  </th>
                  <td className="px-3 py-1.5 text-right">{fmt(b.delivered)}</td>
                  <td className={`px-3 py-1.5 text-right ${b.failed ? "font-semibold text-danger" : ""}`}>{fmt(b.failed)}</td>
                  <td className="px-3 py-1.5 text-right">{fmt(b.waiting)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function Segment({ value, top, className, style, first }: { value: number; top: number; className: string; style?: CSSProperties; first?: boolean }) {
  // Only the topmost segment would look rounded if every one were; round all tops lightly and keep a 2px gap.
  return (
    <div
      className={`w-full max-w-[22px] shrink-0 rounded-t-[3px] ${first ? "" : "mb-[2px]"} ${className}`}
      style={{ height: `max(2px, calc(${(value / top) * 100}% - ${first ? 0 : 2}px))`, ...style }}
    />
  );
}

function lastWithData(bars: Bucket[]) {
  for (let i = bars.length - 1; i >= 0; i--) if (bars[i].delivered + bars[i].failed + bars[i].waiting > 0) return i;
  return Math.max(0, bars.length - 1);
}

function niceStep(max: number) {
  const rough = max / 4;
  const mag = 10 ** Math.floor(Math.log10(Math.max(rough, 1)));
  const n = rough / mag;
  return Math.max(1, (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag);
}
