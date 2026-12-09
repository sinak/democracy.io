// A light bar chart of how many people wrote over time: plain HTML bars (no chart
// library), a readout that follows hover, tap and arrow keys, and the numbers as a table.
// Bars under the public threshold arrive as null and draw nothing.
import { useState, type KeyboardEvent } from "react";
import { MIN_PUBLIC_COUNT } from "~/lib/constants";
import type { Trend, Trends } from "~/lib/trend";

const GRAIN_WORD = { week: "week", month: "month", quarter: "quarter", year: "year" } as const;

function compact(n: number) {
  return n >= 10_000 ? `${Math.round(n / 1000).toLocaleString("en-US")}K` : n.toLocaleString("en-US");
}

function defaultIndex(t: Trend) {
  // The last finished period: the current one is still filling up.
  return t.bars.length > 1 ? t.bars.length - 2 : t.bars.length - 1;
}

export function TrendChart({
  id,
  title,
  trends,
  noun,
  note,
}: {
  id: string;
  title: string;
  trends: Trends;
  /** What a bar counts: "people" writing about a topic, "messages" to a legislator. */
  noun: "people" | "messages";
  /** One line under the chart saying where the numbers come from. */
  note: string;
}) {
  const [range, setRange] = useState<"year" | "all">(trends.year ? "year" : "all");
  const trend = (range === "year" ? trends.year : trends.all) ?? trends.year ?? trends.all;
  const [active, setActive] = useState<number | null>(null);
  if (!trend) return null;

  const n = trend.bars.length;
  const index = active !== null && active < n ? active : defaultIndex(trend);
  const bar = trend.bars[index];
  const grain = GRAIN_WORD[trend.grain];
  const pick = (r: "year" | "all") => {
    setRange(r);
    setActive(null);
  };
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (step) {
      e.preventDefault();
      setActive(Math.min(n - 1, Math.max(0, index + step)));
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      setActive(e.key === "Home" ? 0 : n - 1);
    }
  };
  const shown = trend.bars.filter((b) => b.people !== null);
  const peak = shown.reduce((a, b) => ((b.people ?? 0) > (a?.people ?? 0) ? b : a), shown[0]);
  const summary =
    `Bar chart of ${noun} per ${grain}, ${trend.bars[0].label} to ${trend.bars[n - 1].label}.` +
    (peak ? ` Highest: ${peak.people!.toLocaleString("en-US")} in ${peak.label}.` : "") +
    " Use the left and right arrow keys to read each bar.";

  return (
    <section className="flex flex-col gap-3" aria-labelledby={id}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <h2 id={id} className="font-display text-[25px] leading-snug font-semibold text-ink sm:text-[27px]">
          {title}
        </h2>
        {trends.year && trends.all && (
          <div role="group" aria-label="Time range" className="inline-flex rounded-full border border-line bg-sand p-0.5 text-[14px]">
            {(["year", "all"] as const).map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={range === r}
                onClick={() => pick(r)}
                className={
                  "min-h-[36px] rounded-full px-3.5 font-medium transition-colors " +
                  (range === r ? "bg-white text-ink shadow-[0_1px_3px_rgba(43,43,46,0.14)]" : "text-muted hover:text-ink")
                }
              >
                {r === "year" ? "Past year" : "All time"}
              </button>
            ))}
          </div>
        )}
      </div>

      <p className="min-h-[28px] text-[16px] text-body" aria-live="polite">
        {bar.people !== null ? (
          <strong className="text-[19px] font-semibold text-ink">{bar.people.toLocaleString("en-US")}</strong>
        ) : (
          <strong className="font-semibold text-ink">Fewer than {MIN_PUBLIC_COUNT}</strong>
        )}{" "}
        {noun}
        <span className="text-muted">
          {" "}
          · {bar.label}
          {bar.partial ? " (so far)" : ""}
        </span>
      </p>

      <div>
        <div
          role="group"
          aria-roledescription="chart"
          aria-label={summary}
          tabIndex={0}
          onKeyDown={onKey}
          // A finger lifting also "leaves", so only a mouse moving away resets the readout.
          onPointerLeave={(e) => e.pointerType === "mouse" && setActive(null)}
          className="relative h-[150px] touch-pan-y rounded-[2px] outline-offset-4 focus-visible:outline-2 focus-visible:outline-ink sm:h-[190px]"
        >
          {Array.from({ length: Math.round(trend.max / trend.step) }, (_, k) => (k + 1) * trend.step).map((v) => (
            <div key={v} aria-hidden="true" className="absolute inset-x-0 border-t border-line" style={{ bottom: `${(v / trend.max) * 100}%` }}>
              <span className="absolute top-0.5 left-0 rounded-sm bg-white/85 pr-1 text-[12px] leading-none text-muted tabular-nums">
                {compact(v)}
              </span>
            </div>
          ))}
          <div aria-hidden="true" className="absolute inset-x-0 bottom-0 border-t border-field" />
          <div aria-hidden="true" className="absolute inset-0 flex items-end gap-[2px]">
            {trend.bars.map((b, i) => (
              <div
                key={i}
                onPointerEnter={() => setActive(i)}
                onPointerDown={() => setActive(i)}
                className="flex h-full min-w-0 flex-1 cursor-default items-end justify-center"
              >
                {b.people !== null && (
                  <div
                    className={
                      "w-full max-w-[24px] rounded-t-[4px] transition-colors " +
                      (i === index ? "bg-link-hover" : "bg-link") +
                      (b.partial ? " opacity-45" : "")
                    }
                    style={{ height: `max(2px, ${(b.people / trend.max) * 100}%)` }}
                  />
                )}
              </div>
            ))}
          </div>
          {/* The bar being read, when it has no bar of its own to darken. */}
          {bar.people === null && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 bg-ink/[0.05]"
              style={{ left: `${(index / n) * 100}%`, width: `${100 / n}%` }}
            />
          )}
        </div>
        <div aria-hidden="true" className="relative mt-1.5 h-4 text-[12px] leading-none text-muted">
          {trend.ticks.map((t) => {
            // Centered under its bar, except near an edge, where it lines up with the edge instead of spilling over.
            const at = (t.index + 0.5) / n;
            const align = at < 0.08 ? "" : at > 0.92 ? "-translate-x-full" : "-translate-x-1/2";
            const left = at < 0.08 ? t.index / n : at > 0.92 ? (t.index + 1) / n : at;
            return (
              <span key={t.index} className={`absolute whitespace-nowrap ${align}`} style={{ left: `${left * 100}%` }}>
                {t.label}
              </span>
            );
          })}
        </div>
      </div>

      <p className="text-[14px] text-muted">
        {note} A {grain} with fewer than {MIN_PUBLIC_COUNT} {noun} shows no bar, so no one who wrote can be picked out.
      </p>
      <details className="text-[15px]">
        <summary className="inline-flex min-h-[36px] cursor-pointer items-center font-medium text-link">Show the numbers</summary>
        <div className="mt-2 max-h-[320px] overflow-y-auto rounded-[6px] border border-line">
          <table className="w-full text-left tabular-nums">
            <caption className="sr-only">
              {noun === "people" ? "People" : "Messages"} per {grain}
            </caption>
            <thead className="sticky top-0 bg-sand text-[14px] text-muted">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">{grain[0].toUpperCase() + grain.slice(1)}</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">{noun === "people" ? "People" : "Messages"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {[...trend.bars].reverse().map((b) => (
                <tr key={b.label}>
                  <td className="px-3 py-1.5 text-body">
                    {b.label}
                    {b.partial ? " (so far)" : ""}
                  </td>
                  <td className="px-3 py-1.5 text-right text-ink">{b.people !== null ? b.people.toLocaleString("en-US") : `Fewer than ${MIN_PUBLIC_COUNT}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

/** A 12-week sparkline for lists. Decorative: the text beside it carries the numbers. */
export function Sparkline({ values }: { values: Array<number | null> }) {
  const max = Math.max(1, ...values.map((v) => v ?? 0));
  const w = 6;
  const gap = 2;
  const h = 26;
  return (
    <svg aria-hidden="true" width={values.length * (w + gap) - gap} height={h} className="shrink-0">
      {values.map((v, i) =>
        v === null ? null : (
          <rect
            key={i}
            x={i * (w + gap)}
            y={h - Math.max(2, (v / max) * h)}
            width={w}
            height={Math.max(2, (v / max) * h)}
            rx={1.5}
            className={i >= values.length - 4 ? "fill-link" : "fill-field"}
          />
        ),
      )}
    </svg>
  );
}
