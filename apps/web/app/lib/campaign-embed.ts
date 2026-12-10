/**
 * Where a campaign page shows its organizer the embed code (see docs/embed.md).
 * Shared by the server and the browser.
 */

/** "launch": the "Your campaign is live" box right after publishing; "section": the #embed section further down; null: nowhere. */
export function organizerEmbedPlacement(o: { isOrganizer: boolean; joinable: boolean; justPublished: boolean }): "launch" | "section" | null {
  if (!o.isOrganizer || !o.joinable) return null;
  return o.justPublished ? "launch" : "section";
}

/** The extra line in the launch box about Trending: only while the automatic review is still pending. */
export function launchTrendingNote(moderation: string): string | null {
  return moderation === "pending" ? "Once our automatic review approves it, it can appear in Trending as more people write." : null;
}
