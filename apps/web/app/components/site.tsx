import type { ReactNode } from "react";
import { Link, useRouteLoaderData } from "react-router";
import { LINKEDIN_URL } from "./from-sina";

export const SITE_URL = "https://democracy.io";

export function Logo() {
  return (
    <Link to="/" className="font-display text-[22px] font-bold text-ink no-underline" aria-label="democracy.io home">
      democracy<span className="text-grad">.io</span>
    </Link>
  );
}

interface RootData {
  user: { signedIn: boolean } | null;
}

/** Site header. Pass children to replace the main nav (breadcrumbs, step indicator). */
export function SiteHeader({ children, minimal }: { children?: ReactNode; minimal?: boolean }) {
  const root = useRouteLoaderData("root") as RootData | undefined;
  const signedIn = Boolean(root?.user?.signedIn);
  return (
    <header className="border-b border-line">
      <div className="mx-auto flex max-w-[1180px] flex-wrap items-center gap-x-6 gap-y-3 px-6 py-[18px]">
        <Logo />
        <div className="order-last w-full min-w-0 text-sm text-muted md:order-none md:w-auto md:flex-1">
          {children ?? (
            <nav aria-label="Main" className="flex flex-wrap gap-x-5 gap-y-1 text-[15px]">
              <Link to="/campaigns" className="text-body no-underline hover:text-ink">Campaigns</Link>
              <Link to="/topics" className="text-body no-underline hover:text-ink">Topics</Link>
              <Link to="/legislators" className="text-body no-underline hover:text-ink">Find your legislators</Link>
            </nav>
          )}
        </div>
        {!minimal && (
          <div className="ml-auto flex items-center gap-4 text-[15px]">
            {signedIn ? (
              <Link to="/account" className="text-body no-underline hover:text-ink">Your account</Link>
            ) : (
              <Link to="/sign-in" className="text-body no-underline hover:text-ink">Sign in</Link>
            )}
            <span className="hidden sm:block">
              <Link to="/campaigns/new" className={buttonDark}>Start a campaign</Link>
            </span>
          </div>
        )}
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-line bg-sand">
      <div className="mx-auto flex max-w-[1180px] flex-wrap gap-x-6 gap-y-2 px-6 py-8 text-sm text-muted">
        <span className="flex-[1_1_260px]">
          democracy.io delivers your message to official congressional inboxes. We never sell your information or add you to a mailing list. Your legislator's office may reply, or add you to its own newsletter.
          <span className="mt-2 block">
            Built and run by <a href={LINKEDIN_URL}>Sina Khanifar</a>.
          </span>
        </span>
        <Link to="/about">About</Link>
        <Link to="/legislators">Find your legislators</Link>
        <Link to="/assistants">Use with your AI assistant</Link>
        <Link to="/feedback">Report a problem or suggest an idea</Link>
        <Link to="/privacy">Privacy</Link>
        <Link to="/terms">Terms</Link>
        <a href="https://github.com/sinak/democracy.io">Code on GitHub</a>
      </div>
    </footer>
  );
}

export function Page({ children, header }: { children: ReactNode; header?: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col font-sans text-ink">
      {header ?? <SiteHeader />}
      <div className="flex-1">{children}</div>
      <SiteFooter />
    </div>
  );
}

export function Breadcrumbs({ items }: { items: Array<{ label: string; to?: string }> }) {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex flex-wrap gap-1">
        {items.map((item, i) => (
          <li key={i} className="flex gap-1">
            {i > 0 && <span aria-hidden="true">›</span>}
            {item.to ? (
              <Link to={item.to} className="text-muted hover:text-ink">
                {item.label}
              </Link>
            ) : (
              <span aria-current="page">{item.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function Steps({ current }: { current: 1 | 2 | 3 }) {
  const steps = ["Address", "Write", "Send"];
  return (
    <ol className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted" aria-label="Progress">
      {steps.map((s, i) => (
        <li key={s} aria-current={i + 1 === current ? "step" : undefined} className={i + 1 === current ? "font-semibold text-ink" : ""}>
          {i + 1} {s}
          {i + 1 < current && <span aria-label=" (done)"> ✓</span>}
        </li>
      ))}
    </ol>
  );
}

export function ErrorList({ errors }: { errors?: string[] | null }) {
  if (!errors?.length) return null;
  return (
    <div role="alert" className="rounded-lg border border-[#E9A08A] bg-tint p-4 text-[15px] text-[#7A2410]">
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
  "inline-block cursor-pointer rounded-lg border-0 bg-[linear-gradient(90deg,#D23C17,#D61F55)] px-[18px] py-[14px] text-center text-base font-semibold !text-white no-underline hover:opacity-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:cursor-not-allowed disabled:opacity-60";

export const buttonDark =
  "inline-block cursor-pointer rounded-lg border-0 bg-ink px-[18px] py-[11px] text-center text-[15px] font-semibold !text-white no-underline hover:bg-[#2a2d35] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-60";

export const buttonOutline =
  "inline-block cursor-pointer rounded-lg border border-ink bg-white px-4 py-[11px] text-center text-[15px] font-semibold !text-ink no-underline hover:bg-sand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-60";

export const inputClass =
  "w-full rounded-lg border border-field bg-white px-[14px] py-3 text-base font-normal text-ink placeholder:text-placeholder focus:border-ink focus:outline-2 focus:outline-offset-0 focus:outline-ink/20";

export const labelClass = "flex flex-col gap-1.5 text-sm font-medium";
