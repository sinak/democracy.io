import { Link } from "react-router";
import { buttonOutline } from "./site";

export function CampaignCard({
  c,
}: {
  c: { slug: string; title: string; summary: string | null; topic: string | null; count: number; organizer: string | null };
}) {
  return (
    <article className="group grad-top-md flex flex-col justify-between border-t border-line py-6 first:border-t-0 first:pt-2 md:rounded-[6px] md:border md:bg-paper md:p-6 md:pt-7 md:shadow-[0_1px_2px_rgba(43,43,46,0.04)] md:transition-shadow md:first:border-t md:first:pt-7 md:hover:shadow-[0_10px_24px_-14px_rgba(43,43,46,0.25)]">
      <div className="flex flex-col gap-2.5">
        {c.topic && (
          <span className="self-start text-[12px] font-semibold tracking-[0.08em] text-link uppercase">{c.topic}</span>
        )}
        <h3 className="font-display text-[22px] leading-[1.22] font-semibold tracking-[-0.01em] text-ink">
          <Link to={`/c/${c.slug}`} className="text-ink no-underline group-hover:underline">
            {c.title}
          </Link>
        </h3>
        {c.summary && <p className="text-[16px] leading-relaxed text-body">{c.summary}</p>}
      </div>
      <div className="mt-4 flex flex-col gap-3 md:mt-5 md:gap-3.5 md:border-t md:border-line/80 md:pt-4">
        <p className="text-[14px] leading-snug text-muted tabular-nums md:min-h-[2.75em]">
          {c.organizer ? `Started by ${c.organizer} · ` : ""}
          <span className="font-medium text-body">{c.count.toLocaleString("en-US")}</span>{" "}
          {c.count === 1 ? "person has" : "people have"} written
        </p>
        <Link to={`/c/${c.slug}`} className={buttonOutline + " self-start md:w-full"}>
          Add your voice
        </Link>
      </div>
    </article>
  );
}
