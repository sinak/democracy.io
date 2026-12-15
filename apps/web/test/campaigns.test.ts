import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  campaignCount,
  campaignModerationTextFor,
  formValuesFrom,
  createCampaign,
  currentVersion,
  endedByDate,
  getCampaignById,
  isJoinable,
  parseCampaignForm,
  publicLetters,
  setStatus,
  suggestChangeKind,
  updateCampaign,
  validateCampaign,
  versions,
  type CampaignInput,
} from "../app/lib/campaigns.server";
import { freshDb, insertSubmission } from "./helpers/d1";
import { campaignStats, campaignStatsCsv, districtCode } from "../app/lib/campaign-stats.server";
import { formatEnd, utcToZonedInput, zonedToUtc } from "../app/lib/campaign-end";
import { campaignStatusLabel } from "../app/lib/campaign-status";
import { csvCell } from "../app/lib/csv";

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
  nextStepUrl: "",
  nextStepLabel: "",
  endsLocal: "",
  endsTz: "America/New_York",
  endsAt: null,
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

  it("shows public letters without the office greeting", async () => {
    const { id } = await createCampaign(db, user, { ...input, title: "Signed public letters" });
    await insertSubmission(db, {
      campaign_id: id,
      is_public: 1,
      public_signature: "Jo, Illinois",
      moderation_status: "approved",
      message_body: "Dear Senator Durbin,\n\nPlease act.",
    });
    const letters = await publicLetters(db, id);
    expect(letters.map((l) => l.text)).toEqual(["Please act."]);
  });
});

describe("campaign end dates", () => {
  const form = (fields: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };

  it("turns a time in the organizer's zone into UTC, across daylight saving", () => {
    expect(zonedToUtc("2026-12-18T17:00", "America/Chicago")).toBe("2026-12-18T23:00:00.000Z");
    expect(zonedToUtc("2026-07-01T09:30", "America/New_York")).toBe("2026-07-01T13:30:00.000Z");
    expect(zonedToUtc("2026-02-30T09:00", "America/New_York")).toBeNull();
    expect(zonedToUtc("soon", "America/New_York")).toBeNull();
    expect(utcToZonedInput("2026-12-18T23:00:00.000Z", "America/Chicago")).toBe("2026-12-18T17:00");
    expect(formatEnd("2026-12-18T23:00:00.000Z", "America/Chicago", { weekday: false })).toMatch(/^Dec 18(, 2026)? at 5:00 PM CST$/);
  });

  it("reads the form, refusing a zone it doesn't know rather than guessing", () => {
    const a = parseCampaignForm(form({ endsAt: "2026-12-18T17:00", endsTz: "America/Chicago" }));
    expect([a.endsAt, a.endsTz]).toEqual(["2026-12-18T23:00:00.000Z", "America/Chicago"]);
    const b = parseCampaignForm(form({ endsAt: "2026-12-18T17:00", endsTz: "Mars/Olympus" }));
    expect(b.endsAt).toBeNull();
    expect(validateCampaign(b, { publishing: true })).toContain("Check the end date and time.");
    expect(parseCampaignForm(form({ endsAt: "2026-12-18T17:00" })).endsAt).toBe("2026-12-18T22:00:00.000Z");
    expect(parseCampaignForm(form({ endsAt: "" })).endsAt).toBeNull();
  });

  it("leaves a saved end time alone in the database when the form didn't touch it", async () => {
    const { id } = await createCampaign(db, user, { ...input, title: "Two tabs campaign" });
    let c = (await getCampaignById(db, id))!;
    await updateCampaign(db, c, { ...input, title: "Two tabs campaign", endsLocal: "2026-12-18T17:00", endsTz: "America/Chicago", endsAt: "2026-12-18T23:00:00.000Z" }, "minor");
    // A tab opened before the deadline was set saves with the old (empty) fields.
    await updateCampaign(db, c, { ...input, title: "Two tabs campaign, renamed", endsLocal: "", endsTz: "America/Denver", endsAt: null, endsUntouched: true }, "minor");
    c = (await getCampaignById(db, id))!;
    expect([c.title, c.ends_at, c.ends_tz]).toEqual(["Two tabs campaign, renamed", "2026-12-18T23:00:00.000Z", "America/Chicago"]);
  });

  it("keeps a saved end time when the form's end fields come back untouched", () => {
    // A second tab opened before the deadline was set, or a page from before end times existed.
    expect(parseCampaignForm(form({ endsAt: "", endsTz: "America/Chicago", endsWas: "|" })).endsUntouched).toBe(true);
    expect(parseCampaignForm(form({ title: "No end fields" })).endsUntouched).toBe(true);
    // Removing or changing it on purpose is a change.
    expect(parseCampaignForm(form({ endsAt: "", endsTz: "America/Chicago", endsWas: "2026-12-18T17:00|America/Chicago" })).endsUntouched).toBe(false);
    expect(parseCampaignForm(form({ endsAt: "2026-12-18T17:00", endsTz: "America/Denver", endsWas: "2026-12-18T17:00|America/Chicago" })).endsUntouched).toBe(false);
  });

  it("refuses a new end time in the past, but lets an ended campaign be edited", () => {
    const now = Date.parse("2026-12-15T00:00:00Z");
    const past = { ...input, endsLocal: "2026-12-01T09:00", endsAt: "2026-12-01T14:00:00.000Z" };
    expect(validateCampaign(past, { publishing: true, now })).toContain("Pick an end time in the future, or leave it empty.");
    expect(validateCampaign(past, { publishing: true, now, previousEndsAt: past.endsAt })).toEqual([]);
    expect(validateCampaign({ ...input, endsLocal: "2026-13-01T09:00", endsAt: null }, { publishing: true, now })).toContain("Check the end date and time.");
    expect(validateCampaign({ ...input, endsLocal: "2030-01-01T09:00", endsAt: "2030-01-01T14:00:00.000Z" }, { publishing: true, now })).toContain(
      "Pick an end time within the next two years.",
    );
  });

  it("stops taking letters once the end time passes", async () => {
    const endsAt = "2026-12-18T23:00:00.000Z";
    const { id } = await createCampaign(db, user, { ...input, title: "Ends before the markup", endsLocal: "2026-12-18T17:00", endsTz: "America/Chicago", endsAt });
    let c = (await getCampaignById(db, id))!;
    expect([c.ends_at, c.ends_tz]).toEqual([endsAt, "America/Chicago"]);
    await setStatus(db, c, "published");
    c = (await getCampaignById(db, id))!;
    const before = Date.parse("2026-12-18T22:59:00Z");
    const after = Date.parse("2026-12-18T23:00:00Z");
    expect(isJoinable(c, before)).toBe(true);
    expect(isJoinable(c, after)).toBe(false);
    expect(endedByDate(c, after)).toBe(true);
    expect(campaignStatusLabel(c.status, "2000-01-01T00:00:00.000Z")).toBe("ended");
    // Removing the end date opens it again.
    await updateCampaign(db, c, { ...input, title: "Ends before the markup" }, "minor");
    c = (await getCampaignById(db, id))!;
    expect(c.ends_at).toBeNull();
    expect(isJoinable(c, after)).toBe(true);
  });
});

describe("campaign results", () => {
  const NOW = Date.parse("2026-12-04T18:00:00Z");
  const seed = async (title: string) => {
    const { id } = await createCampaign(db, user, { ...input, title, endsTz: "America/Chicago" });
    const send = (batch: string, at: string, state: string, district: string, offices: Array<[string, string, string?]>) =>
      Promise.all(
        offices.map(([bioguide, name, status]) =>
          insertSubmission(db, {
            campaign_id: id,
            batch_id: `${title}-${batch}`,
            submitted_at: at,
            state_abbreviation: state,
            district,
            bioguide_id: bioguide,
            recipient_name: name,
            delivery_status: status ?? "success",
            // Private values the results must never carry.
            message_body: "Dear Senator Durbin,\n\nPlease act, from Jo Rivera.",
            subject: "A private subject",
            public_signature: "Jo R., Secretville",
            request_ip_hash: "iphash-secret",
          }),
        ),
      );
    return { id, send };
  };

  it("counts sends and letters by day, state and district, without anything private", async () => {
    const { id, send } = await seed("Results campaign");
    // Two sends from IL-8 (one at 11 PM Central on Dec 1, which is Dec 2 in UTC), one from OH-AL.
    await send("a", "2026-12-02T05:00:00.000Z", "IL", "8", [["K000391", "Rep. Raja Krishnamoorthi"], ["D000563", "Sen. Dick Durbin"], ["D000622", "Sen. Tammy Duckworth", "queued"]]);
    await send("b", "2026-12-03T15:00:00.000Z", "IL", "8", [["K000391", "Rep. Raja Krishnamoorthi"], ["D000563", "Sen. Dick Durbin", "error"]]);
    await send("c", "2026-12-03T16:00:00.000Z", "OH", "0", [["X000001", "Rep. Some One"]]);
    const s = await campaignStats(db, { id, ends_at: null, ends_tz: "America/Chicago" }, { now: NOW });
    expect([s.sends, s.delivered, s.onTheWay, s.failed]).toEqual([3, 4, 1, 1]);
    expect(s.grain).toBe("day");
    expect(s.periods.map((d) => [d.start, d.sends, d.current])).toEqual([
      ["2026-12-01", 1, false],
      ["2026-12-02", 0, false],
      ["2026-12-03", 2, false],
      ["2026-12-04", 0, true],
    ]);
    expect(s.states).toEqual([
      { state: "IL", name: "Illinois", sends: 2, senateLetters: 2 },
      { state: "OH", name: "Ohio", sends: 1, senateLetters: 0 },
    ]);
    expect(s.districts).toEqual([
      { district: "IL-8", representative: "Rep. Raja Krishnamoorthi", sends: 2, houseLetters: 2 },
      { district: "OH-AL", representative: "Rep. Some One", sends: 1, houseLetters: 1 },
    ]);
    expect(JSON.stringify(s)).not.toMatch(/Rivera|private subject|Secretville|iphash/);
    expect(districtCode("CA", "07")).toBe("CA-7");
  });

  it("counts a send whose letters all failed only as failed letters, and an unsolved CAPTCHA as failed after a day", async () => {
    const { id, send } = await seed("Failures campaign");
    await send("a", "2026-12-03T15:00:00.000Z", "IL", "8", [["K000391", "Rep. Raja Krishnamoorthi", "error"]]);
    await send("b", "2026-12-01T15:00:00.000Z", "IL", "8", [["D000563", "Sen. Dick Durbin", "captcha_needed"]]);
    await send("c", "2026-12-04T15:00:00.000Z", "IL", "8", [["D000622", "Sen. Tammy Duckworth", "captcha_needed"]]);
    const s = await campaignStats(db, { id, ends_at: null, ends_tz: "America/Chicago" }, { now: NOW });
    expect([s.sends, s.delivered, s.onTheWay, s.failed]).toEqual([1, 0, 1, 2]);
    expect(s.periods.reduce((n, p) => n + p.sends, 0)).toBe(1);
    // The representative's name still shows, from the letter that failed.
    expect(s.districts).toEqual([{ district: "IL-8", representative: "Rep. Raja Krishnamoorthi", sends: 1, houseLetters: 0 }]);
  });

  it("leaves out House districts when no letter went to a House office, and names both members of a seat that changed hands", async () => {
    const senateOnly = await seed("Senate only campaign");
    await senateOnly.send("a", "2026-12-03T15:00:00.000Z", "IL", "8", [["D000563", "Sen. Dick Durbin"]]);
    const a = await campaignStats(db, { id: senateOnly.id, ends_at: null, ends_tz: "America/Chicago" }, { now: NOW });
    expect([a.districts, a.senate, a.states.length]).toEqual([[], true, 1]);

    const turnover = await seed("Turnover campaign");
    await turnover.send("a", "2026-12-01T15:00:00.000Z", "IL", "8", [["K000391", "Rep. Old Member"]]);
    await turnover.send("b", "2026-12-03T15:00:00.000Z", "IL", "8", [["N000001", "Rep. New Member"]]);
    const b = await campaignStats(db, { id: turnover.id, ends_at: null, ends_tz: "America/Chicago" }, { now: NOW });
    expect(b.districts).toEqual([{ district: "IL-8", representative: "Rep. New Member and Rep. Old Member", sends: 2, houseLetters: 2 }]);
    expect(b.senate).toBe(false);
  });

  it("counts the public total the same way as the results page", async () => {
    const { id, send } = await seed("Matching counts campaign");
    const recent = new Date(Date.now() - 3600_000).toISOString();
    const old = new Date(Date.now() - 3 * 86400_000).toISOString();
    await send("a", recent, "IL", "8", [["K000391", "Rep. Raja Krishnamoorthi"]]);
    await send("b", old, "IL", "8", [["D000563", "Sen. Dick Durbin", "captcha_needed"]]);
    await send("c", recent, "IL", "8", [["D000622", "Sen. Tammy Duckworth", "captcha_needed"]]);
    const s = await campaignStats(db, { id, ends_at: null, ends_tz: "America/Chicago" });
    expect((await campaignCount(db, id)).people).toBe(s.sends);
    expect(s.sends).toBe(2);
  });

  it("groups a long campaign by week, ending where the campaign ended", async () => {
    const { id, send } = await seed("Long campaign");
    await send("a", "2026-01-05T15:00:00.000Z", "IL", "8", [["K000391", "Rep. Raja Krishnamoorthi"]]);
    await send("b", "2026-06-10T15:00:00.000Z", "IL", "8", [["K000391", "Rep. Raja Krishnamoorthi"]]);
    const s = await campaignStats(db, { id, status: "archived", archived_at: "2026-06-12T00:00:00.000Z", ends_at: null, ends_tz: "America/Chicago" }, { now: NOW });
    expect(s.grain).toBe("week");
    expect(s.periods[0]).toMatchObject({ start: "2026-01-05", sends: 1, label: "Week of Jan 5, 2026" });
    expect(s.periods.at(-1)).toMatchObject({ start: "2026-06-08", sends: 1, current: false });
  });

  it("keeps CSV cells from running as spreadsheet formulas", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("  =1+1")).toBe("'  =1+1");
    expect(csvCell("|cmd")).toBe("'|cmd");
    expect(csvCell('Rep. "Al", Jr.')).toBe('"Rep. ""Al"", Jr."');
    expect(csvCell(12)).toBe("12");
  });
});

describe("campaign fields and next steps", () => {
  it("names unsupported office fields in either field, including drafts", () => {
    for (const bad of [{ subject: "[REP_NAME]" }, { letter: "[REP_NAME], act." }]) {
      expect(validateCampaign({ ...input, ...bad }, { publishing: false }).join()).toMatch(/REP_NAME.*MEMBER.*FULL_NAME.*STATE/);
    }
    expect(validateCampaign({ ...input, subject: "[member]!", letter: letter + "\n[Your Name]\n[City, State]" }, { publishing: true })).toEqual([]);
  });

  it("requires a short HTTPS link without credentials or a loop back to the flow", () => {
    for (const nextStepUrl of [
      "javascript:alert(1)", "data:text/html,hello", "http://example.org", "//example.org", "https://user:pass@example.org",
      "https://example.org@evil.test", "https://democracy.io/write?c=x", "https://www.democracy.io./sent/#x",
      "https://staging.democracy.io/%73ent", "https://example.org/" + "x".repeat(300),
    ]) {
      expect(validateCampaign({ ...input, nextStepUrl }, { publishing: true })).toHaveLength(1);
    }
    expect(validateCampaign({ ...input, nextStepLabel: "a".repeat(51) }, { publishing: false })).toHaveLength(1);
    expect(validateCampaign({ ...input, nextStepUrl: "https://example.org/write?topic=x" }, { publishing: true })).toEqual([]);
  });

  it("round-trips next steps and rechecks moderation after changes", async () => {
    const nextStepUrl = "https://example.org/more";
    const form = new FormData();
    form.set("nextStepUrl", nextStepUrl);
    form.set("nextStepLabel", "Get involved");
    const parsed = parseCampaignForm(form);
    expect(parsed).toMatchObject({ nextStepUrl, nextStepLabel: "Get involved" });
    const values = { ...input, title: "Follow the issue", nextStepUrl, nextStepLabel: "Get involved" };
    const { id } = await createCampaign(db, user, values);
    const c = (await getCampaignById(db, id))!;
    expect(formValuesFrom(c, null)).toMatchObject({ nextStepUrl, nextStepLabel: "Get involved" });
    await setStatus(db, c, "published");
    await db.prepare("UPDATE campaigns SET moderation_status='approved' WHERE id=?").bind(id).run();
    await updateCampaign(db, c, { ...values, nextStepLabel: "Volunteer" }, "minor");
    expect(await campaignModerationTextFor(db, id)).toContain("Volunteer https://example.org/more");
    expect((await getCampaignById(db, id))!.moderation_status).toBe("pending");
  });
});

it("reports personalization per counted batch in results and CSV, including holds and recent CAPTCHAs", async () => {
  const { id } = await createCampaign(db, user, { ...input, title: "Personalization results" });
  const add = (batch_id: string, personalization: string | null, delivery_status = "success", day = "04") =>
    insertSubmission(db, { campaign_id: id, batch_id, personalization, delivery_status, submitted_at: `2026-12-${day}T12:00:00.000Z`, message_body: "Private story" });
  await add("multi", "written");
  await add("multi", "written", "queued");
  await add("older", null);
  await add("recent", "added", "captcha_needed");
  await add("expired", "added", "captcha_needed", "01");
  await add("failed", "written", "error");
  await add("edited", "changed");
  const held = await add("held", "changed", "error");
  await db.prepare("INSERT INTO held_letters(submission_id,bioguide_id,payload,next_try_at,created_at,expires_at) VALUES (?, 'A', '', '', '', '')").bind(held).run();
  const stats = await campaignStats(db, { id, ends_at: null, ends_tz: null }, { now: Date.parse("2026-12-04T18:00:00Z") });
  expect(stats.sends).toBe(5);
  expect(stats.personalization).toEqual({ written: 1, edited: 3, added: 1, changed: 2, unrecorded: 1 });
  const csv = campaignStatsCsv(stats);
  expect(csv).toContain("Sent as written,1\r\nEdited,3\r\nEdited - added own words,1\r\nEdited - changed campaign text or subject,2\r\nNot recorded,1");
  expect(csv).not.toContain("Private story");
});
