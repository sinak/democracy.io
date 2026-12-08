import { Link } from "react-router";
import { buttonOutline } from "./site";

export function CampaignCard({ c }: { c: { slug: string; title: string; summary: string | null; topic: string | null; count: number; organizer: string | null } }) {
  return (
    <article className="flex flex-col gap-3 rounded-[14px] border border-line p-6">
      {c.topic && <span className="self-start rounded-md bg-tint px-2 py-1 text-[13px] font-semibold text-link">{c.topic}</span>}
      <h3 className="font-display text-[21px] leading-tight font-semibold">
        <Link to={`/c/${c.slug}`} className="text-ink no-underline hover:underline">{c.title}</Link>
      </h3>
      {c.summary && <p className="text-[15px] leading-normal text-muted">{c.summary}</p>}
      <p className="text-sm text-muted">
        {c.organizer ? `Started by ${c.organizer} · ` : ""}
        {c.count.toLocaleString()} {c.count === 1 ? "person has" : "people have"} written
      </p>
      <Link to={`/c/${c.slug}`} className={buttonOutline + " mt-1"}>Add your voice</Link>
    </article>
  );
}
