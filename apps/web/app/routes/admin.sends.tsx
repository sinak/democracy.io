import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { data, Form, Link, useActionData, useNavigation } from "react-router";
import type { Route } from "./+types/admin.sends";
import { Page } from "~/components/site";
import { AdminNav } from "~/components/admin-nav";
import { env } from "~/lib/config.server";
import { requireUser } from "~/lib/auth.server";
import { isAdmin } from "~/lib/issues.server";
import { parseRange, sendHealth } from "~/lib/send-health.server";
import { heldSummary, retryOfficeNow } from "~/lib/held-letters.server";
import { HOLD_DAYS } from "~/lib/constants";
import { heldDeps } from "~/lib/held-letters-env.server";
import { getLegislatorData } from "~/lib/legislators.server";
import { recipientName } from "~/lib/flow.server";
import { bucketSlots, CAPTCHA_GIVE_UP_HOURS, deliveredPct, SEND_RANGES, STUCK_AFTER_MINUTES, verdict, type Bucket, type SendRange } from "~/lib/send-health";

export function meta() {
  return [{ title: "Sends · Democracy.io admin" }, { name: "robots", content: "noindex" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const user = await requireUser(env.DB, request);
  if (!isAdmin(user, env.ADMIN_EMAIL)) throw new Response("Not found", { status: 404 });
  const url = new URL(request.url);
  const range = parseRange(url.searchParams.get("range"));
  const includeTests = url.searchParams.get("tests") === "1";
  // Only issues the form checker still has open: a recovered office keeps its old number.
  const forms = await env.DB.prepare("SELECT bioguide_id, github_issue FROM form_health WHERE status = 'failing'").all<{
    bioguide_id: string;
    github_issue: number | null;
  }>();
  const issues = new Map(forms.results.filter((f) => f.github_issue).map((f) => [f.bioguide_id, f.github_issue!]));
  // "_ALL" is the form checker's row for many offices failing at once, filed or not.
  const outage = forms.results.find((f) => f.bioguide_id === "_ALL");
  const health = await sendHealth(env.DB, { range, includeTests, issues });
  const repo = env.TRIAGE_REPO && env.TRIAGE_GITHUB_TOKEN ? env.TRIAGE_REPO : null;
  // Letters kept for broken forms (lib/held-letters.server.ts): counts by office, never their contents.
  const { index } = await getLegislatorData().catch(() => ({ index: null }));
  const held = (await heldSummary(env.DB)).map((h) => {
    const l = index?.byBioguideId(h.bioguide_id);
    return { ...h, name: l ? recipientName(l) : h.bioguide_id, issue: issues.get(h.bioguide_id) ?? null };
  });
  return { ...health, repo, outage: outage ? { issue: outage.github_issue } : null, held };
}

/** "Try again now" for an office's held letters, after its form is fixed. */
export async function action({ request }: Route.ActionArgs) {
  const user = await requireUser(env.DB, request);
  if (!isAdmin(user, env.ADMIN_EMAIL)) throw new Response("Not found", { status: 404 });
  const form = await request.formData();
  const office = String(form.get("office") ?? "");
  if (!/^[A-Z]\d{6}$/.test(office)) return data({ error: "Unknown office.", office }, { status: 400 });
  const deps = heldDeps();
  if (!deps?.queue) return data({ error: "The delivery queue isn't set up here.", office }, { status: 503 });
  const r = await retryOfficeNow(deps, office);
  if (r === "none") return data({ error: "No letters are waiting for that office now.", office }, { status: 409 });
  // "busy": one is already out, which is what was asked for. The page reloads and shows "Trying now".
  return { ok: true, office };
}

type Data = Route.ComponentProps["loaderData"];

/** Letters waiting for a broken form, by office, with a way to send them now once it's fixed. */
function HeldLetters({ d, timeZone }: { d: Data; timeZone: string }) {
  const nav = useNavigation();
  const result = useActionData<typeof action>();
  const busy = nav.state !== "idle" ? String(nav.formData?.get("office") ?? "") : "";
  const total = d.held.reduce((n, h) => n + h.letters, 0);
  return (
    <section aria-labelledby="held-h">
      <h2 id="held-h" className="font-display text-2xl font-semibold">
        Letters waiting for a form fix
      </h2>
      <p className="mt-2 max-w-2xl text-[15px] text-muted">
        When an office's form rejects a message, we keep it and try again: one letter per office after 6 hours, 12 hours, then daily, and the next
        hour after anyone else's message to that office gets through. When one goes through, the rest follow and each sender gets an email. After{" "}
        {HOLD_DAYS} days we stop and email them how to reach the office. Once a form fix is live, “Try again now” sends one letter at once. Until
        they're delivered, these letters count as failed in the numbers above.
      </p>
      {d.held.length === 0 ? (
        <p className="mt-3 text-body">No letters are waiting.</p>
      ) : (
        <>
          <p className="mt-3 text-body">
            {plural(total, "letter")} for {plural(d.held.length, "office")}.
          </p>
          <ul className="mt-3 flex flex-col divide-y divide-line border-y border-line">
            {d.held.map((h) => (
              <li key={h.bioguide_id} className="grid grid-cols-1 gap-x-5 gap-y-2 py-3 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1.6fr)_auto] sm:items-center">
                <div className="min-w-0">
                  <a href={`/l/${h.bioguide_id}`} className={`font-medium ${linkClass}`}>
                    {h.name}
                  </a>
                  {h.issue && (
                    <span className="ml-2 text-[14px]">
                      <IssueLink repo={d.repo} n={h.issue} />
                    </span>
                  )}
                </div>
                <p className="text-[15px] text-body tabular-nums">
                  <strong className="text-ink">{plural(h.letters, "letter")}</strong>
                  <span className="text-muted">
                    , oldest {formatTime(h.oldest, timeZone)}
                    {h.sending ? ", sending now" : `, next try ${formatTime(h.next_try, timeZone)}`}
                    {h.attempts ? `, ${plural(h.attempts, "retry", "retries")} so far` : ""}
                  </span>
                </p>
                <Form method="post" preventScrollReset>
                  <input type="hidden" name="office" value={h.bioguide_id} />
                  <button
                    className="min-h-[40px] rounded-full border border-line px-4 text-[14px] font-medium hover:border-ink disabled:opacity-60"
                    disabled={Boolean(h.sending) || busy === h.bioguide_id}
                    aria-label={h.sending ? `Trying ${h.name} now` : `Try again now: ${h.name}`}
                  >
                    {busy === h.bioguide_id ? "Queuing…" : h.sending ? "Trying now" : "Try again now"}
                  </button>
                  {result && "error" in result && result.office === h.bioguide_id && (
                    <p role="alert" className="mt-1 text-[14px] text-danger">
                      {result.error}
                    </p>
                  )}
                </Form>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

const fmt = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
const linkClass = "underline decoration-1 underline-offset-2";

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

/** "Dec 11, 5:42 PM PST": the zone name is the one in force at that moment. */
function formatTime(iso: string, timeZone: string) {
  return new Date(iso).toLocaleString("en-US", { timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
}

function zoneName(timeZone: string) {
  return (
    new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? timeZone
  );
}

function hrefFor(range: SendRange, tests: boolean) {
  const q = new URLSearchParams();
  if (range !== "7d") q.set("range", range);
  if (tests) q.set("tests", "1");
  const s = q.toString();
  return s ? `/admin/sends?${s}` : "/admin/sends";
}

function Disclosure({ more, less }: { more: string; less: string }) {
  return (
    <summary className="inline-flex min-h-[44px] cursor-pointer list-none items-center gap-1.5 font-medium text-link [&::-webkit-details-marker]:hidden">
      <span aria-hidden="true" className="inline-block transition-transform group-open:rotate-90">
        ▸
      </span>
      <span className={`group-open:hidden ${linkClass}`}>{more}</span>
      <span className={`hidden group-open:inline ${linkClass}`}>{less}</span>
    </summary>
  );
}

export default function AdminSends({ loaderData }: Route.ComponentProps) {
  const d = loaderData;
  const tz = useTimeZone();
  const t = d.totals;
  // CAPTCHAs nobody finished didn't get through: the headline counts them as not delivered.
  const notDelivered = t.failed + t.unsolved;
  const settled = t.delivered + notDelivered;
  const rangeLabel = SEND_RANGES[d.range].label;
  const waiting = t.queued + t.captcha;
  const v = verdict(t);
  const fixable = t.failed - t.failedNoForm;
  const counting = [
    t.unsolved ? `${plural(t.unsolved, "CAPTCHA")} nobody finished` : "",
    t.failedNoForm ? `${plural(t.failedNoForm, "failure")} to offices with no usable form` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  const prevSettled = d.previous.delivered + d.previous.failed;
  const oldSite = d.sources.some((s) => s.source === "Old site");

  return (
    <Page>
      <main className="mx-auto flex max-w-[1180px] flex-col gap-10 px-6 pt-10 pb-20">
        <div className="flex flex-col gap-4">
          <AdminNav />
          <div>
            <h1 className="font-display text-3xl font-bold">Sends</h1>
            <p className="mt-2 max-w-2xl text-body">
              Whether people's messages are reaching Congress. One send is one person pressing Send; it becomes one message per office they chose.{" "}
              {d.includeTests ? "Test sends are included." : <>Test sends (subject “TEST - please ignore”) are left out.</>}
              {oldSite && !d.includeTests ? " Old-site sends were imported without subjects, so their test sends can't be told apart." : ""}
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
                    "inline-flex min-h-[40px] items-center rounded-full px-3 whitespace-nowrap no-underline transition-colors sm:px-3.5 " +
                    (d.range === r
                      ? "bg-raised font-semibold !text-ink shadow-[0_1px_3px_rgba(0,0,0,0.14)] ring-1 ring-raised-line ring-inset"
                      : "font-medium !text-muted hover:!text-ink")
                  }
                >
                  {SEND_RANGES[r].label}
                </Link>
              ))}
            </nav>
            <Link to={hrefFor(d.range, !d.includeTests)} preventScrollReset className={`inline-flex min-h-[40px] items-center text-[15px] ${linkClass}`}>
              {d.includeTests ? "Hide test sends" : "Include test sends"}
            </Link>
          </div>
        </div>

        {d.outage && (
          <p role="alert" className="rounded-lg border border-alert-line bg-alert-tint px-4 py-3 text-alert-ink">
            The form checker sees a site-wide problem: many offices failing at once, which usually means the sending service is down.{" "}
            {d.outage.issue ? <IssueLink repo={d.repo} n={d.outage.issue} /> : null}
          </p>
        )}

        <section aria-labelledby="summary-h" className="flex flex-col gap-5">
          <h2 id="summary-h" className="sr-only">
            Summary
          </h2>
          <div className="flex flex-col gap-1">
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="font-display text-[44px] leading-none font-bold text-ink tabular-nums">
                {deliveredPct({ delivered: t.delivered, failed: notDelivered })}
              </span>
              <span className="text-[19px] font-semibold text-ink">delivered</span>
              {v.tone !== "none" && <Verdict tone={v.tone} text={v.text} />}
            </p>
            <p className="text-body">
              {settled ? (
                <>
                  {fmt(t.delivered)} of the {plural(settled, "office message")} sent in the last {rangeLabel} that have finished
                  {counting ? `, counting ${counting}` : ""}.{" "}
                </>
              ) : (
                <>No messages sent in the last {rangeLabel} have finished yet. </>
              )}
              <span className="text-muted">
                {prevSettled
                  ? `Sent in the ${rangeLabel} before: ${deliveredPct(d.previous)} of ${fmt(prevSettled)}.`
                  : d.previous.messages
                    ? `None of the ${plural(d.previous.messages, "message")} sent in the ${rangeLabel} before finished.`
                    : `Nothing was sent in the ${rangeLabel} before.`}
              </span>
            </p>
          </div>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <Tile
              label="People"
              value={t.people ? `~${fmt(t.people)}` : t.noHash ? "–" : "0"}
              note={
                t.noHash
                  ? t.people
                    ? `Distinct networks. Not recorded for ${plural(t.noHash, "old-site message")}`
                    : "Not recorded for old-site sends"
                  : "Distinct networks: people sharing one count once"
              }
            />
            <Tile label="Sends" value={fmt(t.sends)} note="Times someone pressed Send" />
            <Tile
              label="Office messages"
              value={fmt(t.messages)}
              note={[
                t.sends ? `${(t.messages / t.sends).toFixed(1)} offices per send` : "One per office",
                t.unknown ? `${fmt(t.unknown)} with no recorded outcome (old site)` : "",
              ]
                .filter(Boolean)
                .join(". ")}
            />
            <Tile
              label="Failed"
              value={fmt(t.failed)}
              alert={fixable > 0 || t.unsolved > 0}
              note={
                [
                  t.failedNoForm ? `${fmt(t.failedNoForm)} to offices with no usable form` : "",
                  t.unsolved ? `plus ${plural(t.unsolved, "CAPTCHA")} nobody finished` : "",
                  !t.failed && !t.unsolved ? "None" : "",
                ]
                  .filter(Boolean)
                  .join(", ") || "See reasons below"
              }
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
                      t.captcha ? `${fmt(t.captcha)} waiting on someone to finish a CAPTCHA` : "",
                    ]
                      .filter(Boolean)
                      .join(", ")
              }
            />
          </dl>
        </section>

        <SendsChart key={`${d.range}-${d.includeTests}`} d={d} timeZone={tz} />

        <HeldLetters d={d} timeZone={tz} />

        <section aria-labelledby="reasons-h">
          <h2 id="reasons-h" className="font-display text-2xl font-semibold">
            Why messages failed
          </h2>
          {d.reasons.length === 0 ? (
            <p className="mt-3 text-body">No failures in the last {rangeLabel}.</p>
          ) : (
            <ul className="mt-3 flex flex-col divide-y divide-line border-y border-line">
              {d.reasons.map((r) => (
                <li key={r.key} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:gap-5">
                  <span className="shrink-0 text-[19px] font-semibold text-ink tabular-nums sm:w-14 sm:text-right">{fmt(r.count)}</span>
                  <div className="min-w-0">
                    <p className="font-medium text-ink">{r.label}</p>
                    {r.examples.map((e) => (
                      <code key={e} className="mt-0.5 block text-[13px] break-words text-muted">
                        {e}
                      </code>
                    ))}
                    <p className="mt-0.5 text-[15px] text-muted">
                      {r.officeCount === 1 ? "1 office" : `${fmt(r.officeCount)} offices`}: {r.offices.join("; ")}
                      {r.officeCount > r.offices.length ? `; and ${fmt(r.officeCount - r.offices.length)} more` : ""}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {d.reasons.length > 0 && <p className="mt-2 text-[14px] text-muted">Error text that could repeat what someone typed isn't shown.</p>}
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
                Most failures first{d.officeTotal > d.offices.length ? ` (top ${d.offices.length} of ${fmt(d.officeTotal)})` : ""}. The bar is the share of that
                office's finished messages that failed. Senate offices use their own web forms, so a broken form shows up here first; the{" "}
                <Link to="/admin/feedback" className={linkClass}>
                  form checker
                </Link>{" "}
                files them as issues.
              </p>
              <ul className="mt-3 flex flex-col divide-y divide-line border-y border-line">
                {d.offices.map((o) => {
                  const bad = o.failed + o.unsolved;
                  const finished = o.delivered + bad;
                  return (
                    <li
                      key={o.bioguideId}
                      className="grid grid-cols-1 gap-x-5 gap-y-1 py-3 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1.2fr)_minmax(0,1.3fr)] sm:items-center"
                    >
                      <div className="min-w-0">
                        <a href={`/l/${o.bioguideId}`} className={`font-medium ${linkClass}`}>
                          {o.name}
                        </a>
                        {o.noForm && <span className="ml-2 rounded-full bg-sand-2 px-2 py-0.5 text-[13px] whitespace-nowrap text-muted">{o.noForm}</span>}
                        {o.issue && (
                          <span className="ml-2 text-[14px]">
                            <IssueLink repo={d.repo} n={o.issue} />
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3">
                        <ShareBar failed={bad} total={finished} />
                        <span className="min-w-0 text-[15px] text-body tabular-nums">
                          <strong className="text-ink">{fmt(o.failed)}</strong> of {fmt(finished)} failed
                          {o.unsolved ? <span className="text-muted">, {plural(o.unsolved, "CAPTCHA")} not finished</span> : null}
                          {o.waiting ? <span className="text-muted">, {fmt(o.waiting)} waiting</span> : null}
                        </span>
                      </div>
                      <p className="text-[15px] text-muted">{o.topReason}</p>
                    </li>
                  );
                })}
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
            <table className="mt-3 w-full text-left text-[15px] tabular-nums">
              <thead className="text-[14px] text-muted">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    From
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    Sends
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    <span className="sm:hidden">Msgs</span>
                    <span className="hidden sm:inline">Office messages</span>
                  </th>
                  <th scope="col" className="py-2 text-right font-medium">
                    Delivered<span className="hidden sm:inline"> (of finished)</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {d.sources.map((s) => (
                  <tr key={s.source} className="border-t border-line">
                    <th scope="row" className="py-2 pr-3 font-normal text-ink">
                      {s.source}
                    </th>
                    <td className="py-2 pr-3 text-right">{fmt(s.sends)}</td>
                    <td className="py-2 pr-3 text-right">{fmt(s.messages)}</td>
                    <td className="py-2 text-right">
                      {deliveredPct(s)}
                      {s.waiting ? <span className="block text-[13px] text-muted">{fmt(s.waiting)} waiting</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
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
                Newest first{d.recent.length === 50 ? ", the latest 50" : ""}. Message text and senders' details are left out.
              </p>
              <ul className="mt-3 flex flex-col divide-y divide-line border-y border-line">
                {d.recent.slice(0, RECENT_SHOWN).map((r) => (
                  <FailedItem key={r.id} r={r} tz={tz} />
                ))}
              </ul>
              {d.recent.length > RECENT_SHOWN && (
                <details className="group">
                  <Disclosure more={`Show ${d.recent.length - RECENT_SHOWN} more`} less="Show fewer" />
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

function FailedItem({ r, tz }: { r: Data["recent"][number]; tz: string }) {
  return (
    <li className="flex flex-col gap-0.5 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <a href={`/l/${r.bioguideId}`} className={`font-medium ${linkClass}`}>
          {r.name}
        </a>
        <time dateTime={r.at} className="text-[14px] text-muted tabular-nums">
          {formatTime(r.at, tz)}
        </time>
      </div>
      <p className="text-ink">{r.reason}</p>
      {r.detail && <code className="block text-[13px] break-words text-muted">{r.detail}</code>}
      <p className="text-[14px] text-muted">
        {[
          r.source,
          r.topic ? `topic “${r.topic}”` : "no topic",
          r.others
            ? `${fmt(r.othersDelivered)} of ${fmt(r.others)} other ${r.others === 1 ? "office" : "offices"} in this send got it`
            : "only office in this send",
        ].join(" · ")}
      </p>
    </li>
  );
}

function Verdict({ tone, text }: { tone: "good" | "ok" | "bad"; text: string }) {
  const style = {
    good: { icon: "✓", cls: "bg-success-tint text-success" },
    ok: { icon: "!", cls: "bg-sand-2 text-ink" },
    bad: { icon: "!", cls: "bg-alert-tint text-alert-ink" },
  }[tone];
  return (
    <span className={`inline-flex items-center gap-1.5 self-center rounded-full px-2.5 py-1 text-[14px] font-semibold ${style.cls}`}>
      <span aria-hidden="true">{style.icon}</span>
      {text}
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

// Failed segments are striped and waiting ones dotted, so neither relies on color alone.
const FAILED_FILL = "repeating-linear-gradient(135deg, var(--color-danger) 0 3px, color-mix(in srgb, var(--color-danger) 55%, var(--color-paper)) 3px 5px)";
const WAITING_FILL = "radial-gradient(circle, var(--color-warn) 1.2px, transparent 1.6px) 0 0 / 5px 5px";

function SendsChart({ d, timeZone }: { d: Data; timeZone: string }) {
  const bars = useMemo(
    () => bucketSlots(d.slots, { range: d.range, since: d.since, until: d.until, timeZone }),
    [d.slots, d.range, d.since, d.until, timeZone],
  );
  const [active, setActive] = useState<number | null>(null);
  const n = bars.length;
  const total = (b: Bucket) => b.delivered + b.failed + b.waiting + b.unknown;
  const max = Math.max(1, ...bars.map(total));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const gridlines = Array.from({ length: Math.round(top / step) }, (_, k) => (k + 1) * step);
  const index = active !== null && active < n ? active : lastWithData(bars);
  const bar = bars[index];
  const grain = SEND_RANGES[d.range].grain;
  const anyWaiting = bars.some((b) => b.waiting > 0);
  const anyUnknown = bars.some((b) => b.unknown > 0);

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
    `${b.label}: ${plural(total(b), "office message")}, ${fmt(b.delivered)} delivered, ${fmt(b.failed)} failed${b.waiting ? `, ${fmt(b.waiting)} waiting` : ""}${b.unknown ? `, ${fmt(b.unknown)} with no recorded outcome` : ""}`;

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
            <span aria-hidden="true" className="inline-block h-3 w-3 rounded-[3px]" style={{ background: FAILED_FILL }} />
            Failed
          </li>
          {anyWaiting && (
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="inline-block h-3 w-3 rounded-[3px] border border-warn" style={{ background: WAITING_FILL }} />
              Waiting
            </li>
          )}
          {anyUnknown && (
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="inline-block h-3 w-3 rounded-[3px] border border-field bg-sand-2" />
              No recorded outcome
            </li>
          )}
        </ul>
      </div>

      {/* Not a live region: the slider's value text already speaks for keyboard and screen-reader users. */}
      <p className="min-h-[52px] text-[16px] text-body sm:min-h-[28px]">
        {bar && total(bar) > 0 ? (
          <>
            <strong className="text-[19px] font-semibold text-ink tabular-nums">{fmt(total(bar))}</strong> office {total(bar) === 1 ? "message" : "messages"}
            <span className="text-muted"> · {bar.label}</span>
            <span className="block text-[15px] sm:ml-2 sm:inline">
              {fmt(bar.delivered)} delivered, <span className={bar.failed ? "font-semibold text-danger" : undefined}>{fmt(bar.failed)} failed</span>
              {bar.waiting ? `, ${fmt(bar.waiting)} waiting` : ""}
              {bar.unknown ? `, ${fmt(bar.unknown)} unknown` : ""}
              {bar.delivered + bar.failed ? ` (${deliveredPct(bar)} delivered)` : ""}
            </span>
          </>
        ) : (
          <>
            <strong className="font-semibold text-ink">No messages</strong>
            <span className="text-muted"> · {bar?.label}</span>
            <span className="block text-[15px] sm:hidden">&nbsp;</span>
          </>
        )}
      </p>

      <div className="relative pl-9">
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
            <div key={v} aria-hidden="true" className="absolute inset-x-0 border-t border-line" style={{ bottom: `${(v / top) * 100}%` }}>
              {/* Labels sit in the left gutter, clear of the bars. */}
              <span className="pointer-events-none absolute right-full mr-1.5 -translate-y-1/2 text-[12px] leading-none text-muted tabular-nums">{fmt(v)}</span>
            </div>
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
              <div
                key={b.key}
                className={`flex h-full min-w-0 flex-1 items-end justify-center ${i === index ? "opacity-100" : active !== null ? "opacity-70" : ""}`}
              >
                <Stack b={b} top={top} />
              </div>
            ))}
          </div>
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
        Times in {zoneName(timeZone)}. Messages count where they were sent, whenever they finished. The first and last bars can be partial. Hover, drag or use
        the arrow keys to read a bar.
      </p>
      <details className="group text-[15px]">
        <Disclosure more="Show the numbers" less="Hide the numbers" />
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
                {anyUnknown && (
                  <th scope="col" className="px-3 py-2 text-right font-semibold">
                    Unknown
                  </th>
                )}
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
                  {anyUnknown && <td className="px-3 py-1.5 text-right">{fmt(b.unknown)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <p className="text-[14px] text-muted">
        Waiting means queued for a retry, or a CAPTCHA the sender may still finish (we wait {CAPTCHA_GIVE_UP_HOURS} hours). Older unfinished CAPTCHAs count
        under Failed above.
      </p>
    </section>
  );
}

/**
 * One bar: a box as tall as its total, split by flex-grow so the segments (and their
 * minimum heights) always fit inside it. Bottom to top: delivered, waiting, failed,
 * with a 2px paper-colored border between them.
 */
function Stack({ b, top }: { b: Bucket; top: number }) {
  const sum = b.delivered + b.waiting + b.failed + b.unknown;
  if (!sum) return null;
  const parts: Array<{ n: number; className: string; style?: CSSProperties }> = [
    { n: b.unknown, className: "bg-sand-2 ring-1 ring-field ring-inset" },
    { n: b.delivered, className: "bg-field" },
    { n: b.waiting, className: "ring-1 ring-warn ring-inset", style: { background: WAITING_FILL } },
    { n: b.failed, className: "", style: { background: FAILED_FILL } },
  ].filter((p) => p.n > 0);
  return (
    <div
      className="flex w-full max-w-[22px] flex-col-reverse overflow-hidden rounded-t-[3px]"
      style={{ height: `max(${parts.length * 3}px, ${(sum / top) * 100}%)` }}
    >
      {parts.map((p, k) => (
        <div key={k} className={`min-h-[2px] ${k > 0 ? "border-t-2 border-paper" : ""} ${p.className}`} style={{ flexGrow: p.n, flexBasis: 0, ...p.style }} />
      ))}
    </div>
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
