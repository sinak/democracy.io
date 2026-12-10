import { describe, expect, it } from "vitest";
import { launchTrendingNote, organizerEmbedPlacement } from "../app/lib/campaign-embed";
import { isJoinable } from "../app/lib/campaigns.server";

describe("organizerEmbedPlacement", () => {
  it("shows organizers the launch box right after publishing, then the #embed section", () => {
    expect(organizerEmbedPlacement({ isOrganizer: true, joinable: true, justPublished: true })).toBe("launch");
    expect(organizerEmbedPlacement({ isOrganizer: true, joinable: true, justPublished: false })).toBe("section");
  });

  it("shows no embed code to visitors or for campaigns that can't take letters", () => {
    expect(organizerEmbedPlacement({ isOrganizer: false, joinable: true, justPublished: true })).toBeNull();
    expect(organizerEmbedPlacement({ isOrganizer: false, joinable: true, justPublished: false })).toBeNull();
    for (const c of [
      { status: "draft", moderation_status: "pending" },
      { status: "archived", moderation_status: "approved" },
      { status: "disabled", moderation_status: "approved" },
      { status: "published", moderation_status: "blocked" },
    ]) {
      expect(organizerEmbedPlacement({ isOrganizer: true, joinable: isJoinable(c), justPublished: true })).toBeNull();
    }
    expect(isJoinable({ status: "published", moderation_status: "limited" })).toBe(true);
  });
});

describe("launchTrendingNote", () => {
  it("mentions Trending only while the review is pending", () => {
    expect(launchTrendingNote("pending")).toMatch(/Trending/);
    expect(launchTrendingNote("approved")).toBeNull();
    // Limited campaigns are kept out of Trending: never promise it.
    expect(launchTrendingNote("limited")).toBeNull();
  });
});
