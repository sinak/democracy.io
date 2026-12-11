import { describe, expect, it } from "vitest";
import { assembleOwnWords, canOfferFuller, fullerProblem, DEFAULT_QUESTIONS, fullerDraft, groundingQuestions, isThin, tightenSuggestions, validEdits, validFuller } from "../app/lib/socratic.server";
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
    expect(isThin("word ".repeat(200))).toBe(false);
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

  it("only vouches for personal details the writer gave about themselves", () => {
    const pad = " Please tell me where you stand on this and what you plan to do about it soon, and thank you for reading.";
    expect(fullerProblem("I support nurses.", "As a nurse, I support nurses and safe staffing in every hospital." + pad, 2000)).toMatch(/personal detail/);
    expect(fullerProblem("I'm a nurse and I support safe staffing.", "As a nurse, I support safe staffing in every hospital across the country." + pad, 2000)).toBeNull();
    expect(fullerProblem("I worry about homeless shelters.", "My home is near a shelter, and I worry about homeless shelters." + pad, 2000)).toMatch(/personal detail/);
    expect(fullerProblem("My doctor supports the program.", "As a doctor, I support the program and want it funded." + pad, 2000)).toMatch(/personal detail/);
    expect(fullerProblem("I have two kids and want safer schools.", "I have two kids, and my kids deserve safer schools across the country." + pad, 2000)).toBeNull();
    expect(fullerProblem("Protect the park.", "My neighborhood floods every winter, so please protect the park." + pad, 2000)).toMatch(/personal detail/);
    expect(fullerProblem("Protect the park.", "Our young kids play there every day, so please protect the park." + pad, 2000)).toMatch(/personal detail/);
  });

  it("keeps numbers from the news brief in their context", () => {
    const pad = " Please tell me where you stand on this and what you plan to do about it soon, and thank you for reading.";
    const news = ["The House scheduled a markup of H.R. 4821, the School Counselor Workforce Act."];
    expect(fullerProblem("Fund school counselors.", "The House has scheduled a markup of H.R. 4821. Please fund school counselors here." + pad, 2000, news)).toBeNull();
    expect(fullerProblem("Fund school counselors.", "Counselors serve 4821 residents, so please fund school counselors." + pad, 2000, news)).toMatch(/out of context/);
    // Copied as the brief has it, punctuation and all.
    const vote = ["The Senate voted 52 to 48 on the bill (H.R. 4821)."];
    expect(fullerProblem("Fund school counselors.", "The Senate voted 52 to 48 on H.R. 4821. Please fund school counselors." + pad, 2000, vote)).toBeNull();
    // Little words like "up to" don't make a number fit another use.
    const grants = ["The program offers up to 50 grants a year."];
    expect(fullerProblem("Fund the program.", "The program offers up to 50 grants a year. Please fund the program." + pad, 2000, grants)).toBeNull();
    expect(fullerProblem("Fund the program.", "We serve up to 50 families here. Please fund the program." + pad, 2000, grants)).toMatch(/out of context/);
  });

  it("checks the writer's own numbers, negations and bill positions", () => {
    const pad = " Please tell me where you stand on this and what you plan to do about it soon, and thank you for reading.";
    // The note's own amounts, "$" and all, and "one" as a pronoun.
    expect(fullerProblem("Insulin costs me $35 a month and I'd accept one cap.", "Insulin costs me $35 a month, and I would accept a cap like that one or any other." + pad, 2000)).toBeNull();
    expect(fullerProblem("Cap insulin prices.", "No one should pay this much, so please cap insulin prices for everyone." + pad, 2000)).toBeNull();
    expect(fullerProblem("Cap insulin prices.", "Insulin costs $35 here, so please cap insulin prices for everyone." + pad, 2000)).toMatch(/number/);
    // "I have no kids" vouches for no kids.
    expect(fullerProblem("I have no kids but want safer schools.", "My kids deserve safer schools, and so do all the others here." + pad, 2000)).toMatch(/personal detail/);
    // Role fragments and digit counts the writer gave.
    expect(fullerProblem("Navy veteran. Fund the VA.", "As a veteran, I ask you to fund the VA and keep its clinics open." + pad, 2000)).toBeNull();
    expect(fullerProblem("I have 2 kids and want safer schools.", "I have 2 kids, and my kids deserve safer schools across the country." + pad, 2000)).toBeNull();
    // Hyphenated numbers are still numbers.
    expect(fullerProblem("Fund school counselors.", "A 12-year-old should have a counselor, so please fund school counselors." + pad, 2000)).toMatch(/number 12/);
    // A position on a bill only if the writer named it.
    const news = ["The House scheduled a markup of H.R. 4821, the School Counselor Workforce Act."];
    expect(fullerProblem("Fund school counselors.", "Please support H.R. 4821 and fund school counselors in our district." + pad, 2000, news)).toMatch(/position on a bill/);
    expect(fullerProblem("Please support H.R. 4821.", "Please support H.R. 4821 and fund school counselors in our district." + pad, 2000, news)).toBeNull();
  });

  it("handles the reviewers' cases both ways", () => {
    const pad = " Please tell me where you stand on this and what you plan to do about it soon, and thank you for reading.";
    const f = (d: string, text: string, src: string[] = []) => fullerProblem(d, text + pad, 2000, src);
    const brief = ["The House scheduled a markup of H.R. 4821, the School Counselor Workforce Act."];
    // A role word used as a modifier isn't a role.
    expect(f("Protect student loans.", "As a student, I ask you to protect student loans for everyone.")).toMatch(/personal detail/);
    expect(f("Raise teacher pay.", "As a teacher, I ask you to raise teacher pay across the country.")).toMatch(/personal detail/);
    expect(f("Fix roads.", "As a truck driver, I ask you to fix roads in our district.")).toMatch(/personal detail/);
    // An invented "no kids" is still invented.
    expect(f("Protect schools.", "I have no children, but please protect schools in our district.")).toMatch(/personal detail/);
    // Mom is mother; a parent has kids; kids don't say mother or father.
    expect(f("I'm a mom. Protect schools.", "As a mother, I ask you to protect schools in our district.")).toBeNull();
    expect(f("Parent of two. Protect schools.", "My kids go to school here, so please protect schools in our district.")).toBeNull();
    expect(f("I have kids. Protect schools.", "As a father, I ask you to protect schools in our district.")).toMatch(/personal detail/);
    expect(f("I'm a K-12 teacher. Fund schools.", "As a K-12 teacher, I ask you to fund schools in our district.")).toBeNull();
    expect(f("Rents rose 15% here.", "Rents rose 15 percent here, so please act on housing costs.")).toBeNull();
    // The writer's "support the counselor bill" lets the letter name it; the brief alone doesn't.
    expect(f("Please support the counselor bill.", "Please support H.R. 4821, the School Counselor Workforce Act, and fund counselors.", brief)).toBeNull();
    expect(f("Please support the counselor bill.", "Please support HR 4821 and fund counselors in our district.", brief)).toBeNull();
    expect(f("Fund school counselors.", "Please support the School Counselor Workforce Act (H.R. 4821) and fund counselors.", brief)).toMatch(/position on a bill/);
    expect(f("Fund school counselors.", "Please support counselors and urge Congress to act this year on funding.")).toBeNull();
    // "Dec. 8" in the brief is "December 8" in the letter, whatever comes next.
    const nda = ["The House voted on the NDAA on Dec. 8."];
    expect(f("Stop a war with Iran.", "The House voted on December 8. On that day leaders spoke. Please stop a war with Iran.", nda)).toBeNull();
    expect(f("Stop a war with Iran.", "The House voted on December 8. House Democrats spoke. Please stop a war with Iran.", nda)).toBeNull();
    expect(f("Cap insulin.", "My insulin costs $35/month, so please cap insulin.", ["Medicare spends $35 billion a year."])).toMatch(/out of context/);
  });

  it("allows numbers from the news brief", async () => {
    const note = "Please support the counselor bill.";
    const fuller = "I live in Oakland, CA and write as your constituent. The House scheduled a markup of H.R. 4821, the School Counselor Workforce Act. Schools here need counselors, and I hope you will back them. Please tell me where you stand on it and what you plan to do.";
    const out = await fullerDraft(
      { apiKey: "k" },
      { draft: note, recipients: ["Senator Padilla"], place: "Oakland, CA", maxLength: 3000, news: { id: "edu", topic: "Counselors", summary: "The House scheduled a markup of H.R. 4821, the School Counselor Workforce Act." } },
      reply({ message: fuller }),
    );
    expect(out).toBe(fuller);
  });
});

import { applyEdits } from "../app/lib/applied-edits";

describe("edits made directly", () => {
  it("makes each edit at its one spot", () => {
    const { text, applied } = applyEdits("I ask you, please act. It is really bad, so please take action.", [
      { original: "please take action", replacement: "please act", reason: "" },
      { original: " really", replacement: "", reason: "" },
    ]);
    expect(text).toBe("I ask you, please act. It is bad, so please act.");
    expect(applied).toBe(2);
  });
  it("finds each edit in the text as written, not in words an earlier edit put in", () => {
    const { text } = applyEdits("The plan is bad.", [
      { original: "bad", replacement: "a bad plan", reason: "" },
      { original: "plan", replacement: "proposal", reason: "" },
    ]);
    expect(text).toBe("The proposal is a bad plan.");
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
    expect(o.applied).toBe(1);
  });
  it("leaves $ patterns alone", () => {
    const { text } = applyEdits("costs a lot", [{ original: "a lot", replacement: "$5's worth", reason: "" }]);
    expect(text).toBe("costs $5's worth");
  });
});
