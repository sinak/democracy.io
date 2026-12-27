import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SITE_CARDS,
  reportImageLine,
  campaignImagePath,
  ogVersion,
  campaignHasImage,
  possessive,
  roundedCount,
  siteImagePath,
  stateImageLine,
  socialMeta,
  siteOrigin,
} from "../app/lib/og/meta";
import { legislatorCardText } from "../app/lib/legislator-page";
import { publicOrganizer } from "../app/lib/campaigns.server";
import { freshDb } from "./helpers/d1";
import type { Legislator } from "@dio/core";

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(() => dispose());

const tag = (tags: ReturnType<typeof socialMeta>, key: string) =>
  (tags.find((t) => "property" in t && t.property === key) ?? tags.find((t) => "name" in t && t.name === key)) as { content: string } | undefined;

describe("link preview tags", () => {
  it("sends complete OpenGraph and large-image Twitter tags with absolute URLs", () => {
    const tags = socialMeta({ origin: "https://democracy.io", path: "/c/bees", title: "Save the bees", description: "Write now." });
    expect(tag(tags, "og:site_name")?.content).toBe("Democracy.io");
    expect(tag(tags, "og:url")?.content).toBe("https://democracy.io/c/bees");
    expect(tag(tags, "og:image")?.content).toMatch(/^https:\/\/democracy\.io\/og\/site\/home\.png\?v=[a-z0-9]+$/);
    expect(tag(tags, "og:image:width")?.content).toBe("1200");
    expect(tag(tags, "og:image:height")?.content).toBe("630");
    expect(tag(tags, "twitter:card")?.content).toBe("summary_large_image");
    expect(tag(tags, "og:image:alt")?.content).toBe("Save the bees");
  });

  it("uses this deployment's address, falling back to production", () => {
    expect(siteOrigin([{ id: "root", loaderData: { site: "https://staging.democracy.io" } }])).toBe("https://staging.democracy.io");
    expect(siteOrigin([undefined, { id: "routes/home" }])).toBe("https://democracy.io");
  });

  it("changes an image's URL only when what it shows changes", () => {
    const c = { slug: "bees", title: "Save the bees", summary: null, topic: "Agriculture", organizer: null, people: 1234, goal: null, status: "published" };
    expect(campaignImagePath(c)).toBe(campaignImagePath({ ...c, people: 1299 }));
    expect(campaignImagePath(c)).not.toBe(campaignImagePath({ ...c, people: 1300 }));
    expect(campaignImagePath(c)).not.toBe(campaignImagePath({ ...c, title: "Save the wasps" }));
    expect(campaignImagePath(c)).not.toBe(campaignImagePath({ ...c, status: "archived" }));
    // A goal only matters once a count (and so the bar) shows.
    expect(campaignImagePath({ ...c, people: 5 })).toBe(campaignImagePath({ ...c, people: 5, goal: 100 }));
    expect(ogVersion("a", "bc")).not.toBe(ogVersion("ab", "c"));
    expect(siteImagePath("home")).toMatch(/^\/og\/site\/home\.png\?v=/);
    expect(Object.keys(SITE_CARDS)).toContain("campaigns");
  });

  it("rounds counts down and hides small ones", () => {
    expect([0, 4, 9, 10, 57, 99, 100, 1234, 98765].map(roundedCount)).toEqual([0, 0, 0, 10, 50, 90, 100, 1200, 98000]);
  });

  it("gives only approved, public campaigns their own image", () => {
    expect(campaignHasImage({ status: "published", moderation: "approved" })).toBe(true);
    expect(campaignHasImage({ status: "archived", moderation: "approved" })).toBe(true);
    expect(campaignHasImage({ status: "published", moderation: "pending" })).toBe(false);
    expect(campaignHasImage({ status: "published", moderation: "limited" })).toBe(false);
    expect(campaignHasImage({ status: "draft", moderation: "approved" })).toBe(false);
  });

  it("describes a state's seats as they are now", () => {
    expect(stateImageLine({}, 2, 52)).toBe("2 senators and 52 representatives, with phone numbers, offices and a contact form.");
    expect(stateImageLine({}, 1, 1)).toBe("1 senator and 1 representative, with phone numbers, offices and a contact form.");
    expect(stateImageLine({}, 2, 0)).toBe("2 senators, with phone numbers, offices and a contact form.");
    expect(possessive("Northern Mariana Islands")).toBe("Northern Mariana Islands'");
    expect(possessive("Ohio")).toBe("Ohio's");
  });

  it("writes the legislator card text", () => {
    const l: Legislator = {
      bioguideId: "K000397",
      title: "Rep",
      chamber: "house",
      firstName: "Young",
      lastName: "Kim",
      fullName: "Young Kim",
      party: "Republican",
      state: "CA",
      district: 40,
      slug: "young-kim",
      servingSince: "2021-01-03",
      termEnd: "2027-01-03",
    };
    expect(legislatorCardText(l)).toEqual({
      name: "Young Kim",
      role: "U.S. Representative · California's 40th district",
      detail: "Republican · In office since 2021",
      cta: "Write to Rep. Kim",
      initials: "YK",
    });
  });
});

describe("campaign organizer credit", () => {
  it("credits the organization, else a profile that shows its campaigns", async () => {
    expect(await publicOrganizer(db, { organization_name: "Bee Friends", organization_url: "https://bees.example", organizer_user_id: "nobody" })).toEqual({
      name: "Bee Friends",
      href: "https://bees.example",
      reviewed: true,
    });
    await db.prepare("INSERT INTO users (id, email) VALUES ('og-u1', 'og1@example.com'), ('og-u2', 'og2@example.com')").run();
    await db
      .prepare(
        "INSERT INTO profiles (user_id, handle, display_name, visibility, show_campaigns, moderation_status) VALUES ('og-u1', 'pat', 'Pat', 'public', 0, 'approved'), ('og-u2', 'sam', 'Sam', 'private', 1, 'approved')",
      )
      .run();
    expect(await publicOrganizer(db, { organization_name: null, organization_url: null, organizer_user_id: "og-u1" })).toEqual({ name: "Pat", href: "/u/pat", reviewed: true });
    expect(await publicOrganizer(db, { organization_name: null, organization_url: null, organizer_user_id: "og-u2" })).toBeNull();
  });
});

it("uses only a complete short dek on a monthly share card", () => {
  const short = "A".repeat(115);
  expect(reportImageLine(short)).toBe(short);
  expect(reportImageLine(short + ".")).toBe("What people wrote to Congress through Democracy.io");
});
