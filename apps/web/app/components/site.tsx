import type { ReactNode } from "react";
import { Link } from "react-router";

export const SITE_URL = "https://democracy.io";

export function Logo() {
  return (
    <Link to="/" className="font-display text-[22px] font-bold text-ink no-underline">
      democracy<span className="text-grad">.io</span>
    </Link>
  );
}

export function SiteHeader({ children }: { children?: ReactNode }) {
  return (
    <header className="border-b border-line">
      <div className="mx-auto flex max-w-[1180px] flex-wrap items-center gap-6 px-6 py-[18px]">
        <Logo />
        <div className="flex-1 text-sm text-muted">{children}</div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-[1180px] flex-wrap gap-x-6 gap-y-2 px-6 py-8 text-sm text-muted">
        <span>democracy.io is free and nonpartisan.</span>
        <Link to="/legislators">Find your legislators</Link>
        <Link to="/privacy">Privacy</Link>
        <Link to="/terms">Terms</Link>
      </div>
    </footer>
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

/** Serializes schema.org data safely into a script tag. */
export function JsonLd({ data }: { data: unknown }) {
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}

export const buttonPrimary =
  "inline-block rounded-lg bg-[linear-gradient(90deg,#D23C17,#D61F55)] px-[18px] py-[14px] text-center text-base font-semibold text-white no-underline hover:opacity-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-60";

export const inputClass =
  "w-full rounded-lg border border-field px-[14px] py-3 text-base font-normal text-ink placeholder:text-placeholder focus:border-ink focus:outline-none";
