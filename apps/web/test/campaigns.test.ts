import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  campaignCount,
  createCampaign,
  currentVersion,
  getCampaignById,
  publicLetters,
  setStatus,
  suggestChangeKind,
  updateCampaign,
  validateCampaign,
  versions,
  type CampaignInput,
} from "../app/lib/campaigns.server";
import { freshDb, insertSubmission } from "./helpers/d1";

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(() => dispose());

const user = { id: "u1", email: "org@example.com" };
const letter = "Our public schools have one counselor for every 500 students. Please fund the school counselor grant program in the next budget.";
const input: CampaignInput = {
  title: "Fund school counselors",
  summary: "",
  body: "Counselor shortages hurt kids.",
  subject: "Fund school counselors",
  letter,
  issueId: "pa-education",
  recipients: "all",
  goal: 500,
  allowStories: true,
  showPublicLetters: true,
  askForUpdates: false,
  organizationName: "",
  organizationUrl: "",
};

describe("campaigns", () => {
  it("validates before publishing and lets drafts be incomplete", () => {
    expect(validateCampaign({ ...input, letter: "", body: "", issueId: null }, { publishing: false })).toEqual([]);
    expect(validateCampaign({ ...input, letter: "short", issueId: null }, { publishing: true })).toEqual([
      "Write the letter (at least a few sentences) before publishing.",
      "Pick a topic.",
    ]);
    expect(validateCampaign({ ...input, organizationUrl: "javascript:alert(1)" }, { publishing: false })).toContain("Organization website must start with https://");
  });

  it("gives each campaign a unique slug", async () => {
    const a = await createCampaign(db, user, input);
    const b = await createCampaign(db, user, input);
    expect(a.slug).toBe("fund-school-counselors");
    expect(b.slug).toMatch(/^fund-school-counselors-[a-z0-9]{4}$/);
  });

  it("edits drafts in place, and versions major edits after publishing", async () => {
    const { id } = await createCampaign(db, user, { ...input, title: "Versioned campaign" });
    let c = (await getCampaignById(db, id))!;
    const v1 = (await currentVersion(db, c))!;

    // Draft: even a full rewrite keeps version 1.
    await updateCampaign(db, c, { ...input, title: "Versioned campaign", letter: "Completely different words here now." }, "major");
    expect((await versions(db, id)).length).toBe(1);

    await setStatus(db, c, "published");
    c = (await getCampaignById(db, id))!;
    expect(c.first_published_at).not.toBeNull();

    // Minor edit after publishing: same version, same CWC campaign ID.
    await updateCampaign(db, c, { ...input, title: "Versioned campaign", letter: "Completely different words here now!" }, "minor");
    let cur = (await currentVersion(db, (await getCampaignById(db, id))!))!;
    expect(cur.id).toBe(v1.id);
    expect(cur.cwc_campaign_uuid).toBe(v1.cwc_campaign_uuid);
    expect(cur.letter_text).toBe("Completely different words here now!");

    // Major edit: new version with a new CWC campaign ID; the page keeps its counts.
    await insertSubmission(db, { campaign_id: id, letter_version_id: v1.id, batch_id: "b1" });
    c = (await getCampaignById(db, id))!;
    const r = await updateCampaign(db, c, { ...input, title: "Versioned campaign", letter }, "major");
    expect(r.newVersion).toBe(true);
    cur = (await currentVersion(db, (await getCampaignById(db, id))!))!;
    expect(cur.version_number).toBe(2);
    expect(cur.cwc_campaign_uuid).not.toBe(v1.cwc_campaign_uuid);
    await insertSubmission(db, { campaign_id: id, letter_version_id: cur.id, batch_id: "b2" });
    await insertSubmission(db, { campaign_id: id, letter_version_id: cur.id, batch_id: "b2" });
    expect(await campaignCount(db, id)).toEqual({ letters: 3, people: 2 });
    // Changing published text sends it back to moderation.
    expect((await getCampaignById(db, id))!.moderation_status).toBe("pending");
  });

  it("suggests a new version when the letter changes a lot", () => {
    expect(suggestChangeKind(letter, letter.replace("500", "five hundred"), "S", "S")).toBe("minor");
    expect(suggestChangeKind(letter, "Please cut funding for school counselors.", "S", "S")).toBe("major");
  });

  it("shows only opted-in, approved public letters, once per sender", async () => {
    const { id } = await createCampaign(db, user, { ...input, title: "Public letters test" });
    const sig = { campaign_id: id, is_public: 1, public_signature: "Jo, Ohio" };
    await insertSubmission(db, { ...sig, batch_id: "p1", moderation_status: "approved", message_body: "Dear Senator Brown,\n\nMy story." });
    await insertSubmission(db, { ...sig, batch_id: "p1", moderation_status: "approved", message_body: "Dear Senator Moreno,\n\nMy story." });
    await insertSubmission(db, { ...sig, batch_id: "p2", moderation_status: "pending" });
    await insertSubmission(db, { ...sig, batch_id: "p3", moderation_status: "blocked" });
    await insertSubmission(db, { campaign_id: id, batch_id: "p4", is_public: 0, moderation_status: "approved" });
    const letters = await publicLetters(db, id);
    expect(letters.map((l) => [l.signature, l.text])).toEqual([["Jo, Ohio", "My story."]]);
  });
});
