import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { freshDb } from "./helpers/d1";
import { liveCounts, reportCsv, reportStats } from "../app/lib/report-stats.server";
import { changePublication, draftReport, getReport, readReport, saveReport } from "../app/lib/reports.server";
import { writeStory } from "../app/lib/report-story.server";

vi.mock("cloudflare:workers", () => ({ env: {} }));

let db: D1Database;
let dispose: () => Promise<void>;
const month = "2027-02";
const now = new Date("2027-03-01");
const pasted = "Please protect the wetlands near our rivers by expanding the grant program for local restoration projects and making the current budget permanent for future generations.";
const short = "Please support the new budget for rural schools";
beforeAll(async () => {
  ({ db, dispose } = await freshDb());
});
afterAll(() => dispose());
beforeEach(async () => {
  await db.batch(["monthly_reports", "message_submissions", "campaigns", "letter_asks", "asks"].map(t => db.prepare("DELETE FROM " + t)));
});

let batch = 0;
async function send(n: number, body: string, campaign: string | null = null, area = "pa-health", day = "2027-02-10") {
  await db.prepare(`WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<?1)
    INSERT INTO message_submissions(id,batch_id,issue_id,submitted_at,endpoint,bioguide_id,subject,message_body,
      subject_length,message_length,delivery_status,state_abbreviation,campaign_id,personalization)
    SELECT ?2||n, ?2||n, ?3, ?4, 'test','test','Sample', ?5,6,length(?5),'queued','OR',?6,'written' FROM nums`)
    .bind(n, "private-batch-" + ++batch + "-", area, day, body, campaign).run();
}

it("separates campaign pages even with rewritten or missing text and hides the combined total", async () => {
  await send(5, "Entirely rewritten", "page");
  await send(1, "", "page");
  await send(3, "");
  await send(4, "No war with Iran");
  const s = await reportStats(db, month);
  expect(s.total).toBeNull();
  expect(s.campaign.total).toBe(5);
  expect(s.written.total).toBeNull();
  expect(s.hasUnknown).toBe(true);
  expect(await liveCounts(db, month)).toMatchObject({ written: 4, campaign: 6, unknown: 3, campaigns: [{ letters: 6 }] });
});

it("keeps seven words personal and requires five exact matches for eight words across topics", async () => {
  await send(50, "Please support the new budget for schools");
  await send(4, short);
  expect(await liveCounts(db, month)).toMatchObject({ written: 54, campaign: 0 });
  await send(1, short, null, "pa-energy");
  expect(await liveCounts(db, month)).toMatchObject({ written: 50, campaign: 5 });
  const s = await reportStats(db, month);
  expect(s.campaign.topics).toEqual([]);
  expect(s.written.topics[0]).toMatchObject({ name: "Health", letters: 50, share: 100 });
  expect(s.total).toBe(55);
});

it("uses exactly fourteen earlier days as evidence only", async () => {
  await send(2, short);
  await send(2, short, null, "pa-energy", "2027-01-31");
  await send(1, short, null, "pa-energy", "2027-01-17T23:59:59Z");
  expect(await liveCounts(db, month)).toMatchObject({ written: 2, campaign: 0 });
  await send(1, short, null, "pa-energy", "2027-01-18");
  expect(await liveCounts(db, month)).toMatchObject({ written: 0, campaign: 2 });
});

it("keeps stock openings, quoted summaries and closings from joining distinct letters", async () => {
  const opening = "Dear Senator,\nI am writing to ask you to consider the following request.";
  const closing = "Thank you for taking the time to consider my views today.";
  await send(20, opening + " " + pasted + " " + closing);
  await send(5, opening + " " + pasted.replace("permanent", "stable") + " " + closing);
  await send(24, opening + " Please renew the grant for schools to replace worn books and computers so that our students can have the tools they need in their classrooms. " + closing);
  for (let i = 0; i < 6; i++) {
    const personal = Array.from({ length: 60 }, (_, j) => "detail" + i + "part" + j).join(" ");
    await send(1, [opening, personal, "The bill authorizes funds for schools to spend on computers and books.", closing].join(" "));
  }
  const stats = await reportStats(db, month);
  expect(stats.written.total).toBe(5);
  expect(stats.campaign.total).toBe(50);
  expect(stats.campaign.campaigns).toEqual([{ kind: "Copied letter", letters: 25, name: "Health", area: "Health" }]);
  expect((await liveCounts(db, month)).campaigns.map(c => c.letters)).toEqual([25, 24]);
});

it("keeps a pasted copy with its page, rechecks approval at read time and never sends page metadata to the model", async () => {
  await db.prepare(`INSERT INTO campaigns(id, organizer_user_id, organizer_email, title, slug, organization_name, status, moderation_status)
    VALUES ('private-id','fixture','example@example.invalid','Secret Wetlands Drive','secret-drive','Secret Alliance','published','pending')`).run();
  await send(23, pasted, "private-id");
  await send(1, "I rewrote this", "private-id");
  await send(3, pasted);
  await send(26, "No war with Iran");
  await db.prepare("INSERT INTO asks(id,policy_area_id,label) VALUES ('a','pa-health','Restore wetlands funding')").run();
  await db.prepare(`INSERT INTO letter_asks(batch_id,ask_id,outcome) SELECT batch_id,'a','ask' FROM message_submissions WHERE campaign_id IS NOT NULL`).run();
  const calls: string[] = [];
  const cfg = { apiKey: "fake", strongModel: "test", baseUrl: "https://example.invalid" };
  const fetchImpl = async (_: unknown, opts?: RequestInit) => {
    calls.push(String(opts!.body));
    return new Response(null, { status: 503 });
  };
  await draftReport(db, month, cfg, { now, fetchImpl });
  const r = (await getReport(db, month, true))!;
  expect(r.stats.campaign.campaigns).toEqual([{ name: "Restore wetlands funding", kind: "Democracy.io campaign", area: "Health", letters: 25, campaignId: "private-id" }]);
  expect(JSON.stringify(r.stats)).not.toMatch(/Secret|secret-drive|private-batch|\b2[67]\b|rivers/);
  expect(reportCsv(r.stats)).toBe("topic,type,group,state,letters\r\nHealth,policy area,written,OR,25\r\nHealth,policy area,campaign,OR,25\r\n");
  await changePublication(db, r, "now", now);
  const read = () => readReport({ DB: db }, month, null, now);
  const hidden = await read();
  expect(hidden.stats.campaign.campaigns[0].name).toBe("Restore wetlands funding");
  expect(hidden.stats.campaign.campaigns[0]).not.toHaveProperty("href");
  await db.prepare("UPDATE campaigns SET moderation_status='approved'").run();
  expect((await read()).stats.campaign.campaigns).toMatchObject([{ name: "Secret Wetlands Drive", href: "/c/secret-drive" }]);
  await writeStory(db, r.stats, cfg, now, fetchImpl);
  await db.prepare("UPDATE campaigns SET status='archived'").run();
  expect((await read()).stats.campaign.campaigns[0].href).toBe("/c/secret-drive");
  await db.prepare("UPDATE campaigns SET status='disabled'").run();
  const removed = await read();
  expect(removed).toEqual(hidden);
  expect(calls).toHaveLength(2);
  for (const output of [JSON.stringify(removed), reportCsv(r.stats), r.headline, r.dek, ...calls]) {
    expect(output).not.toMatch(/Secret|secret-drive|private-id|private-batch|campaignId|rivers|example@example/);
  }
  expect(JSON.parse(JSON.parse(calls[0]).messages[1].content).stats.campaign.campaigns[0].letters).toBe(25);
});

const words = (name: string, n: number) => Array.from({ length: n }, (_, i) => name + i).join(" ");

it("joins an edited copy that arrived before the usual version of its campaign", async () => {
  const text = words("campaign", 100);
  await send(1, text.split(" ").slice(0, 50).join(" ") + " " + words("mine", 30));
  await send(30, text);
  expect((await liveCounts(db, month)).campaigns.map(c => c.letters)).toEqual([31]);
});

it("keeps a letter personal when its stock phrases come from different campaigns", async () => {
  const [first, second] = [words("first", 40), words("second", 40)];
  await send(1, `${first} ${words("mine", 30)} ${second}`);
  await send(6, first + " " + words("river", 60));
  await send(6, second + " " + words("school", 60));
  expect(await liveCounts(db, month)).toMatchObject({ written: 1, campaign: 12, campaigns: [{ letters: 6 }, { letters: 6 }] });
});

it("needs five letters in the campaign a pasted letter joins, even when pages share an introduction", async () => {
  const intro = words("intro", 40);
  for (let i = 0; i < 5; i++) await send(1, `${intro} ${words(`page${i}x`, 60)}`, "page-" + i);
  await send(1, `${intro} ${words("mine", 30)}`);
  expect(await liveCounts(db, month)).toMatchObject({ written: 1, campaign: 5 });
});

it.each(["first", "last"])("doesn't let a letter that combines two campaigns merge them when it arrives %s", async order => {
  const [a, b] = [words("alpha", 50), words("beta", 50)];
  if (order === "first") await send(1, `${a} ${b}`);
  for (let i = 0; i < 5; i++) {
    await send(1, `${a} ${words(`note${i}a`, 30)}`);
    await send(1, `${b} ${words(`note${i}b`, 30)}`);
  }
  if (order === "last") await send(1, `${a} ${b}`);
  expect(await liveCounts(db, month)).toMatchObject({ written: 1, campaign: 10, campaigns: [{ letters: 5 }, { letters: 5 }] });
});

it.each([0, 4])("keeps a copied letter together beside a page that borrows from it, with the plain text at %i", async position => {
  const text = words("shared", 60);
  await send(1, `${words("shared", 35)} ${words("page", 65)}`, "page");
  for (let i = 0; i < 5; i++) await send(1, i === position ? text : `${text} ${words(`end${i}x`, 10)}`);
  expect(await liveCounts(db, month)).toMatchObject({ written: 0, campaign: 6, campaigns: [{ letters: 5 }, { letters: 1 }] });
});

it.each(["first", "last"])("compares pasted copies with a page's typical letter when a rewrite arrives %s", async order => {
  const text = words("page", 20);
  if (order === "first") await send(1, words("rewrite", 40), "page");
  for (let i = 0; i < 4; i++) await send(1, `${text} ${words(`end${i}x`, 3)}`, "page");
  if (order === "last") await send(1, words("rewrite", 40), "page");
  await send(1, text);
  expect(await liveCounts(db, month)).toMatchObject({ written: 0, campaign: 6 });
});

it("doesn't count unrelated rewrites on a page towards the five letters a pasted one must match", async () => {
  const intro = words("intro", 40);
  for (const page of ["a", "b"]) await send(2, `${intro} ${words(page, 60)}`, page);
  for (let i = 0; i < 3; i++) await send(1, words(`rewrite${i}x`, 50), "a");
  await send(2, `${intro} ${words("mine", 30)}`);
  expect(await liveCounts(db, month)).toMatchObject({ written: 2, campaign: 7 });
});

it.each(["first", "last"])("keeps campaigns apart when a letter joins their shared ending when it arrives %s", async order => {
  const [a, ending, b] = [words("alpha", 40), words("ending", 10), words("beta", 40)];
  if (order === "first") await send(1, `${a} ${ending} ${b}`);
  for (let i = 0; i < 12; i++) {
    await send(1, `${words(`start${i}x`, 10)} ${a} ${ending}`);
    await send(1, `${ending} ${b} ${words(`end${i}x`, 10)}`);
  }
  if (order === "last") await send(1, `${a} ${ending} ${b}`);
  const { written, campaign, campaigns } = await liveCounts(db, month);
  expect([written, campaign]).toEqual([0, 25]);
  expect(campaigns.map(c => c.letters)).toEqual([13, 12]);
});

it("doesn't add a smaller text to a campaign through a letter that combines them", async () => {
  const [a, b] = [words("alpha", 50), words("beta", 42)];
  for (let i = 0; i < 5; i++) await send(1, `${a} ${words(`note${i}a`, 15)}`);
  for (let i = 0; i < 4; i++) await send(1, `${b} ${words(`note${i}b`, 15)}`);
  await send(1, `${a} ${b}`);
  expect(await liveCounts(db, month)).toMatchObject({ written: 4, campaign: 6 });
});

it("keeps a campaign whole when its longer version is the most common", async () => {
  const text = words("shared", 50).split(" ");
  await send(1, text.join(" "));
  for (const i of [10, 20, 30]) await send(1, text.map((w, j) => j === i ? "changed" : w).join(" "));
  await send(2, `${text.join(" ")} ${words("personal", 35)}`);
  expect(await liveCounts(db, month)).toMatchObject({ written: 0, campaign: 6, campaigns: [{ letters: 6 }] });
});

it("keeps a short campaign whole when some senders change one word", async () => {
  const text = "Please vote against the defense bill until a full review of the proposed budget is available to Congress and everyone who lives here.";
  await send(150, text);
  await send(75, text.replace("full", "thorough"));
  const { campaigns } = await liveCounts(db, month);
  expect(campaigns.map(c => c.letters)).toEqual([225]);
});

it("doesn't give a page every copy of a text that one of its senders pasted over the letter", async () => {
  await send(6, words("meals", 40), "page");
  const other = words("defense", 40);
  await send(1, other, "page");
  await send(30, other);
  expect((await liveCounts(db, month)).campaigns.map(c => c.letters)).toEqual([30, 7]);
});

it("matches a longer edit of a short campaign and measures repeated text in full", async () => {
  const text = "Please support continued funding for public schools and school meal programs in every rural district across the United States";
  await send(5, text);
  await send(1, text + " today");
  await send(1, text + " today" + " stop the cuts".repeat(10));
  expect(await liveCounts(db, month)).toMatchObject({ written: 1, campaign: 6 });
});

it("uses the policy area when a campaign's letters split evenly", async () => {
  await send(30, pasted);
  await db.prepare("INSERT INTO asks(id,policy_area_id,label) VALUES ('a','pa-health','Pass the clinic bill'),('b','pa-health','Reject the clinic bill')").run();
  await db.prepare("INSERT INTO letter_asks(batch_id,ask_id,outcome) SELECT batch_id, CASE WHEN rowid % 2 THEN 'a' ELSE 'b' END,'ask' FROM message_submissions").run();
  expect((await reportStats(db, month)).campaign.campaigns[0].name).toBe("Health");
});

it("names a campaign after a request only if most of the letters read made it", async () => {
  await send(30, pasted);
  await db.prepare("INSERT INTO asks(id,policy_area_id,label) VALUES ('a','pa-health','Restore Medicaid funding')").run();
  const read = (outcome: string, ask: string | null, n: number) => db.prepare(`INSERT INTO letter_asks(batch_id,ask_id,outcome)
    SELECT batch_id,?,? FROM message_submissions WHERE batch_id NOT IN (SELECT batch_id FROM letter_asks) LIMIT ?`).bind(ask, outcome, n).run();
  await read("ask", "a", 8);
  expect((await reportStats(db, month)).campaign.campaigns[0].name).toBe("Restore Medicaid funding");
  await read("none", null, 20);
  expect((await reportStats(db, month)).campaign.campaigns[0].name).toBe("Health");
});

it("applies month comparisons separately on recount and from frozen approved counts", async () => {
  await send(50, short, null, "pa-health", "2027-01-24");
  await send(80, "No war with Iran", null, "pa-health", "2027-01-24");
  await send(75, short);
  await send(60, "No war with Iran");
  const counted = await reportStats(db, month);
  expect(counted.campaign).toMatchObject({ previous: 50, change: 50, topics: [{ previous: 50, change: 50, share: 100 }] });
  expect(counted.written).toMatchObject({ previous: 80, change: -25, topics: [{ previous: 80, change: -25, share: 100 }] });
  await draftReport(db, "2027-01", {}, { now });
  await changePublication(db, (await getReport(db, "2027-01", true))!, "now", now);
  await send(25, short, null, "pa-health", "2027-01-24");
  await send(10, "No war with Iran", null, "pa-health", "2027-01-24");
  expect(await reportStats(db, month)).toEqual(counted);
});

it("renames only the selected copied letter, even after live rankings change", async () => {
  await send(30, pasted);
  await send(25, short);
  await draftReport(db, month, {}, { now });
  const draft = (await getReport(db, month, true))!;
  const form = new FormData();
  form.set("headline", draft.headline);
  form.set("dek", draft.dek);
  draft.sections.forEach((s,i) => {
    form.set("heading-" + i, s.heading);
    s.paragraphs.forEach((p,j) => form.set("paragraph-" + i + "-" + j, p));
  });
  form.set("copy-0", "Health");
  form.set("copy-1", "Call 555-0100");
  expect(await saveReport(db, draft, form)).toMatchObject({ error: expect.stringMatching(/phone numbers/) });
  await send(20, short);
  form.set("copy-1", "Expand school budgets");
  expect(await saveReport(db, draft, form)).toBe(true);
  const saved = (await getReport(db, month, true))!;
  expect(saved.stats.campaign.campaigns).toMatchObject([{ name: "Health", letters: 30 }, { name: "Expand school budgets", letters: 25 }]);
  // The area name is one word, so it needs an exception to the label rules both ways.
  form.set("copy-1", "Health");
  expect(await saveReport(db, saved, form)).toBe(true);
  const restored = (await getReport(db, month, true))!;
  expect(restored.stats.campaign.campaigns[1].name).toBe("Health");
  form.set("copy-1", "Expand school budgets");
  await saveReport(db, restored, form);
  await changePublication(db, (await getReport(db, month, true))!, "now", now);
  const page = await readReport({ DB: db }, month, null, now);
  expect(page.stats.campaign.campaigns[1]).toMatchObject({ name: "Expand school budgets", letters: 25 });
});

it("groups 1,415 edited copies among 5,000 letters without comparing all pairs", async () => {
  await send(1415, pasted);
  await send(3585, "Personal letter");
  await db.prepare(`UPDATE message_submissions SET message_body = CASE WHEN message_body='Personal letter'
    THEN replace(?, 'X', id) ELSE message_body || ' Note ' || id END`)
    .bind(Array.from({ length: 70 }, (_, j) => "Xdetail" + j).join(" ")).run();
  const start = performance.now();
  const stats = await reportStats(db, month);
  const elapsed = performance.now() - start;
  console.info("5,000-letter D1 report (ms)", Math.round(elapsed));
  expect(stats.written.total).toBe(3585);
  expect(stats.campaign.campaigns).toMatchObject([{ kind: "Copied letter", letters: 1415 }]);
  expect(elapsed).toBeLessThan(5000);
}, 15000);
