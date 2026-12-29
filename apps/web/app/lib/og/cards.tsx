/**
 * The share images (1200×630), drawn by Satori: a subset of CSS where every element
 * with more than one child must be display: flex. Colors and type follow the site
 * (app.css): Source Serif 4 headlines, Public Sans text, the vermilion-to-rose gradient.
 * Share images are always light: previews sit on whatever the app around them uses.
 */
import type { ReactNode } from "react";
import { OG_HEIGHT, OG_WIDTH, possessive } from "./meta";

const INK = "#2b2b2e";
const BODY = "#47474d";
const MUTED = "#5f5f66";
const LINK = "#c2340f";
const TINT = "#fdeee8";
const BAR = "linear-gradient(90deg, #ff5b21 0%, #f92f6c 100%)";
const FILL = "linear-gradient(96deg, #d23c0e 0%, #d4175a 100%)";
// Each family's latin-ext file is registered under its own name (render.server.ts): Satori uses
// one font per name and weight, and moves on to the next name for a letter it lacks (Ł, ā, ʻ).
const SERIF = "Source Serif 4, Source Serif 4 Ext";
const SANS = "Public Sans, Public Sans Ext";

/** The arrow on buttons, drawn: the site's fonts don't have "→". */
function Arrow() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" style={{ marginLeft: 12, flexShrink: 0 }}>
      <path d="M4 12h15M13 6l6 6-6 6" fill="none" stroke="#ffffff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The House chamber seen from above (components/site.tsx Hemicycle), in the brand gradient. */
function Hemicycle({ width, opacity = 1 }: { width: number; opacity?: number }) {
  const rows = [
    { r: 120, n: 15 },
    { r: 150, n: 19 },
    { r: 180, n: 23 },
    { r: 210, n: 27 },
    { r: 240, n: 31 },
    { r: 270, n: 35 },
  ];
  const dots: Array<[number, number]> = [];
  for (const { r, n } of rows) {
    for (let i = 0; i < n; i++) {
      const a = Math.PI - (Math.PI * i) / (n - 1);
      dots.push([300 + r * Math.cos(a), 290 - r * Math.sin(a)]);
    }
  }
  return (
    <svg width={width} height={width / 2} viewBox="0 0 600 300" style={{ opacity }}>
      <defs>
        <linearGradient id="hemi" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#ff5b21" />
          <stop offset="100%" stopColor="#f92f6c" />
        </linearGradient>
      </defs>
      {dots.map(([x, y], i) => (
        <circle key={i} cx={x.toFixed(1)} cy={y.toFixed(1)} r="6.5" fill="url(#hemi)" />
      ))}
      <rect x="262" y="266" width="76" height="24" rx="3" fill="url(#hemi)" />
    </svg>
  );
}

function Wordmark({ size = 26 }: { size?: number }) {
  return (
    <div
      style={{
        display: "flex",
        flexShrink: 0,
        fontFamily: SANS,
        fontWeight: 700,
        fontSize: size,
        letterSpacing: size * 0.16,
        backgroundImage: "linear-gradient(90deg, #e2421a 0%, #d8215f 100%)",
        backgroundClip: "text",
        color: "transparent",
      }}
    >
      DEMOCRACY.IO
    </div>
  );
}

function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        display: "flex",
        alignSelf: "flex-start",
        flexShrink: 0,
        whiteSpace: "nowrap",
        padding: "8px 16px",
        borderRadius: 999,
        background: TINT,
        color: LINK,
        fontFamily: SANS,
        fontWeight: 700,
        fontSize: 20,
        letterSpacing: 2,
        textTransform: "uppercase",
      }}
    >
      {children}
    </div>
  );
}

function Button({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        flexShrink: 0,
        whiteSpace: "nowrap",
        padding: "18px 30px",
        borderRadius: 12,
        backgroundImage: FILL,
        color: "#ffffff",
        fontFamily: SANS,
        fontWeight: 700,
        fontSize: 28,
      }}
    >
      {children}
      <Arrow />
    </div>
  );
}

/** The frame every card shares: the gradient rule along the top, then the card's own content. */
function Frame({ children, art }: { children: ReactNode; art?: ReactNode }) {
  return (
    <div
      style={{
        width: OG_WIDTH,
        height: OG_HEIGHT,
        display: "flex",
        flexDirection: "column",
        position: "relative",
        background: "#ffffff",
        fontFamily: SANS,
        color: INK,
      }}
    >
      <div style={{ display: "flex", height: 12, width: "100%", backgroundImage: BAR }} />
      {art}
      <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, padding: "52px 72px 56px" }}>{children}</div>
    </div>
  );
}

/** Font size for a headline, by length: short ones big, long ones smaller (and clamped to three lines). */
function headlineSize(text: string, sizes: [number, number, number, number]): number {
  const n = text.length;
  return n <= 34 ? sizes[0] : n <= 60 ? sizes[1] : n <= 95 ? sizes[2] : sizes[3];
}

function Headline({ text, sizes, maxWidth, lines = 3 }: { text: string; sizes: [number, number, number, number]; maxWidth?: number; lines?: number }) {
  const size = headlineSize(text, sizes);
  return (
    <div
      style={{
        display: "block",
        fontFamily: SERIF,
        fontWeight: 700,
        fontSize: size,
        lineHeight: 1.08,
        letterSpacing: -size * 0.012,
        color: INK,
        // Satori fails on a style whose value is undefined.
        ...(maxWidth ? { maxWidth } : {}),
        lineClamp: lines,
        wordBreak: "break-word",
      }}
    >
      {text}
    </div>
  );
}

function Sub({ text, maxWidth, lines = 2, size = 30 }: { text: string; maxWidth?: number; lines?: number; size?: number }) {
  return (
    <div style={{ display: "block", fontSize: size, lineHeight: 1.35, color: BODY, ...(maxWidth ? { maxWidth } : {}), lineClamp: lines, wordBreak: "break-word" }}>
      {text}
    </div>
  );
}

const TRUST = "Free · Nonpartisan · We never sell your data";

/** Home and other pages without data of their own: a headline beside the chamber. */
export function SiteCard({ eyebrow, headline, sub, width, report }: { eyebrow: string; headline: string; sub: string; width?: number; report?: boolean }) {
  return (
    <Frame
      art={
        <div style={{ display: "flex", position: "absolute", right: 64, bottom: 52 }}>
          <Hemicycle width={420} opacity={report ? 0.22 : 0.9} />
        </div>
      }
    >
      <Wordmark />
      <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, justifyContent: "center", gap: 26 }}>
        {eyebrow ? <Eyebrow>{eyebrow}</Eyebrow> : null}
        <Headline text={headline} sizes={[80, 70, 62, 52]} maxWidth={width ?? 880} />
        <Sub text={sub} maxWidth={600} lines={3} size={28} />
      </div>
      <div style={{ display: "flex", fontSize: 24, fontWeight: 500, color: MUTED }}>{TRUST}</div>
    </Frame>
  );
}

export interface CampaignCardProps {
  title: string;
  summary: string | null;
  topic: string | null;
  organizer: string | null;
  /** Already rounded (roundedCount); 0 hides it. */
  people: number;
  /** Percent of the goal reached, in steps of 5; null for no bar. */
  progress: number | null;
  /** Closed: no button, a note instead. */
  ended: boolean;
}

export function CampaignCard({ title, summary, topic, organizer, people, progress, ended }: CampaignCardProps) {
  const pct = progress === null ? null : Math.min(100, Math.max(3, progress));
  return (
    <Frame>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Wordmark />
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          {topic ? <div style={{ display: "block", fontSize: 22, fontWeight: 500, color: MUTED, maxWidth: 560, lineClamp: 1 }}>{topic}</div> : null}
          <Eyebrow>{ended ? "Campaign ended" : "Campaign"}</Eyebrow>
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, justifyContent: "center", gap: 22 }}>
        <Headline text={title} sizes={[76, 66, 56, 48]} lines={summary ? 3 : 4} />
        {summary ? <Sub text={summary} size={28} maxWidth={1000} /> : null}
      </div>
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 40 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, flexShrink: 1 }}>
          {people ? (
            <div style={{ display: "flex", fontSize: 30, color: INK }}>
              <span style={{ fontWeight: 700 }}>{people.toLocaleString("en-US")}+</span>
              <span style={{ marginLeft: 10, color: BODY }}>people have written</span>
            </div>
          ) : null}
          {pct ? (
            <div style={{ display: "flex", width: 420, height: 12, borderRadius: 6, background: "#ececef" }}>
              <div style={{ display: "flex", width: `${pct}%`, height: 12, borderRadius: 6, backgroundImage: BAR }} />
            </div>
          ) : null}
          {organizer ? (
            <div style={{ display: "block", fontSize: 24, color: MUTED, maxWidth: ended ? 1000 : 600, lineClamp: 1, wordBreak: "break-word" }}>{`Started by ${organizer}`}</div>
          ) : !people ? (
            <div style={{ display: "flex", fontSize: 24, fontWeight: 500, color: MUTED }}>{TRUST}</div>
          ) : null}
        </div>
        {ended ? null : <Button>Write to your legislators</Button>}
      </div>
    </Frame>
  );
}

export interface LegislatorCardProps {
  name: string;
  /** e.g. "U.S. Senator · California". */
  role: string;
  /** e.g. "Democrat · In office since 2021". */
  detail: string;
  /** e.g. "Write to Sen. Padilla". */
  cta: string;
  /** A data: URL, or null for initials. */
  photo: string | null;
  initials: string;
}

export function LegislatorCard({ name, role, detail, cta, photo, initials }: LegislatorCardProps) {
  return (
    <Frame>
      <div style={{ display: "flex", flexGrow: 1, gap: 56, alignItems: "center" }}>
        <div
          style={{
            display: "flex",
            width: 330,
            height: 404,
            flexShrink: 0,
            borderRadius: 18,
            overflow: "hidden",
            background: TINT,
            alignItems: "center",
            justifyContent: "center",
            boxShadow: "0 2px 6px rgba(43,43,46,0.10), 0 12px 32px rgba(43,43,46,0.12)",
          }}
        >
          {photo ? (
            <img src={photo} width={330} height={404} style={{ objectFit: "cover" }} />
          ) : (
            <div style={{ display: "flex", fontFamily: SERIF, fontWeight: 700, fontSize: 120, color: LINK }}>{initials}</div>
          )}
        </div>
        <div style={{ display: "flex", flexDirection: "column", width: 670, height: "100%" }}>
          <Wordmark />
          <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, justifyContent: "center", gap: 18, paddingBottom: 30 }}>
            <div style={{ display: "block", fontSize: 22, fontWeight: 700, letterSpacing: 2, textTransform: "uppercase", color: LINK, lineHeight: 1.3, lineClamp: 2 }}>{role}</div>
            <Headline text={name} sizes={[76, 64, 54, 46]} lines={2} maxWidth={670} />
            {detail ? <div style={{ display: "flex", fontSize: 28, color: BODY }}>{detail}</div> : null}
            <div style={{ display: "flex", marginTop: 18 }}>
              <Button>{cta}</Button>
            </div>
          </div>
        </div>
      </div>
    </Frame>
  );
}

export function TopicCard({ name, area, people }: { name: string; area: string | null; people: number }) {
  return (
    <Frame
      art={
        <div style={{ display: "flex", position: "absolute", right: 56, bottom: 52 }}>
          <Hemicycle width={380} opacity={0.22} />
        </div>
      }
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Wordmark />
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          {area ? <div style={{ display: "block", fontSize: 22, fontWeight: 500, color: MUTED, maxWidth: 560, lineClamp: 1 }}>{area}</div> : null}
          <Eyebrow>Topic</Eyebrow>
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, justifyContent: "center", gap: 24 }}>
        <div style={{ display: "flex", fontSize: 34, fontWeight: 500, color: BODY }}>Write to Congress about</div>
        <Headline text={name} sizes={[96, 80, 64, 54]} maxWidth={1000} />
        {people ? (
          <div style={{ display: "flex", fontSize: 30, color: BODY }}>
            <span style={{ fontWeight: 700, color: INK }}>{people.toLocaleString("en-US")}+</span>
            <span style={{ marginLeft: 10 }}>people wrote about this in the last 30 days</span>
          </div>
        ) : null}
      </div>
      <div style={{ display: "flex" }}>
        <Button>Write in two minutes</Button>
      </div>
    </Frame>
  );
}

export function StateCard({ name, line }: { name: string; line: string }) {
  return (
    <Frame
      art={
        <div style={{ display: "flex", position: "absolute", right: 64, bottom: 52 }}>
          <Hemicycle width={420} opacity={0.9} />
        </div>
      }
    >
      <Wordmark />
      <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, justifyContent: "center", gap: 24 }}>
        <Eyebrow>{name}</Eyebrow>
        <Headline text={`Contact ${possessive(name, "\u2019")} members of Congress.`} sizes={[80, 68, 60, 52]} maxWidth={860} />
        <Sub text={line} maxWidth={600} lines={3} size={28} />
      </div>
      <div style={{ display: "flex", fontSize: 24, fontWeight: 500, color: MUTED }}>{TRUST}</div>
    </Frame>
  );
}
