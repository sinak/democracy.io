import { expect, it } from "vitest";
import { storyProblems, type Story } from "../app/lib/report-story.server";
import type { ReportStats, TopicCount } from "../app/lib/report-stats.server";

const health: TopicCount = {
  name: "Health", slug: "health", kind: "policy_area", letters: 50, previous: 100,
  change: -50, share: 25, copyShare: 0, states: [], asks: [],
};
const stats: ReportStats = {
  month: "2027-01", total: 200, previous: 180, copyShare: null, states: [],
  topics: [health, { ...health, name: "Education", slug: "education", letters: 100, previous: 50, change: 100, share: 50 }],
};

function check(sentence: string, brief = "", topic = "health", data = stats) {
  const story: Story = {
    headline: "", dek: "", sections: [{ heading: "Requests", topic, paragraphs: [sentence], cite: !!brief }],
    briefs: brief ? [{ slug: topic, summary: brief, sources: [] }] : [],
  };
  return storyProblems(data, story);
}

it("points to the word and its own sentence for each correction", () => {
  const errors = check("Letters covered taxes. Three letters mentioned schools. One letter asked.");
  for (const [word, sentence] of [["Three", "Three letters mentioned schools."], ["One", "One letter asked."]]) {
    const error = errors.find(e => e.includes(sentence));
    expect(error?.replace(sentence, "")).toContain(word);
    expect(error).not.toContain("Letters covered taxes.");
  }
});

it.each([
  ["nearly doubled", 85], ["about doubled", 85], ["almost doubled", 85], ["nearly double", 85],
  ["doubled", 95], ["more than doubled", 101],
] as const)("checks %s against published changes", (phrase, threshold) => {
  const text = `Letters ${phrase}.`;
  const withChange = (change: number) => ({ ...stats, topics: [{ ...health, change }] });
  expect(check(text, "", "health", withChange(threshold))).toEqual([]);
  expect(check(text, "", "health", withChange(threshold - 1))).not.toEqual([]);
  expect(check(text)).not.toEqual([]);
});

it("checks the upper bound and permits overall changes only outside topic sections", () => {
  const text = "Letters doubled.";
  for (const [change, valid] of [[115, true], [116, false]] as const)
    expect(check(text, "", "health", { ...stats, topics: [{ ...health, change }] }).length === 0).toBe(valid);
  expect(check(text, "", "")).toEqual([]);
  const overall = { ...stats, previous: 100, topics: [health] };
  expect(check(text, "", "health", overall)).not.toEqual([]);
  expect(storyProblems(overall, { headline: text, dek: text, sections: [], briefs: [] })).toEqual([]);
});

it.each([
  "The House passed the annual defense bill 231 to 196",
  "The House passed the annual defense bill 231-196",
  "The House passed the annual defense act 231 to 196",
  "The House passed the annual defense act 231-196",
])("recognizes a cited tally in %s", text => {
  expect(check(text, "The tally was 231 to 196.")).toEqual([]);
  expect(check(text, "There was a vote.")).not.toEqual([]);
});

it("does not authorize a section number from a tally", () => {
  expect(check("Section 230", "230 to 200")).not.toEqual([]);
});

it("scopes counts and signed changes to the relevant topics", () => {
  const education = { ...stats.topics[1], letters: 90, change: 80, share: 45 };
  const data = { ...stats, topics: [health, education] };
  for (const text of ["90 letters", "321 letters", "2027 letters", "Letters were up 50%.", "Letters rose 50%."])
    expect(check(text, "The vote was 321 to 99.", "health", data), text).not.toEqual([]);
  expect(check("Letters were down 100%.", "", "education")).not.toEqual([]);
  expect(check("Letters were down 50%.")).toEqual([]);
  expect(check("Education had 90 letters. Health had 50 of the 200 letters in 2027.", "", "health", data)).toEqual([]);
});

it.each(["The public flooded Congress", "Letters urged a vote and swayed Congress.", "One letter asked",
  "None of the Health letters used shared text", "no letters used shared text", "None used shared text.", "No letters used shared text.",
  "Congress scheduled a vote.", "The House blocked the bill.", "The Senate confirmed the nominee.",
  "A committee blocked the measure.", "The president vetoed the bill.", "The president signed the bill.",
  "Congress repealed the law."])("rejects %s", text => {
  expect(check(text).join(" ")).toContain(text);
});

it.each(["Americans with Disabilities Act", "first quarter", "fiscal quarter", "Letters asked the Senate to block the bill.",
  "Nonetheless, some used shared text.", "Letters asked the Senate to block ...",
  ..."lands land health school schools broadcasting media housing transit safety debt library libraries service services comment interest option sector education university universities works record records domain funding law".split(" ").map(word => "The public " + word),
])("allows %s", text => expect(check(text)).toEqual([]));

it("does not borrow a doubling from a second topic named in the section", () => {
  expect(check("Education had 90 letters. Health letters doubled.").join(" ")).toContain("No published change");
});

it("checks exact signed changes even if a share has the same magnitude", () => {
  const positive = { ...stats, topics: [{ ...health, change: 50, share: 50 }] };
  expect(check("down 50%", "", "health", positive)).not.toEqual([]);
  expect(check("up 50%", "", "health", positive)).toEqual([]);
  expect(check("up 50%")).not.toEqual([]);
  expect(check("Letters rose 50%.", "Spending rose 50%.")).not.toEqual([]);
  expect(check("down 50%")).toEqual([]);
});

it("requires the named topic's own legal references", () => {
  const education = { ...stats.topics[1], asks: [{ label: "Repeal Section 230", letters: 15 }] };
  const scoped = { ...stats, topics: [health, education] };
  expect(check("Section 230", "", "health", scoped)).not.toEqual([]);
  expect(check("Education letters mentioned Section 230.", "", "health", scoped)).toEqual([]);
});

const campaign = { ...stats, topics: [{ ...health, copyShare: 80,
  asks: [{ label: "Protect clinic funding", letters: 20 }, { label: "Support H.R. 1234", letters: 10 },
    { label: "Pass S. Res. 12", letters: 5 }] }] };

it.each([
  "About 80% of letters used shared text, not individual wording.",
  "About 80% of letters to the U.S. Senate used shared text.",
  "About 80% of letters on H.R. 1234 used shared text.",
  "About 80% of letters on S. Res. 12 used shared text.",
  "About 80% of letters to Sen. Example used shared text.",
  "About 80% of letters about Dr. Example used shared text.",
])("keeps a disclosure together in %s", text => expect(check(text, "", "health", campaign)).toEqual([]));

it.each(["About 80% of letters did not use shared text.", "About 80% of letters never used shared text.",
  "About 80% of letters used individual wording, not shared text.", "About 80% of letters didn't use shared text.",
  "About 80% concerned funding. Some used shared text."])("rejects a missing or negated disclosure in %s", text => {
  expect(check(text, "", "health", campaign).join(" ")).toContain("State that");
});

it.each(["Protect clinic funding", "H.R. 1234", "HR 1234", "S. Res. 12"])("requires disclosure for %s in the lead and overall sections", text => {
  for (const field of ["headline", "dek"]) {
    const errors = storyProblems(campaign, { headline: "", dek: "", [field]: text, sections: [], briefs: [] });
    expect(errors.join(" ")).toMatch(/Health.*shared text/);
  }
  expect(check(text, "", "", campaign).join(" ")).toContain("State that");
  expect(check(text + ". About 80% of letters used shared text.", "", "", campaign)).toEqual([]);
});

it("allows the previous month as a date only", () => {
  expect(check("December 2026")).toEqual([]);
  expect(check("Letters rose from December 2026 to January 2027.")).toEqual([]);
  for (const text of ["2026 letters", "2026 requests", "November 2026", "December 2026 letters"])
    expect(check(text), text).not.toEqual([]);
});

it("distinguishes requested action from legislative events and checks the lead against cited news", () => {
  expect(check("Letters asked that the rule be rejected")).toEqual([]);
  expect(check("Letters asked that the rule be rejected. The bill passed.")).not.toEqual([]);
  const story: Story = { headline: "The Senate passed the bill", dek: "The Senate passed the bill 65 to 34.",
    sections: [{ heading: "Health", topic: "health", paragraphs: ["Letters concerned the bill."], cite: true }],
    briefs: [{ slug: "health", summary: "The Senate passed the bill 65 to 34.", sources: [] }] };
  expect(storyProblems(stats, story)).toEqual([]);
  expect(storyProblems(stats, { ...story, headline: "The president vetoed the bill" }).join(" ")).toContain("vetoed");
  story.sections[0].cite = false;
  expect(storyProblems(stats, story).join(" ")).toContain("passed");
});

it.each(["Protect net zero targets", "Cut insulin costs in half", "End double taxation"])("allows quantities only inside the published name %s", label => {
  const named = { ...stats, topics: [{ ...health, name: label }] };
  const requested = { ...stats, topics: [{ ...health, asks: [{ label, letters: 5 }] }] };
  for (const data of [named, requested]) {
    for (const text of [label, '“' + label + '”', 'Letters asked to ' + label.toLowerCase() + '.'])
      expect(check(text, "", "health", data)).toEqual([]);
    expect(check(label + " in half the letters.", "", "health", data)).not.toEqual([]);
  }
  expect(check(label)).not.toEqual([]);
});

it("does not infer an upper bound from a hidden numerator", () => {
  expect(check("Few or no letters used shared text.")).toEqual([]);
  expect(check("Under 5% used shared text.")).not.toEqual([]);
});

it("keeps negation scoped to the claim about wording", () => {
  for (const text of ["About 80% of letters used shared text, and none addressed schools.",
    "About 80% of letters used shared text, not individual wording."])
    expect(check(text, "", "health", campaign), text).toEqual([]);
  for (const text of ["Shared text was not used in about 80% of letters.", "About 80% of letters did not rely on shared wording.",
    "About 80% of letters weren’t copies.", "About 80% of letters used no shared text."])
    expect(check(text, "", "health", campaign).join(" "), text).toContain("State that");
});

it("recognizes a named bill even without the action verb, and keeps longer bill numbers distinct", () => {
  const data = { ...stats, topics: [{ ...health, copyShare: 80, asks: [
    { label: "Support the SAVE Act", letters: 15 }, { label: "Oppose H.R. 1234", letters: 10 },
  ] }] };
  expect(check("The SAVE Act drew letters.", "", "", data).join(" ")).toContain("State that");
  expect(check("Oppose H.R. 12345", "", "", data).join(" ")).not.toContain("State that");
});

it("recognizes the whole request when its subject is also a topic name", () => {
  const data = { ...stats, topics: [{ ...health, name: "Insulin", asks: [{ label: "Cut insulin costs in half", letters: 15 }] }] };
  expect(check("Letters asked Congress to cut insulin costs in half.", "", "health", data)).toEqual([]);
});

it("matches the lead to the chamber and bill in the linked news", () => {
  const data = { ...stats, topics: [{ ...health, asks: [{ label: "Support H.R. 1234", letters: 10 }] }] };
  const story: Story = {
    headline: "The U.S. Senate passed H.R. 1234", dek: "",
    sections: [{ heading: "Health", topic: "health", paragraphs: ["Letters concerned the bill."], cite: true }],
    briefs: [],
  };
  const checkLead = (summary: string) => storyProblems(data, { ...story, briefs: [{ slug: "health", summary, sources: [] }] });
  expect(checkLead("The House passed H.R. 1234.").join(" ")).toContain("passed");
  expect(checkLead("The Senate passed H.R. 9999.").join(" ")).toContain("passed");
  expect(checkLead("The Senate passed HR 1234.")).toEqual([]);
});

it("reads made up as a share, not an increase", () => {
  expect(check("Health made up 25% of all letters.")).toEqual([]);
  expect(check("Health letters make up 25% of the total.")).toEqual([]);
  expect(check("Health made up 24% of all letters.")).not.toEqual([]);
  expect(check("Health letters were up 25%.")).not.toEqual([]);
});

it("distinguishes a compound such as income-driven from a causal claim", () => {
  expect(check("Letters covered school meals and restoring income-driven loan repayment.")).toEqual([]);
  expect(check("This was a letter-driven vote.")).not.toEqual([]);
  expect(check("Letters have driven the vote.")).not.toEqual([]);
});

it("holds double and doubles to the same change as doubled", () => {
  for (const text of ["Education letters double", "Education mail doubles"]) {
    expect(check(text, "", "education"), text).toEqual([]);
    expect(check(text), text).not.toEqual([]);
  }
});

it.each(["up 125%", "Letters were up 125%.", "Letters more than doubled.", "Letters nearly doubled.",
  "Letters almost doubled.", "Letters about doubled.", "Letters doubled.", "Letters double.", "The count doubles.",
  "Letters are doubling."])("requires a published base of 50 for %s", text => {
  const total = text.includes("125") || text.includes("more than") ? 45 : 40;
  const small = { ...stats, total, previous: 20, topics: [{ ...health, letters: total, previous: 20, change: null }] };
  for (const topic of ["health", ""]) {
    expect(check(text, "", topic, small)).not.toEqual([]);
    expect(check(`Letters rose from 20 to ${total}.`, "", topic, small)).toEqual([]);
  }
  for (const field of ["headline", "dek"])
    expect(storyProblems(small, { headline: "", dek: "", [field]: text, sections: [], briefs: [] })).not.toEqual([]);
});

it("allows overall comparisons starting at 50 and keeps a small topic from borrowing them", () => {
  const data = { ...stats, total: 100, previous: 50, topics: [{ ...health, letters: 40, previous: 20, change: null }] };
  expect(check("Letters doubled.", "", "", data)).toEqual([]);
  expect(check("Letters are doubling.", "", "", data)).toEqual([]);
  expect(check("Letters were up 100%.", "", "", data)).toEqual([]);
  for (const headline of ["Health letters doubled.", "Health letters were up 100%."])
    expect(storyProblems(data, { headline, dek: "", sections: [], briefs: [] })).not.toEqual([]);
});

it("uses the overall base for a 125% increase", () => {
  const data = { ...stats, total: 45, previous: 20, topics: [] };
  expect(check("Letters were up 125%.", "", "", data)).not.toEqual([]);
  expect(check("Letters were up 125%.", "", "", { ...data, total: 180, previous: 80 })).toEqual([]);
});

it("distinguishes opposing requests from an uncited decision", () => {
  expect(check("Some letters called for the bill to be rejected. Others asked Congress to pass it.")).toEqual([]);
  expect(check("Some letters called for a vote. The bill was rejected.")).not.toEqual([]);
});

it("allows cited same-month timing without inferring sequence or motive", () => {
  const brief = "The Senate opened debate on the bill and voted.";
  const timing = "Letters asked Congress to pass the bill in the same month that the Senate opened debate.";
  expect(check(timing, brief)).toEqual([]);
  expect(check(timing)).not.toEqual([]);
  const lead = (summary: string) => storyProblems(stats, {
    headline: "Health requests", dek: timing,
    sections: [{ topic: "health", heading: "Health", paragraphs: [timing], cite: true }],
    briefs: [{ slug: "health", summary, sources: [] }],
  });
  expect(lead(brief)).toEqual([]);
  expect(lead("Congress opened debate on the bill.").join(" ")).toContain("opened debate");
  expect(check("Letters arrived after the vote.", brief)).not.toEqual([]);
  expect(check("People wrote through Democracy.io in response to the vote.", brief)).not.toEqual([]);
});

it("attributes letters to the people who sent them", () => {
  expect(check("People sent letters through Democracy.io.")).toEqual([]);
  for (const text of ["Democracy.io sent letters.", "Democracy.io carried letters.", "Democracy.io wrote letters."])
    expect(check(text), text).not.toEqual([]);
});

it.each(["Half the letters concerned schools.", "Letters came in twice as often.", "Two letters asked for a vote."])(
  "rejects quantities written out in %s", text => expect(check(text).join(" ")).toContain("Use digits"),
);

it("matches a lead's event to the institution that acted, not one the letters addressed", () => {
  const lead = (dek: string, summary = "The House passed the defense bill 231 to 196.") => storyProblems(stats, {
    headline: "Health requests", dek, briefs: [{ slug: "health", summary, sources: [] }],
    sections: [{ topic: "health", heading: "Health", paragraphs: ["Letters covered funding."], cite: true }],
  });
  for (const dek of ["Letters asked Congress to vote against the defense bill the House passed in January.",
    "Letters asked Congress to reject the bill, in the same month the House passed it."]) {
    expect(lead(dek), dek).toEqual([]);
    expect(lead(dek, "The Senate passed the defense bill."), dek).not.toEqual([]);
  }
  expect(lead("Letters asked the House to act on the defense bill the Senate passed.")).not.toEqual([]);
});

it("matches words for a shared text share to the topic they describe", () => {
  const share = (copyShare: number | null) => ({ ...stats, topics: [{ ...health, copyShare }, { ...stats.topics[1], copyShare: 0 }] });
  for (const none of ["Few or no letters used shared text.", "Few or no letters on Health used shared text."]) {
    expect(check(none, "", "health", share(0)), none).toEqual([]);
    for (const n of [10, 40, null]) expect(check(none, "", "health", share(n)), none + n).not.toEqual([]);
  }
  expect(check("Few or no letters on Education used shared text.", "", "health", share(10))).toEqual([]);
  expect(check("Nearly all letters used shared text.", "", "health", share(100))).toEqual([]);
  expect(check("About 90% used shared text. Nearly all letters used shared text.", "", "health", share(90))).not.toEqual([]);
  expect(check("Few or no letters used shared text.", "", "", { ...stats, copyShare: 20 })).not.toEqual([]);
  expect(check("Few or no letters used shared text.", "", "", { ...stats, copyShare: 0 })).toEqual([]);
});

it("asks for a shared text share once, in the topic's own section", () => {
  const data = { ...stats, topics: [{ ...health, copyShare: 20 }, { ...stats.topics[1], copyShare: 90 }] };
  const story = (education: string, ...more: Story["sections"]): Story => ({ headline: "", dek: "", briefs: [], sections: [
    { heading: "Health", topic: "health", paragraphs: ["Education had more letters."], cite: false },
    { heading: "Education", topic: "education", paragraphs: [education], cite: false }, ...more,
  ] });
  expect(storyProblems(data, story("About 90% of letters used shared text."))).toEqual([]);
  expect(storyProblems(data, story("Letters covered schools.")).join(" ")).toContain("Education section");
  const alone = story("");
  alone.sections.pop();
  expect(storyProblems(data, alone).join(" ")).toContain("about 90%");
});

it("does not call letters without shared text original", () => {
  for (const text of ["Most letters used their own wording.", "People wrote in their own words.", "Health letters were written individually."])
    expect(check(text), text).not.toEqual([]);
  expect(check("Congress should run its own review.")).toEqual([]);
});

it("asks for repeated sections on a topic to be merged", () => {
  const section = (topic: string) => ({ heading: "Requests", topic, paragraphs: ["Letters covered funding."], cite: false });
  const story = (...topics: string[]) => storyProblems(stats, { headline: "", dek: "", briefs: [], sections: topics.map(section) });
  expect(story("health", "education", "")).toEqual([]);
  expect(story("health", "education", "health").join(" ")).toContain("Merge the sections on Health");
});
