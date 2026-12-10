import { Link } from "react-router";
import { CopyCode } from "./copy-code";
import { DEFAULT_EMBED, campaignEmbedTitle, embedSnippet } from "~/lib/embed";

/**
 * For a campaign's organizer: the code that puts the campaign's send form on
 * their own website, ready to copy, with a link to the builder for colors.
 */
export function CampaignEmbed({ site, slug, title, headingLevel = 2 }: { site: string; slug: string; title: string; headingLevel?: 2 | 3 }) {
  const code = embedSnippet(site, DEFAULT_EMBED, { c: slug }, campaignEmbedTitle(title));
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    <div className="flex flex-col gap-3">
      <H id="embed-h" className="font-display text-[22px] leading-tight font-semibold">
        Put this campaign on your website
      </H>
      <p className="text-[15px] leading-relaxed text-body">
        Paste this code into your site where the form should go. Visitors enter their address and send your letter to their own legislators without
        leaving your page, and every letter counts toward this campaign. On WordPress, Squarespace, Wix and most other site builders, add an HTML or
        embed block and paste it there.
      </p>
      <CopyCode code={code} label="Embed code for this campaign" rows={7} />
      <p className="text-[14.5px] leading-relaxed text-muted">
        <Link to={`/embed-code?c=${encodeURIComponent(slug)}`} className="font-semibold">
          Match your site's colors and font, and preview the form
        </Link>
        . Please keep the "Powered by Democracy.io" line under the form (see the <Link to="/terms#embedding">embedding terms</Link>).
      </p>
    </div>
  );
}
