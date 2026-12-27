import type { ReactNode } from "react";
import { openFeedback } from "~/lib/feedback-context";
import { Link, NavLink, useLocation, useRouteLoaderData } from "react-router";

export const SITE_URL = "https://democracy.io";

export function Logo() {
  return (
    <Link
      to="/"
      className="inline-flex min-h-[44px] items-center font-sans text-[17px] font-bold tracking-[0.16em] uppercase no-underline sm:text-[18px]"
      aria-label="Democracy.io home"
    >
      <span className="text-grad">DEMOCRACY.IO</span>
    </Link>
  );
}

/**
 * The House chamber seen from above: six rows of seats around the rostrum.
 * Every seat is the same color on purpose: no parties, just people's representatives.
 */
export function Hemicycle({ className = "" }: { className?: string }) {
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
    <svg viewBox="0 0 600 300" className={className} aria-hidden="true" focusable="false">
      {dots.map(([x, y], i) => (
        <circle key={i} cx={x.toFixed(1)} cy={y.toFixed(1)} r="6" fill="currentColor" />
      ))}
      <rect x="262" y="266" width="76" height="24" rx="3" fill="currentColor" />
    </svg>
  );
}

interface RootData {
  reports?: boolean;
  user: { signedIn: boolean } | null;
}

const navLink = ({ isActive }: { isActive: boolean }) =>
  `inline-flex min-h-[44px] items-center no-underline hover:text-ink hover:underline ${isActive ? "text-ink underline decoration-2 underline-offset-[6px]" : "text-body"}`;

/**
 * Site header. The main nav always shows. Children (breadcrumbs) go in a slim row under it.
 * `minimal` is for the focused write-and-send flow: no nav, and children (the step indicator) sit beside the logo.
 */
export function SiteHeader({ children, minimal }: { children?: ReactNode; minimal?: boolean }) {
  const root = useRouteLoaderData("root") as RootData | undefined;
  const signedIn = Boolean(root?.user?.signedIn);
  // Legislator profiles live at /senator/… and /representative/…, but belong to "Find your legislators".
  const inLegislators = /^\/(senator|representative)\//.test(useLocation().pathname);
  return (
    <header className="relative z-40 border-b border-line bg-paper">
      {/* First stop for keyboard users: jumps past the header to the page's content (Page's #content). */}
      <a
        href="#content"
        className="sr-only rounded-[6px] bg-ink px-4 py-3 text-[15px] font-semibold text-paper no-underline focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50"
      >
        Skip to content
      </a>
      <div className="mx-auto flex max-w-[1140px] flex-wrap items-center gap-x-3 gap-y-0 px-5 py-1 sm:px-6 md:gap-x-7 md:py-2.5">
        {!minimal && (
          <details className="group relative -ml-2 md:hidden">
            <summary className="flex size-11 cursor-pointer list-none items-center justify-center rounded-[6px] text-ink hover:bg-sand [&::-webkit-details-marker]:hidden">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M4 7h16M4 12h16M4 17h16" className="group-open:hidden" />
                <path d="M6 6l12 12M18 6 6 18" className="hidden group-open:block" />
              </svg>
              <span className="sr-only">Menu</span>
            </summary>
            <nav aria-label="Main" className="absolute top-full left-0 z-20 mt-1 flex w-[240px] flex-col rounded-[8px] border border-line bg-overlay p-2 text-[16px] font-medium shadow-[0_14px_34px_-16px_rgba(0,0,0,0.35)]">
              <Link to="/campaigns" className="flex min-h-[44px] items-center rounded-[6px] px-3 text-ink no-underline hover:bg-sand">Campaigns</Link>
              <Link to="/topics" className="flex min-h-[44px] items-center rounded-[6px] px-3 text-ink no-underline hover:bg-sand">Topics</Link>
              <Link to="/legislators" className="flex min-h-[44px] items-center rounded-[6px] px-3 text-ink no-underline hover:bg-sand">Find your legislators</Link>
              <Link to="/campaigns/new" className="flex min-h-[44px] items-center rounded-[6px] px-3 text-ink no-underline hover:bg-sand">Start a campaign</Link>
            </nav>
          </details>
        )}
        <Logo />
        {minimal ? (
          children && <div className="order-last w-full min-w-0 border-t border-line/70 text-sm text-muted md:order-none md:w-auto md:flex-1 md:border-t-0">{children}</div>
        ) : (
          <nav aria-label="Main" className="hidden flex-1 flex-wrap items-center gap-x-5 text-[15px] font-medium md:flex">
            <NavLink to="/campaigns" className={navLink}>
              Campaigns
            </NavLink>
            <NavLink to="/topics" className={navLink}>
              Topics
            </NavLink>
            <NavLink to="/legislators" className={({ isActive }) => navLink({ isActive: isActive || inLegislators })}>
              Find your legislators
            </NavLink>
          </nav>
        )}
        {!minimal && (
          <div className="ml-auto flex items-center gap-4 text-[15px] font-medium">
            {signedIn ? (
              <Link to="/account" className="inline-flex min-h-[44px] items-center text-body no-underline hover:text-ink hover:underline">
                Your account
              </Link>
            ) : (
              <Link to="/sign-in" className="inline-flex min-h-[44px] items-center text-body no-underline hover:text-ink hover:underline">
                Sign in
              </Link>
            )}
            <span className="hidden sm:block">
              <Link to="/campaigns/new" className={buttonAccentOutline}>
                Start a campaign
              </Link>
            </span>
          </div>
        )}
      </div>
      {children && !minimal && (
        <div className="border-t border-line/70">
          <div className="mx-auto max-w-[1140px] px-5 text-sm text-muted sm:px-6">{children}</div>
        </div>
      )}
    </header>
  );
}

const footerLink =
  "inline-flex min-h-[44px] scroll-mb-20 items-center rounded-[4px] py-1.5 leading-snug text-body no-underline hover:text-ink hover:underline focus-visible:text-ink focus-visible:underline pointer-fine:min-h-[32px]";

/**
 * Footer links, grouped into short columns. Touch screens keep 44px targets; mouse users get compact rows.
 * scroll-mb-20 keeps a focused link clear of the floating Feedback button.
 */
const footerGroups: Array<{ heading: string; links: Array<{ label: string; to: string; feedback?: boolean }> }> = [
  {
    heading: "Take action",
    links: [
      { label: "Write to Congress", to: "/" },
      { label: "Find your legislators", to: "/legislators" },
      { label: "Campaigns", to: "/campaigns" },
      { label: "Topics", to: "/topics" },
      { label: "Start a campaign", to: "/campaigns/new" },
    ],
  },
  {
    heading: "Tools",
    links: [
      { label: "Use with your AI assistant", to: "/assistants" },
      { label: "Embed on your site", to: "/embed-code" },
      { label: "Code on GitHub", to: "https://github.com/sinak/democracy.io" },
    ],
  },
  {
    heading: "About",
    links: [
      { label: "About Democracy.io", to: "/about" },
      { label: "Send feedback", to: "/feedback", feedback: true },
      { label: "contact@democracy.io", to: "mailto:contact@democracy.io?subject=Democracy.io" },
      { label: "Privacy", to: "/privacy" },
      { label: "Terms", to: "/terms" },
    ],
  },
];

export function SiteFooter() {
  const root = useRouteLoaderData("root") as RootData | undefined;
  return (
    <footer className="border-t border-line bg-sand">
      {/* Extra room at the bottom, so the floating Feedback button never covers a footer link. */}
      <div className="mx-auto grid max-w-[1140px] gap-y-8 px-5 pt-10 pb-20 sm:px-6 md:pt-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:gap-x-12">
        <div className="flex flex-col gap-3">
          <p className="font-sans text-[13px] font-bold tracking-[0.2em] text-ink uppercase">DEMOCRACY.IO</p>
          <p className="max-w-[420px] text-[15px] leading-relaxed text-body">
            We never sell your information or add you to a mailing list. Your legislator's office may reply, or add you to its own
            newsletter.
          </p>
          <p className="text-[15px] text-body">
            Built and run by <Link to="/about" className="scroll-mb-20 text-body underline decoration-field hover:text-ink hover:decoration-ink">
              Sina Khanifar
            </Link>.
          </p>
        </div>
        <nav aria-label="Footer" className="grid grid-cols-2 gap-x-6 gap-y-8 text-[15px] sm:grid-cols-3 sm:gap-y-6">
          {footerGroups.map((group) => (
            <div key={group.heading}>
              <h2 className="mb-1 text-[12px] font-bold tracking-[0.14em] text-muted uppercase md:mb-2">{group.heading}</h2>
              <ul>
                {root?.reports && group.heading === "About" && <li><Link to="/reports" className={footerLink}>Monthly reports</Link></li>}
                {group.links.map((link) => (
                  <li key={link.to}>
                    {/^(https?|mailto):/.test(link.to) ? (
                      <a href={link.to} className={footerLink}>
                        {link.label}
                      </a>
                    ) : (
                      <Link
                        to={link.to}
                        className={footerLink}
                        data-feedback-ui={link.feedback ? "" : undefined}
                        aria-haspopup={link.feedback ? "dialog" : undefined}
                        onClick={
                          link.feedback
                            ? (e) => {
                                // With JavaScript running, the Feedback panel opens in place; without it, the full page.
                                if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                                if (openFeedback()) e.preventDefault();
                              }
                            : undefined
                        }
                      >
                        {link.label}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
    </footer>
  );
}

export function Page({ children, header }: { children: ReactNode; header?: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col font-sans text-ink">
      {header ?? <SiteHeader />}
      {/* The skip link's target. tabIndex -1 lets it take focus, so the next Tab starts inside the content. */}
      <div id="content" tabIndex={-1} className="flex-1 outline-none">
        {children}
      </div>
      <SiteFooter />
    </div>
  );
}

export function Breadcrumbs({ items }: { items: Array<{ label: string; to?: string }> }) {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-0 text-[14px]">
        {items.map((item, i) => (
          <li key={i} className="flex items-center gap-2">
            {i > 0 && (
              <span aria-hidden="true" className="text-field">
                /
              </span>
            )}
            {item.to ? (
              <Link to={item.to} className="inline-flex min-h-[44px] items-center text-muted no-underline hover:text-ink hover:underline">
                {item.label}
              </Link>
            ) : (
              <span aria-current="page" className="inline-flex min-h-[44px] items-center font-medium text-ink">
                {item.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** The legacy three-circle stepper, joined by a line that fills with the gradient as you go. */
export function Steps({ current }: { current: 1 | 2 | 3 }) {
  const steps = ["Address", "Write", "Send"];
  return (
    <ol className="relative isolate flex w-[280px] max-w-full justify-between py-2" aria-label="Progress">
      <span aria-hidden="true" className="absolute top-[21px] right-[30px] left-[30px] h-[2px] bg-line" />
      <span
        aria-hidden="true"
        className="capitol-bar absolute top-[21px] left-[30px] h-[2px]"
        style={{ width: `calc((100% - 60px) * ${(current - 1) / 2})` }}
      />
      {steps.map((s, i) => {
        const n = i + 1;
        const done = n < current;
        const here = n === current;
        return (
          <li key={s} aria-current={here ? "step" : undefined} className="relative z-10 flex w-[60px] flex-col items-center gap-1">
            <span
              aria-hidden="true"
              className={`flex size-[28px] items-center justify-center rounded-full text-[12px] font-semibold ${
                done
                  ? "capitol-fill text-[color:var(--dio-on-fill,#fff)]"
                  : here
                    ? "capitol-fill text-[color:var(--dio-on-fill,#fff)] shadow-[0_0_0_4px_var(--dio-ring,rgba(224,30,90,0.14))]"
                    : "border border-field bg-paper text-muted"
              }`}
            >
              {done ? (
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                </svg>
              ) : (
                n
              )}
            </span>
            <span className={`text-[13.5px] ${here ? "font-semibold text-ink" : "font-medium text-muted"}`}>
              {s}
              {done && <span className="sr-only"> (done)</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function ErrorList({ errors }: { errors?: string[] | null }) {
  if (!errors?.length) return null;
  return (
    <div role="alert" className="rounded-[6px] border border-alert-line bg-alert-tint p-4 text-[15px] text-alert-ink">
      {errors.length === 1 ? (
        <p>{errors[0]}</p>
      ) : (
        <ul className="list-disc pl-5">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Serializes schema.org data safely into a script tag. */
export function JsonLd({ data }: { data: unknown }) {
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}

export const buttonPrimary =
  "capitol-fill inline-flex min-h-[48px] cursor-pointer items-center justify-center rounded-[6px] border-0 px-5 py-3 text-center text-base font-semibold !text-[color:var(--dio-on-fill,#fff)] no-underline transition-opacity focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:cursor-not-allowed disabled:opacity-55";

export const buttonDark =
  "inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-ink px-[18px] py-2.5 text-center text-[15px] font-semibold !text-paper no-underline transition-colors hover:bg-ink/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-55";

export const buttonAccentOutline =
  "inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-[6px] border border-link bg-paper px-[18px] py-2.5 text-center text-[15px] font-semibold !text-link no-underline transition-colors hover:bg-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-55";

export const buttonOutline =
  "inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-[6px] border border-ink bg-paper px-4 py-2.5 text-center text-[15px] font-semibold !text-ink no-underline transition-colors hover:bg-sand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-55";

export const inputClass =
  "min-h-[48px] w-full rounded-[6px] border border-field bg-paper px-3.5 py-2.5 text-base font-normal tracking-normal normal-case text-ink placeholder:text-placeholder transition-colors focus:border-ink focus:outline-2 focus:outline-offset-0 focus:outline-ink/15";

export const labelClass = "flex flex-col gap-1.5 text-[15px] font-semibold text-ink";
