import { NavLink } from "react-router";

const PAGES = [
  { to: "/admin/reports", label: "Reports" },
  { to: "/admin/sends", label: "Sends" },
  { to: "/admin/feedback", label: "Feedback and errors" },
  { to: "/admin/issues", label: "Suggested topics" },
];

/** The row of links between admin pages. */
export function AdminNav() {
  return (
    <nav aria-label="Admin pages" className="-mx-1 flex flex-wrap gap-x-1 gap-y-1 text-[15px]">
      {PAGES.map((p) => (
        <NavLink
          key={p.to}
          to={p.to}
          className={({ isActive }) =>
            "inline-flex min-h-[40px] items-center rounded-full px-3 no-underline transition-colors " +
            (isActive ? "bg-sand-2 font-semibold !text-ink" : "!text-muted hover:bg-sand hover:!text-ink")
          }
        >
          {p.label}
        </NavLink>
      ))}
    </nav>
  );
}
