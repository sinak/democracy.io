import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { freshDb } from "./helpers/d1";
import { env } from "../app/lib/config.server";
import { MAX_SURVEY_COMMENT, parseSurveyAnswer } from "../app/lib/site-survey";
import { saveSurveyAnswer, surveyDigestLine, surveySummary } from "../app/lib/site-survey.server";
import { action } from "../app/routes/api.site-survey";
import { commentQuestion, SiteSurvey } from "../app/components/site-survey";

vi.mock("cloudflare:workers", () => ({ env: { SESSION_SECRET: "x".repeat(40), IP_SALT: "s".repeat(40) } }));

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => {
  const local = await freshDb();
  db = env.DB = local.db;
  dispose = local.dispose;
});
beforeEach(async () => {
  await db.prepare("DELETE FROM site_survey").run();
  await db.prepare("DELETE FROM rate_limits").run();
});
afterAll(() => dispose());

const uuid = () => crypto.randomUUID();
const rows = async () => (await db.prepare("SELECT * FROM site_survey ORDER BY created_at").all<Record<string, unknown>>()).results;

describe("parseSurveyAnswer", () => {
  it("accepts each step of an answer", () => {
    const id = uuid();
    expect(parseSurveyAnswer({ id, usedOld: true })).toEqual({ id, usedOld: true, prefers: null, comment: null });
    expect(parseSurveyAnswer({ id, usedOld: true, prefers: "old", comment: "  Simpler.  " })).toEqual({ id, usedOld: true, prefers: "old", comment: "Simpler." });
    expect(parseSurveyAnswer({ id, usedOld: false, comment: "" })).toEqual({ id, usedOld: false, prefers: null, comment: null });
  });

  it("drops a preference from someone who never used the old site", () => {
    expect(parseSurveyAnswer({ id: uuid(), usedOld: false, prefers: "old" })?.prefers).toBeNull();
  });

  it("refuses anything else", () => {
    const id = uuid();
    for (const bad of [null, "x", [], {}, { id }, { id: "1", usedOld: true }, { id, usedOld: "yes" }, { id, usedOld: true, prefers: "both" }, { id, usedOld: true, comment: 5 }, { id, usedOld: true, comment: "x".repeat(MAX_SURVEY_COMMENT + 1) }]) {
      expect(parseSurveyAnswer(bad), JSON.stringify(bad)?.slice(0, 60)).toBeNull();
    }
  });
});

describe("saveSurveyAnswer", () => {
  it("keeps one row per visitor as they answer more, and nothing that says who they are", async () => {
    const id = uuid();
    const ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
    const t = Date.now();
    expect(await saveSurveyAnswer(db, { id, usedOld: true, prefers: null, comment: null }, ua, t)).toBe(true);
    expect(await saveSurveyAnswer(db, { id, usedOld: true, prefers: "old", comment: null }, ua, t + 5_000)).toBe(true);
    expect(await saveSurveyAnswer(db, { id, usedOld: true, prefers: "old", comment: "Cleaner and simpler." }, ua, t + 60_000)).toBe(true);
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toEqual({
      id,
      created_at: new Date(t).toISOString(),
      updated_at: new Date(t + 60_000).toISOString(),
      used_old: 1,
      prefers: "old",
      comment: "Cleaner and simpler.",
      browser: "Safari on iOS",
    });
  });

  it("stops taking changes to an answer after an hour", async () => {
    const id = uuid();
    const t = Date.now();
    await saveSurveyAnswer(db, { id, usedOld: true, prefers: "new", comment: null }, null, t);
    expect(await saveSurveyAnswer(db, { id, usedOld: true, prefers: "old", comment: "changed" }, null, t + 61 * 60_000)).toBe(false);
    expect((await rows())[0]).toMatchObject({ prefers: "new", comment: null });
  });
});

describe("surveySummary", () => {
  it("counts answers and lists the comments, newest first", async () => {
    const t = Date.now() - 3600_000;
    const answers = [
      { usedOld: true, prefers: "new" as const, comment: "Faster." },
      { usedOld: true, prefers: "new" as const, comment: null },
      { usedOld: true, prefers: "old" as const, comment: "Cleaner." },
      { usedOld: true, prefers: "same" as const, comment: null },
      { usedOld: true, prefers: null, comment: null },
      { usedOld: false, prefers: null, comment: null },
      { usedOld: false, prefers: null, comment: "Easy." },
    ];
    for (const [i, a] of answers.entries()) await saveSurveyAnswer(db, { id: uuid(), ...a }, null, t + i * 1000);
    const s = await surveySummary(db);
    expect(s).toMatchObject({ total: 7, usedOld: 5, firstTime: 2, prefers: { new: 2, old: 1, same: 1 }, noPreference: 1 });
    expect(s.comments.map((c) => c.comment)).toEqual(["Easy.", "Cleaner.", "Faster."]);
    expect(s.comments[1]).toMatchObject({ usedOld: true, prefers: "old" });
    expect(surveyDigestLine(s)).toBe(
      "Old site or new (sent-page question, last 7 days): of 5 who used the old site, 2 prefer the new one, 1 the old one, 1 say about the same, 1 didn't say. 2 were first-time visitors. 3 left a comment: see /admin/feedback",
    );
    // Only answers since a date, for the weekly email.
    expect((await surveySummary(db, { since: new Date(t + 4500).toISOString() })).total).toBe(2);
    expect(surveyDigestLine(await surveySummary(db, { since: new Date().toISOString() }))).toBe("");
  });
});

describe("POST /api/site-survey", () => {
  const post = (body: unknown, ip = "203.0.113.7") =>
    action({
      request: new Request("https://democracy.io/api/site-survey", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip, "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    } as never);

  it("saves an answer and updates it on the next step", async () => {
    const id = uuid();
    const first = await post({ id, usedOld: true });
    expect(first.status).toBe(200);
    expect(first.headers.get("Cache-Control")).toBe("no-store");
    expect((await post({ id, usedOld: true, prefers: "new", comment: "Much quicker" })).status).toBe(200);
    expect(await rows()).toMatchObject([{ id, used_old: 1, prefers: "new", comment: "Much quicker", browser: "Chrome on macOS" }]);
  });

  it("refuses what isn't an answer, and oversized bodies", async () => {
    expect((await post("not json")).status).toBe(400);
    expect((await post({ id: uuid(), usedOld: true, prefers: "neither" })).status).toBe(400);
    expect((await post({ id: uuid(), usedOld: true, comment: "x".repeat(9000) })).status).toBe(413);
    expect(await rows()).toHaveLength(0);
  });

  it("limits how many answers one address can post in an hour", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 22; i++) statuses.push((await post({ id: uuid(), usedOld: false }, "203.0.113.9")).status);
    expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(statuses.slice(20)).toEqual([429, 429]);
    // Someone else is unaffected.
    expect((await post({ id: uuid(), usedOld: false }, "203.0.113.10")).status).toBe(200);
  });
});

describe("the card", () => {
  it("is never part of the server's page: it appears once the browser knows it hasn't been answered", () => {
    expect(renderToStaticMarkup(<SiteSurvey />)).toBe("");
  });

  it("asks a follow-up that fits the answer", () => {
    expect(commentQuestion(false, null)).toContain("How did that go?");
    expect(commentQuestion(true, "old")).toContain("What did the old site do better?");
    expect(commentQuestion(true, "new")).toContain("anything you miss");
    expect(commentQuestion(true, "same")).toContain("anything you miss");
    expect(commentQuestion(true, null)).toContain("anything you miss");
  });
});
