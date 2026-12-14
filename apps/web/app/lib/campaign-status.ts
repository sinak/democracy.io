import { hasEnded } from "./campaign-end";

/** How a campaign's status reads to its organizer. "archived" is what "End campaign" sets; a passed end time reads the same. */
export function campaignStatusLabel(status: "draft" | "published" | "archived" | "disabled", endsAt?: string | null): string {
  if (status === "archived") return "ended";
  if (status === "disabled") return "taken down";
  if (status === "published" && hasEnded(endsAt)) return "ended";
  return status;
}
