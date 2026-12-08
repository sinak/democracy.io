import { describe, expect, it } from "vitest";
import { assembleOwnWords, DEFAULT_QUESTIONS, groundingQuestions, tightenSuggestions, validEdits } from "../app/lib/socratic.server";
import { promptForOwnAi } from "../app/lib/own-ai-prompt";

const reply = (content: unknown) =>
  (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }))) as unknown as typeof fetch;

describe("Find your words", () => {
  it("builds a first draft only from the person's own sentences", () => {
    expect(assembleOwnWords("my kid's school has one counselor", [{ question: "q", answer: "fund more counselors" }, { question: "q2", answer: " " }])).toBe(
      "My kid's school has one counselor.\n\nFund more counselors.",
    );
  });

  it("drops edits that don't match the draft or that rewrite whole passages", () => {
    const draft = "This is really really bad. Please fund counselors.";
    expect(
      validEdits(draft, [
        { original: "really really bad", replacement: "harmful", reason: "Clearer" },
        { original: "not in the draft", replacement: "x" },
        { original: "Please", replacement: "Please, as my senator, I am begging you with all my heart and soul to please consider this request seriously" },
        { original: "really really bad", replacement: "dup" },
        "garbage",
      ]),
    ).toEqual([{ original: "really really bad", replacement: "harmful", reason: "Clearer" }]);
  });

  it("falls back to default questions when the AI misbehaves", async () => {
    expect((await groundingQuestions({ apiKey: "k" }, { vent: "angry about taxes", recipients: [] }, reply({ questions: ["one?"] }))).questions).toEqual(DEFAULT_QUESTIONS);
    expect((await groundingQuestions({ apiKey: "k" }, { vent: "angry about taxes", recipients: [] }, reply({ questions: ["How does it affect you?", "What should they do?"] }))).questions).toHaveLength(2);
  });

  it("returns only valid edits from the model", async () => {
    const edits = await tightenSuggestions({ apiKey: "k" }, { draft: "I think maybe you should vote no.", recipients: [], maxLength: 1000 }, reply({ edits: [{ original: "I think maybe you should", replacement: "Please", reason: "More direct" }] }));
    expect(edits).toHaveLength(1);
  });

  it("writes a prompt that asks the AI to interview, with the length limit", () => {
    const p = promptForOwnAi({ recipients: ["Senator Schiff"], subject: "Housing", maxLength: 4000, draft: "" });
    expect(p).toContain("Senator Schiff");
    expect(p).toContain("Interview me first");
    expect(p).toContain("4,000 characters");
  });
});
