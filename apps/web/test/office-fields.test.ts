import { expect, it } from "vitest";
import { applyEdits } from "../app/lib/applied-edits";
import { fillFields, officeFields, unknownField } from "../app/lib/office-fields";
import { letterPreview, personalization } from "../app/lib/letter";
import { officeErrors, type LegislatorForm } from "../app/lib/potc.server";

const office = { firstName: "A", lastName: "B", state: "IL", chamber: "house" } as const;
const house = officeFields(office);
const senate = officeFields({ ...office, chamber: "senate" });

it("fills only office fields, including mixed case and adjacent punctuation", () => {
  expect(fillFields("[Member], [title] [LAST_NAME]! ([Full_Name]) [CHAMBER]/[state]. [Your Name] [UNKNOWN]", senate))
    .toBe("Senator B, Senator B! (Senator A B) U.S. Senate/Illinois. [Your Name] [UNKNOWN]");
  expect(fillFields("[MEMBER] in the [CHAMBER]", house)).toBe("Representative B in the U.S. House of Representatives");
  expect(fillFields("[MEMBER] of [STATE]", officeFields({ ...office, state: "DC" }))).toBe("Delegate B of District of Columbia");
  expect(fillFields("[TITLE]", officeFields({ ...office, state: "PR" }))).toBe("Resident Commissioner");
  expect(unknownField("[state] [NAME] [Your Name] [City, State] [REP_NAME]")).toBe("[REP_NAME]");
  expect(letterPreview("Act for\n[STATE]\n[Your Name]\n[City, State]").body).toBe("Act for\n[STATE]");
});

it("counts the filled letter and subject against each office's limits", () => {
  const form: LegislatorForm = { bioguideId: "A", supported: true, defunct: false, elements: [
    { value: "$MESSAGE", maxLength: 40, optionsHash: null },
    { value: "$SUBJECT", maxLength: 12, optionsHash: null },
  ] };
  const check = (fields: typeof house) => officeErrors([form], [{ bioguideId: "A", name: "A", greeting: "Dear A,", fields }],
    "Please ask the [CHAMBER].", {}, { subject: "[MEMBER]" });
  expect(check(senate)).toEqual([]);
  expect(check(house)).toEqual([expect.stringContaining("subject"), expect.stringContaining("characters")]);
});

it("keeps office fields intact through AI edits, even edits inside a token", () => {
  const draft = "Please [TITLE] [LAST_NAME], act for [state] and [state].";
  for (const [original, replacement] of [["TITLE", "MEMBER"], ["[LAST_NAME]", ""], ["[state] and [state]", "[state]"], ["act", "[TITLE] act"]]) {
    expect(applyEdits(draft, [{ original, replacement, reason: "" }])).toEqual({ text: draft, applied: 0 });
  }
  expect(applyEdits(draft, [{ original: "act", replacement: "vote", reason: "" }]).text).toContain("vote for [state]");
});

it("classifies unfilled subjects and letters, ignoring whitespace, greetings and signatures", () => {
  const template = { subject: "Vote for [STATE]", letter_text: "Dear [MEMBER],\nSupport our schools in [STATE].\nSincerely,\n[Your Name]" };
  const classify = (message: string, subject = template.subject) => personalization(template, message, subject, { firstName: "First", lastName: "Last" });
  expect(classify("Support our schools in [STATE].")).toBe("written");
  expect(classify("Dear Senator,\n\nSupport   our schools\nin [STATE].\nRespectfully,\nFirst Last\nCity, IL")).toBe("written");
  expect(classify("I teach here.\n\nSupport our schools in [STATE].")).toBe("added");
  expect(classify("Support our public schools in [STATE].")).toBe("added");
  expect(classify("Support our schools in [STATE]. I teach here.")).toBe("added");
  expect(classify("Fund our schools in [STATE].")).toBe("changed");
  expect(classify("Support our schools in [STATE].", "A different subject")).toBe("changed");
});
