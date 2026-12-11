/** How a campaign's status reads to its organizer. "archived" is what "End campaign" sets. */
export function campaignStatusLabel(status: "draft" | "published" | "archived" | "disabled"): string {
  if (status === "archived") return "ended";
  if (status === "disabled") return "taken down";
  return status;
}
