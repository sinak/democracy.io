// A light bar chart of how many people wrote over time: plain HTML bars (no chart
// library), a readout that follows the pointer, a finger dragged across, and arrow keys,
// plus the numbers as a table. Counts arrive already rounded, with anything under the
// public threshold as null, which draws no bar.
import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { MIN_PUBLIC_COUNT } from "~/lib/constants";
import { ROUND_TO, type Trend, type Trends } from "~/lib/trend";

const fmt = (n: number) => n.toLocaleString("en-US");

function compact(n: number) {
  return n >= 10_000 ? `${fmt(Math.round(n / 1000))}K` : fmt(n);
}

function defaultIndex(t: Trend) {
  // The last finished period: a month, quarter or year we're still in is partial.
  const last = t.bars.length - 1;
  return t.bars[last].partial && last > 0 ? last - 1 : last;
}

// A partial period is hatched, so it reads differently without relying on a paler color.
const PARTIAL_FILL = "repeating-linear-gradient(135deg, var(--color-link) 0 2px, var(--color-paper) 2px 5px)";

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
  const grain = trend.grain;
  const value = (b: Trend["bars"][number]) =>
    `${b.people !== null ? fmt(b.people) : `Fewer than ${MIN_PUBLIC_COUNT}`} ${noun}, ${b.label}${b.partial ? " so far" : ""}`;
  const gridlines = Array.from({ length: Math.round(trend.max / trend.step) }, (_, k) => (k + 1) * trend.step);

  const pick = (r: "year" | "all") => {
    setRange(r);
    setActive(null);
  };
  // One handler on the whole plot: works for a mouse, and for a finger dragged across bars
  // that are only a few pixels wide on a phone.
  const track = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" && e.type === "pointermove" && e.buttons === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setActive(Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * n))));
  };
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    const to = step ? index + step : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : null;
    if (to === null) return;
    e.preventDefault();
    setActive(Math.min(n - 1, Math.max(0, to)));
  };
  const shown = trend.bars.filter((b) => b.people !== null);
  const peak = shown.reduce((a, b) => ((b.people ?? 0) > (a?.people ?? 0) ? b : a), shown[0]);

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
                  (range === r ? "bg-raised font-semibold text-ink shadow-[0_1px_3px_rgba(0,0,0,0.14)] ring-1 ring-inset ring-raised-line" : "text-muted hover:text-ink")
                }
              >
                {r === "year" ? "Past year" : "All time"}
              </button>
            ))}
          </div>
        )}
      </div>

      <p className="min-h-[28px] text-[16px] text-body" aria-live="polite" aria-atomic="true">
        {bar.people !== null ? (
          <strong className="text-[19px] font-semibold text-ink">{fmt(bar.people)}</strong>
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
        {/* A slider to assistive tech: one stop per bar, so screen readers pass the arrow keys through. */}
        <div
          role="slider"
          aria-label={`${title}, one bar per ${grain}${peak ? `. Highest: ${fmt(peak.people!)} in ${peak.label}` : ""}`}
          aria-valuemin={0}
          aria-valuemax={n - 1}
          aria-valuenow={index}
          aria-valuetext={value(bar)}
          aria-orientation="horizontal"
          tabIndex={0}
          onKeyDown={onKey}
          onPointerDown={track}
          onPointerMove={track}
          onPointerLeave={(e) => e.pointerType === "mouse" && setActive(null)}
          className="relative h-[150px] cursor-crosshair touch-pan-y outline-offset-4 select-none focus-visible:outline-2 focus-visible:outline-ink sm:h-[190px]"
        >
          {gridlines.map((v) => (
            <div key={v} aria-hidden="true" className="absolute inset-x-0 border-t border-line" style={{ bottom: `${(v / trend.max) * 100}%` }} />
          ))}
          <div aria-hidden="true" className="absolute inset-x-0 bottom-0 border-t border-field" />
          {/* The bar being read gets a guide line, so it doesn't rely on color alone. */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 flex justify-center"
            style={{ left: `${(index / n) * 100}%`, width: `${100 / n}%` }}
          >
            <div className="h-full w-px bg-ink/60" />
          </div>
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-end gap-[2px]">
            {trend.bars.map((b, i) => (
              <div key={i} className="flex h-full min-w-0 flex-1 items-end justify-center">
                {b.people !== null && (
                  <div
                    className={
                      "w-full max-w-[24px] rounded-t-[4px] transition-colors " +
                      (b.partial ? "border-[1.5px] border-b-0 border-link" : i === index ? "bg-link-hover" : "bg-link")
                    }
                    style={{ height: `max(2px, ${(b.people / trend.max) * 100}%)`, background: b.partial ? PARTIAL_FILL : undefined }}
                  />
                )}
              </div>
            ))}
          </div>
          {/* Labels go above the bars, so a tall first bar can't hide them. */}
          {gridlines.map((v) => (
            <span
              key={v}
              aria-hidden="true"
              className="pointer-events-none absolute left-0 rounded-sm bg-paper/85 pr-1 text-[12px] leading-none text-muted tabular-nums"
              style={{ bottom: `calc(${(v / trend.max) * 100}% - 15px)` }}
            >
              {compact(v)}
            </span>
          ))}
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
        {note} Numbers are rounded to the nearest {ROUND_TO}, and a {grain} with fewer than {MIN_PUBLIC_COUNT} shows no bar, so no
        one who wrote can be picked out. Updated each Monday.
      </p>
      <details className="text-[15px]">
        <summary className="inline-flex min-h-[36px] cursor-pointer items-center font-medium text-link">Show the numbers</summary>
        <div className="mt-2 max-h-[320px] overflow-y-auto rounded-[6px] border border-line">
          <table className="w-full text-left tabular-nums">
            <caption className="sr-only">
              {noun === "people" ? "People" : "Messages"} per {grain}, rounded to the nearest {ROUND_TO}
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
                  <td className="px-3 py-1.5 text-right text-ink">{b.people !== null ? fmt(b.people) : `Fewer than ${MIN_PUBLIC_COUNT}`}</td>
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
      {values.map((v, i) => {
        if (v === null) return null;
        const bh = Math.max(2, (v / max) * h);
        return (
          <rect key={i} x={i * (w + gap)} y={h - bh} width={w} height={bh} rx={1.5} className={i >= values.length - 4 ? "fill-link" : "fill-placeholder"} />
        );
      })}
    </svg>
  );
}
