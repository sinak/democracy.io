import { describe, expect, it } from "vitest";
import { assembleOwnWords, canOfferFuller, DEFAULT_QUESTIONS, fullerDraft, groundingQuestions, isThin, tightenSuggestions, validEdits, validFuller } from "../app/lib/socratic.server";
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

  it("offers a fuller version only for short notes, when the office's limit leaves room", () => {
    expect(isThin("Protect Poker Flat. Don't let them build there.")).toBe(true);
    expect(isThin("word ".repeat(120))).toBe(false);
    expect(canOfferFuller("Protect Poker Flat.", 4000)).toBe(true);
    expect(canOfferFuller("Protect Poker Flat.", 500)).toBe(false);
    expect(canOfferFuller("word ".repeat(85), 700)).toBe(false);
  });

  it("rejects fuller versions that invent numbers, add a greeting, run long or barely grow", () => {
    const note = "Keep the 2 parks open.";
    const filler = " It matters to the people who live here, and I hope you will act on it soon.".repeat(2);
    const ok = `I live in Oakland, CA and I'm writing as your constituent. Please keep the 2 parks open.${filler}`;
    expect(validFuller(note, ok, 2000, ["Oakland, CA"])).toBe(ok);
    expect(validFuller(note, ok.replace("2 parks", "2 parks that 40,000 people use"), 2000)).toBeNull();
    expect(validFuller(note, `Dear Senator Padilla,\n\n${ok}`, 2000)).toBeNull();
    expect(validFuller(note, ok, 50)).toBeNull();
    expect(validFuller(note, "Please keep the 2 parks open, thank you.", 2000)).toBeNull();
    expect(validFuller(note, 42, 2000)).toBeNull();
  });

  it("rejects invented statistics, identities, family details, sign-offs and placeholders", () => {
    const note = "Keep the 2 parks open.";
    const base = "I live in Oakland, CA and I'm writing as your constituent. Please keep the 2 parks open. They matter to the people who live near them, and I hope you will act on it soon. Please reply with your position.";
    expect(validFuller(note, base, 2000)).toBe(base);
    expect(validFuller(note, base.replace("They matter", "They serve two million people and matter"), 2000)).toBeNull();
    expect(validFuller(note, base.replace("They matter", "Half of our neighbors use them. They matter"), 2000)).toBeNull();
    expect(validFuller(note, base.replace("Please keep", "As a parent and teacher, I ask you to keep"), 2000)).toBeNull();
    expect(validFuller(note, base.replace("They matter", "My kids play there. They matter"), 2000)).toBeNull();
    expect(validFuller(note, `${base}\n\nSincerely,\n[Your Name]`, 2000)).toBeNull();
    expect(validFuller(note, `Senator Padilla, ${base}`, 2000)).toBeNull();
    expect(validFuller(note, base.replace("They matter", "Only 2% of residents have a park. They matter"), 2000)).toBeNull();
    expect(validFuller("Please support nurses.", base.replace("Please keep the 2 parks open.", "As a nurse, I ask you to support nurses."), 2000)).toBeNull();
    expect(validFuller(note, base.replace("Please keep", "As a retired public school teacher, I ask you to keep"), 2000)).toBeNull();
    // Their own details and spelled-out numbers stay allowed.
    expect(validFuller("I'm a nurse. Keep the 2 parks open.", base.replace("Please keep the 2 parks", "As a nurse, I ask you to keep the two parks"), 2000)).not.toBeNull();
    expect(validFuller(note, base.replace("As a result", ""), 2000)).toBe(base);
  });

  it("reads answers with their questions and skips offices with tight limits", async () => {
    let sent: any = null;
    const capture = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ message: "x" }) } }] }));
    }) as unknown as typeof fetch;
    await fullerDraft({ apiKey: "k" }, { draft: "Insulin.\n\nYes.", answers: [{ question: "Would you support a price cap?", answer: "Yes" }, { question: "Compromise?", answer: " " }], recipients: [], maxLength: 3000 }, capture);
    expect(JSON.parse(sent.messages[1].content).answers).toEqual([{ question: "Would you support a price cap?", answer: "Yes" }]);
    sent = null;
    expect(await fullerDraft({ apiKey: "k" }, { draft: "Insulin.", recipients: [], maxLength: 500 }, capture)).toBeNull();
    expect(sent).toBeNull();
  });

  it("allows numbers from the news brief", async () => {
    const note = "Please support the counselor bill.";
    const fuller = "I live in Oakland, CA and write as your constituent. Please support H.R. 4821, the School Counselor Workforce Act. Schools here need counselors, and the bill is up for a vote soon. Please tell me where you stand on it and what you plan to do.";
    const out = await fullerDraft(
      { apiKey: "k" },
      { draft: note, recipients: ["Senator Padilla"], place: "Oakland, CA", maxLength: 3000, news: { id: "edu", topic: "Counselors", summary: "The House scheduled a markup of H.R. 4821, the School Counselor Workforce Act." } },
      reply({ message: fuller }),
    );
    expect(out).toBe(fuller);
  });
});

import { applyEdits, refreshContexts, toggleAt, toggleEdit } from "../app/lib/applied-edits";

describe("edits made directly, with undo", () => {
  const edits = [
    { original: "please take action", replacement: "please act", reason: "" },
    { original: " really", replacement: "", reason: "" },
  ];
  it("makes the edits and undoes the right one, even when the wording repeats", () => {
    const { text, applied } = applyEdits("I ask you, please act. It is really bad, so please take action.", edits);
    expect(text).toBe("I ask you, please act. It is bad, so please act.");
    const undone = toggleEdit(text, applied[0])!;
    expect(undone).toBe("I ask you, please act. It is bad, so please take action.");
    // A deletion can be undone at its own spot, not at the start.
    expect(toggleEdit(text, applied[1])).toBe("I ask you, please act. It is really bad, so please act.");
    // Redo after the person typed elsewhere.
    const typed = `${undone} Thanks.`;
    expect(toggleEdit(typed, { ...applied[0], undone: true })).toBe("I ask you, please act. It is bad, so please act. Thanks.");
  });
  it("gives up rather than guess when the spot is gone", () => {
    const { applied } = applyEdits("so please take action", edits);
    expect(toggleEdit("please act, please act", applied[0])).toBeNull();
    expect(toggleEdit("something else entirely", applied[0])).toBeNull();
  });
  it("finds each edit in the text as written, not in words an earlier edit put in", () => {
    const { text, applied } = applyEdits("The plan is bad.", [
      { original: "bad", replacement: "a bad plan", reason: "" },
      { original: "plan", replacement: "proposal", reason: "" },
    ]);
    expect(text).toBe("The proposal is a bad plan.");
    expect(applied.map((e) => e.original)).toEqual(["bad", "plan"]);
    // Wording that appears twice is left alone rather than guessed at.
    expect(applyEdits("I oppose a ban. We can ban dumping.", [{ original: "ban", replacement: "prohibit", reason: "" }]).text).toBe(
      "I oppose a ban. We can ban dumping.",
    );
    // Overlapping edits: the second doesn't land inside the first.
    const o = applyEdits("please take action now", [
      { original: "take action now", replacement: "act now", reason: "" },
      { original: "action", replacement: "steps", reason: "" },
    ]);
    expect(o.text).toBe("please act now");
    expect(o.applied).toHaveLength(1);
  });
  it("never undoes a common word somewhere else once its own spot is gone", () => {
    const { applied } = applyEdits("I think we need the funding.", [{ original: "I think we need", replacement: "We need", reason: "" }]);
    // The person rewrote everything around it; "We need" appears in new words only.
    expect(toggleEdit("Honestly. We need roads. Also more.", applied[0])).toBeNull();
    // One side of the context is enough when it's unique.
    expect(toggleEdit("We need the funding. Thanks!", applied[0])).toBe("I think we need the funding. Thanks!");
  });
  it("doesn't undo on a full stop's worth of context", () => {
    const { text, applied } = applyEdits("Please act. We need help. Please do take action.", [
      { original: "Please do take action", replacement: "Please act", reason: "" },
    ]);
    expect(text).toBe("Please act. We need help. Please act.");
    // They rewrote the edited sentence; the first one must stay as it is.
    expect(toggleEdit("Please act. We need help. Please vote.", applied[0])).toBeNull();
  });
  it("doesn't put a removed phrase back into new words typed at its spot", () => {
    const { text, applied } = applyEdits("The road is really very dangerous for kids.", [{ original: " really very", replacement: "", reason: "" }]);
    expect(text).toBe("The road is dangerous for kids.");
    expect(toggleEdit("The road is now dangerous for kids.", applied[0])).toBeNull();
  });
  it("undoes removals side by side in their own order", () => {
    const { text, applied } = applyEdits("Please really truly act.", [
      { original: " really", replacement: "", reason: "" },
      { original: " truly", replacement: "", reason: "" },
    ]);
    expect(text).toBe("Please act.");
    const a = toggleAt(text, applied, 1)!;
    expect(a.text).toBe("Please truly act.");
    expect(toggleAt(a.text, a.edits, 0)!.text).toBe("Please really truly act.");
  });
  it("keeps neighbouring undos working after one is toggled", () => {
    const { text, applied } = applyEdits("It is very very bad and very sad.", [
      { original: "very very bad", replacement: "terrible", reason: "" },
      { original: " and very sad", replacement: "", reason: "" },
    ]);
    expect(text).toBe("It is terrible.");
    const a = toggleAt(text, applied, 1)!;
    expect(a.text).toBe("It is terrible and very sad.");
    const b = toggleAt(a.text, a.edits, 0)!;
    expect(b.text).toBe("It is very very bad and very sad.");
    const c = toggleAt(b.text, b.edits, 1)!;
    expect(c.text).toBe("It is very very bad.");
    const d = toggleAt(c.text, c.edits, 0)!;
    expect(d.text).toBe("It is terrible.");
  });
  it("reads contexts from the text that goes in the Message box", () => {
    const { text, applied } = applyEdits("Fix the road.", [{ original: "Fix", replacement: "Please fix", reason: "" }]);
    const box = `My earlier note.\n\n${text}`;
    const edits = refreshContexts(box, applied);
    expect(edits[0].before).toBe("My earlier note.\n\n".slice(-16));
    expect(toggleEdit(box, edits[0])).toBe("My earlier note.\n\nFix the road.");
  });
  it("leaves $ patterns alone", () => {
    const { text } = applyEdits("costs a lot", [{ original: "a lot", replacement: "$5's worth", reason: "" }]);
    expect(text).toBe("costs $5's worth");
  });
});
