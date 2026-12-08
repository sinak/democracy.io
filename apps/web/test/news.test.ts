import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { briefFor, currentBriefs, refreshTopicBriefs, researchTopic } from "../app/lib/news.server";
import { groundingQuestions } from "../app/lib/socratic.server";
import { freshDb, insertSubmission } from "./helpers/d1";

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(() => dispose());

const NOW = new Date("2026-12-08T12:00:00Z");

function responsesReply(json: unknown, cited: string[], seen: { body?: Record<string, unknown> } = {}) {
  return (async (_url: string, init: RequestInit) => {
    seen.body = JSON.parse(String(init.body));
    return Response.json({
      output: [
        { type: "web_search_call" },
        {
          type: "message",
          content: [{ type: "output_text", text: JSON.stringify(json), annotations: cited.map((url) => ({ type: "url_citation", url, title: "t" })) }],
        },
      ],
    });
  }) as unknown as typeof fetch;
}

describe("researchTopic", () => {
  it("searches only the topic name and keeps only sources the search returned", async () => {
    const seen: { body?: Record<string, unknown> } = {};
    const out = await researchTopic(
      { apiKey: "k" },
      { name: "School counselor funding", area: "Education" },
      {
        now: NOW,
        fetchImpl: responsesReply(
          {
            summary: "The House passed H.R. 123 on Dec 3.",
            sources: [
              { title: "Real", url: "https://www.congress.gov/bill/119th-congress/house-bill/123" },
              { title: "Made up", url: "https://example.com/not-searched" },
              { title: "Not https", url: "http://news.example/x" },
            ],
          },
          ["https://www.congress.gov/bill/119th-congress/house-bill/123"],
          seen,
        ),
      },
    );
    expect(out?.sources.map((s) => s.title)).toEqual(["Real"]);
    expect(JSON.parse(String(seen.body?.input))).toEqual({ topic: "School counselor funding", policyArea: "Education" });
    expect(seen.body?.tools).toEqual([expect.objectContaining({ type: "openrouter:web_search" })]);
  });

  it("returns null when there's no recent news", async () => {
    expect(await researchTopic({ apiKey: "k" }, { name: "Quiet topic" }, { now: NOW, fetchImpl: responsesReply({ summary: "", sources: [] }, []) })).toBeNull();
  });
});

describe("topic briefs", () => {
  it("refreshes topics people write about, and serves only fresh briefs", async () => {
    await insertSubmission(db, { issue_id: "pa-health", submitted_at: "2026-12-07T00:00:00.000Z" });
    const fetchImpl = responsesReply({ summary: "Senate hearing on drug prices Dec 10.", sources: [{ title: "S", url: "https://www.senate.gov/x" }] }, ["https://www.senate.gov/x"]);
    // The topic people are writing about goes first.
    expect(await refreshTopicBriefs(db, { apiKey: "k" }, { now: NOW, fetchImpl, limit: 1 })).toBe(1);
    expect((await briefFor(db, "pa-health", NOW))?.summary).toMatch(/drug prices/);
    // Then every other policy area, a few per run, each once a day.
    expect(await refreshTopicBriefs(db, { apiKey: "k" }, { now: NOW, fetchImpl, limit: 100 })).toBeGreaterThan(20);
    expect(await refreshTopicBriefs(db, { apiKey: "k" }, { now: NOW, fetchImpl, limit: 100 })).toBe(0);
    expect((await currentBriefs(db, { now: NOW, limit: 100 })).length).toBeGreaterThan(20);
    expect(await briefFor(db, "pa-health", new Date(NOW.getTime() + 5 * 86400_000))).toBeNull();
  });
});

describe("groundingQuestions with news", () => {
  const reply = (json: unknown) =>
    (async () => Response.json({ choices: [{ message: { content: JSON.stringify(json) } }] })) as unknown as typeof fetch;
  const news = [{ id: "pa-health", topic: "Health", summary: "Senate hearing on H.R. 5." }];
  it("picks a matching brief and ignores made-up ids", async () => {
    const qs = ["How does it affect you?", "Do you want them to support H.R. 5?"];
    expect((await groundingQuestions({ apiKey: "k" }, { vent: "drug prices", recipients: [], news }, reply({ questions: qs, topicId: "pa-health" }))).topicId).toBe("pa-health");
    expect((await groundingQuestions({ apiKey: "k" }, { vent: "drug prices", recipients: [], news }, reply({ questions: qs, topicId: "nope" }))).topicId).toBeNull();
  });
});

describe("chatJson", () => {
  it("retries once when the model returns malformed JSON", async () => {
    const { chatJson } = await import("../app/lib/openrouter.server");
    let calls = 0;
    const f = (async () => {
      calls++;
      return Response.json({ choices: [{ message: { content: calls === 1 ? '{"edits": [' : '{"ok": true}' } }] });
    }) as unknown as typeof fetch;
    expect(await chatJson<{ ok: boolean }>({ apiKey: "k" }, "s", "u", { fetchImpl: f })).toEqual({ ok: true });
    expect(calls).toBe(2);
  });
});
