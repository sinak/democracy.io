import { Link } from "react-router";
import { CopyCode } from "./copy-code";
import { DEFAULT_EMBED, campaignEmbedTitle, embedSnippet } from "~/lib/embed";

/**
 * For a campaign's organizer: the code that puts the campaign's send form on
 * their own website, ready to copy, with a link to the builder for colors.
 */
export function CampaignEmbed({ site, slug, title, headingLevel = 2, rows = 7 }: { site: string; slug: string; title: string; headingLevel?: 2 | 3; rows?: number }) {
  const code = embedSnippet(site, DEFAULT_EMBED, { c: slug }, campaignEmbedTitle(title));
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    <div className="flex flex-col gap-3">
      <H id="embed-h" className="font-display text-[22px] leading-tight font-semibold">
        Put this campaign on your website
      </H>
      <p className="text-[15px] leading-relaxed text-body">
        Paste this code into your website where the form should go. Visitors enter their address and send your letter to their own legislators without
        leaving your page, and every letter counts toward this campaign.
      </p>
      <CopyCode code={code} label="Embed code for this campaign" rows={rows} />
      <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[14.5px] leading-relaxed text-body">
        <li>
          In your site builder, choose the block that accepts HTML code and paste it there: <strong className="font-semibold text-ink">Custom HTML</strong>{" "}
          on WordPress, <strong className="font-semibold text-ink">Code</strong> on Squarespace, <strong className="font-semibold text-ink">Embed Code</strong>{" "}
          on Wix. (A block that only takes a link won't work.) If your site removes the form, add a button that links to your campaign page instead.
        </li>
        <li>
          <Link to={`/embed-code?c=${encodeURIComponent(slug)}`} className="font-semibold underline">
            Preview the form and match your site's colors and font
          </Link>
          .
        </li>
        <li>
          The form ends with a "Powered by Democracy.io" line. It's part of the code above, so there's nothing extra to copy; please keep it visible (
          <Link to="/terms#embedding" className="underline">embedding terms</Link>).
        </li>
      </ul>
    </div>
  );
}
