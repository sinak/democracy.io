import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { moderate } from "../app/lib/moderation.server";
import { freshDb } from "./helpers/d1";

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(() => dispose());

// Fake OpenRouter: answers with a fixed verdict and records which model was asked.
function fakeLlm(verdict: string, calls: string[] = []) {
  return (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push(body.model);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ verdict, categories: verdict === "block" ? ["threat"] : [], reason: verdict === "block" ? "Threatens violence." : "" }) } }] }));
  }) as typeof fetch;
}

async function campaign(id: string) {
  await db
    .prepare("INSERT INTO campaigns (id, organizer_user_id, organizer_email, title, slug) VALUES (?, 'u', 'o@example.com', 'A title here', ?)")
    .bind(id, `slug-${id}`)
    .run();
}

describe("moderate", () => {
  const llm = { apiKey: "k", model: "small/model", strongModel: "big/model" };

  it("records the decision and applies it to the campaign", async () => {
    await campaign("c1");
    const r = await moderate(db, llm, { type: "campaign", id: "c1", text: "..." }, "publish", { fetchImpl: fakeLlm("block") });
    expect(r?.verdict).toBe("block");
    const c = await db.prepare("SELECT moderation_status, moderation_reason FROM campaigns WHERE id = 'c1'").first();
    expect(c).toEqual({ moderation_status: "blocked", moderation_reason: "Threatens violence." });
    const rev = await db.prepare("SELECT verdict, trigger, model FROM moderation_reviews WHERE item_id = 'c1'").first();
    expect(rev).toEqual({ verdict: "block", trigger: "publish", model: "small/model" });
  });

  it("sends appeals to the stronger model", async () => {
    const calls: string[] = [];
    const r = await moderate(db, llm, { type: "campaign", id: "c1", text: "..." }, "appeal", { fetchImpl: fakeLlm("approve", calls) });
    expect(calls).toEqual(["big/model"]);
    expect(r?.verdict).toBe("approve");
    const c = await db.prepare("SELECT moderation_status, moderation_reason FROM campaigns WHERE id = 'c1'").first();
    expect(c).toEqual({ moderation_status: "approved", moderation_reason: null });
  });

  it("leaves items pending when the AI is down or returns nonsense", async () => {
    await campaign("c2");
    expect(await moderate(db, { apiKey: undefined }, { type: "campaign", id: "c2", text: "x" }, "publish")).toBeNull();
    expect(await moderate(db, llm, { type: "campaign", id: "c2", text: "x" }, "publish", { fetchImpl: fakeLlm("maybe") })).toBeNull();
    const c = await db.prepare("SELECT moderation_status FROM campaigns WHERE id = 'c2'").first();
    expect(c).toEqual({ moderation_status: "pending" });
  });
});
