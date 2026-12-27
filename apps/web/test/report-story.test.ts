import { expect, it } from "vitest";
import { storyProblems, type Story } from "../app/lib/report-story.server";
import type { ReportStats, TopicCount } from "../app/lib/report-stats.server";

const health: TopicCount = {
  name: "Health", slug: "health", kind: "policy_area", letters: 50, previous: 100,
  change: -50, share: 25, states: [], asks: [],
};
const stats = {
  total: 200, previous: 180, states: [],
  topics: [health, { ...health, name: "Education", slug: "education", letters: 100, previous: 50, change: 100, share: 50 }],
};

function report(written = stats): ReportStats {
  return {
    month: "2027-01", hasUnknown: false, total: 360,
    written: { ...written, change: written.previous >= 50 ? Math.round(100 * (written.total / written.previous - 1)) : null },
    campaign: { total: 160, previous: 80, change: 100, campaigns: [
      { name: "Protect local clinics", area: "Health", letters: 65, kind: "Copied letter" },
    ], topics: [{ ...health, letters: 120, share: 75, previous: 80, change: 50 }] },
  };
}

function check(sentence: string, brief = "", topic = "health", data = stats) {
  const story: Story = {
    headline: "", dek: "", sections: [{ group: "written", heading: "Requests", topic, paragraphs: [sentence], cite: !!brief }],
    briefs: brief ? [{ slug: topic, summary: brief, sources: [] }] : [],
  };
  return storyProblems(report(data), story);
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
  expect(check(text, "", "")).not.toEqual([]);
  const overall = { ...stats, previous: 100, topics: [health] };
  expect(check(text, "", "health", overall)).not.toEqual([]);
  expect(storyProblems(report(overall), { headline: "Sender-written letters doubled.", dek: "Sender-written letters doubled.", sections: [], briefs: [] })).toEqual([]);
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
  expect(check("Education had 90 letters. Health had 50 of the 200 letters in 2027.", "", "health", data)).not.toEqual([]);
  expect(check("Health had 50 letters in 2027.", "", "health", data)).toEqual([]);
});

it.each(["The public flooded Congress", "Letters urged a vote and swayed Congress.", "One letter asked",
  "Congress scheduled a vote.", "The House blocked the bill.", "The Senate confirmed the nominee.",
  "A committee blocked the measure.", "The president vetoed the bill.", "The president signed the bill.",
  "Congress repealed the law."])("rejects %s", text => {
  expect(check(text).join(" ")).toContain(text);
});

it.each(["Americans with Disabilities Act", "first quarter", "fiscal quarter", "Letters asked the Senate to block the bill.",
 "Letters asked the Senate to block ...",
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
    sections: [{ group: "written", heading: "Health", topic: "health", paragraphs: ["Letters concerned the bill."], cite: true }],
    briefs: [{ slug: "health", summary: "The Senate passed the bill 65 to 34.", sources: [] }] };
  expect(storyProblems(report(), story)).toEqual([]);
  expect(storyProblems(report(), { ...story, headline: "The president vetoed the bill" }).join(" ")).toContain("vetoed");
  story.sections[0].cite = false;
  expect(storyProblems(report(), story).join(" ")).toContain("passed");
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

it("recognizes the whole request when its subject is also a topic name", () => {
  const data = { ...stats, topics: [{ ...health, name: "Insulin", asks: [{ label: "Cut insulin costs in half", letters: 15 }] }] };
  expect(check("Letters asked Congress to cut insulin costs in half.", "", "health", data)).toEqual([]);
});

it("matches the lead to the chamber and bill in the linked news", () => {
  const data = { ...stats, topics: [{ ...health, asks: [{ label: "Support H.R. 1234", letters: 10 }] }] };
  const story: Story = {
    headline: "The U.S. Senate passed H.R. 1234", dek: "",
    sections: [{ group: "written", heading: "Health", topic: "health", paragraphs: ["Letters concerned the bill."], cite: true }],
    briefs: [],
  };
  const checkLead = (summary: string) => storyProblems(report(data), { ...story, briefs: [{ slug: "health", summary, sources: [] }] });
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
    // In another topic's section only the name makes it true.
    expect(check(text), text).toEqual([]);
    expect(check(text.replace("Education ", "")), text).not.toEqual([]);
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
    expect(storyProblems(report(small), { headline: "", dek: "", [field]: text, sections: [], briefs: [] })).not.toEqual([]);
});

it("allows overall comparisons starting at 50 and keeps a small topic from borrowing them", () => {
  const data = { ...stats, total: 100, previous: 50, topics: [{ ...health, letters: 40, previous: 20, change: null }] };
  expect(check("Letters doubled.", "", "", data)).toEqual([]);
  expect(check("Letters are doubling.", "", "", data)).toEqual([]);
  expect(check("Letters were up 100%.", "", "", data)).toEqual([]);
  for (const headline of ["Health letters doubled.", "Health letters were up 100%."])
    expect(storyProblems(report(data), { headline, dek: "", sections: [], briefs: [] })).not.toEqual([]);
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
  const lead = (summary: string) => storyProblems(report(), {
    headline: "Health requests", dek: timing,
    sections: [{ group: "written", topic: "health", heading: "Health", paragraphs: [timing], cite: true }],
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
  const lead = (dek: string, summary = "The House passed the defense bill 231 to 196.") => storyProblems(report(), {
    headline: "Health requests", dek, briefs: [{ slug: "health", summary, sources: [] }],
    sections: [{ group: "written", topic: "health", heading: "Health", paragraphs: ["Letters covered funding."], cite: true }],
  });
  for (const dek of ["Letters asked Congress to vote against the defense bill the House passed in January.",
    "Letters asked Congress to reject the bill, in the same month the House passed it."]) {
    expect(lead(dek), dek).toEqual([]);
    expect(lead(dek, "The Senate passed the defense bill."), dek).not.toEqual([]);
  }
  expect(lead("Letters asked the House to act on the defense bill the Senate passed.")).not.toEqual([]);
});

it("rejects claims of originality", () => {
  for (const text of ["Most letters used their own wording.", "People wrote in their own words.", "Health letters were written individually."])
    expect(check(text), text).not.toEqual([]);
  expect(check("Congress should run its own review.")).toEqual([]);
});

it("asks for repeated sections on a topic to be merged", () => {
  const section = (topic: string) => ({ group: "written" as const, heading: "Requests", topic, paragraphs: ["Letters covered funding."], cite: false });
  const story = (...topics: string[]) => storyProblems(report(), { headline: "", dek: "", briefs: [], sections: topics.map(section) });
  expect(story("health", "education", "")).toEqual([]);
  expect(story("health", "education", "health").join(" ")).toContain("Merge the sections on Health");
});

function sectionProblems(text: string, group: Story["sections"][number]["group"], topic = "health") {
  return storyProblems(report(), { headline: "", dek: "", briefs: [], sections: [
    { group, topic, heading: "Requests", paragraphs: [text], cite: false },
  ] });
}

it.each([
  ["written", "People sent 50 letters.", "People sent 120 letters."],
  ["campaign", "People sent 120 letters.", "People sent 50 letters."],
  ["written", "Campaign letters rose 50%.", "Letters rose 50%."],
  ["campaign", "Sender-written letters fell 50%.", "Letters fell 50%."],
  ["written", "The campaign drew 65 letters.", "People sent 65 letters."],
  ["campaign", "The largest campaign drew 65 letters.", "People wrote 65 sender-written letters."],
  ["written", "People sent 50 letters and 120 campaign letters.", "People sent 120 letters and 50 campaign letters."],
  ["written", "Health drew 50 letters.", "Education drew 50 letters."],
  ["written", "People wrote 50 letters themselves.", "People wrote 120 letters themselves."],
  ["written", "Letters people wrote themselves focused on clinics.", "People used their own words."],
  ["written", "People wrote themselves about clinic funding.", "People wrote original letters."],
  ["campaign", "People sent 120 campaign letters.", "People wrote 120 campaign letters themselves."],
  ["campaign", "Campaign letters focused on clinics.", "These were letters people wrote themselves."],
  ["campaign", "Letters people wrote themselves on Health numbered 50.", "Letters people wrote themselves on Health numbered 120."],
  ["campaign", "Letters people wrote themselves on Health differed from campaign letters.", "Letters people wrote themselves were campaign letters."],
  ["campaign", "People asked Congress to protect local clinics.", "Protect local clinics was the top request."],
  ["campaign", "Campaign letters asked Congress to act.", "Many people raised the issue independently."],
  ["campaign", "People sent campaign letters about clinics.", "Many people raised the issue on their own."],
  ["campaign", "The campaign asked Congress to act.", "The campaign was organized by the Example Guild."],
  ["", "Health drew 120 campaign letters.", "Health drew 120 letters."],
  ["", "Campaign letters about Health rose 50%.", "Health letters rose 50%."],
] as const)("scopes a %s section to supported claims in %s", (group, good, bad) => {
  expect(sectionProblems(good, group), good).toEqual([]);
  expect(sectionProblems(bad, group).join(" "), bad).toContain(bad);
});

it.each([
  ["A total of 360 letters included requests.", "People sent 360 campaign letters."],
  ["People sent 360 letters in total.", "People sent 360 letters."],
  ["People sent 160 campaign letters.", "People sent 160 letters."],
  ["People sent 200 letters they wrote themselves.", "People sent 200 campaign letters."],
  ["Campaign letters doubled.", "Letters doubled."],
  ["Campaign letters rose 100%.", "Letters rose 100%."],
  ["The campaign drew 65 letters.", "People sent 65 sender-written letters."],
  ["People sent campaign letters about clinics.", "Many people independently raised the issue in campaign letters."],
  ["Letters people wrote themselves concerned clinics.", "Campaign letters were letters people wrote themselves."],
  ["People sent 200 sender-written letters and 160 campaign letters.", "People sent 160 sender-written letters and 200 campaign letters."],
])("requires attribution sentence by sentence in leads and overviews for %s", (good, bad) => {
  for (const field of ["headline", "dek", "overview"]) {
    const evaluate = (text: string) => field === "overview" ? sectionProblems(text, "", "")
      : storyProblems(report(), { headline: "", dek: "", sections: [], briefs: [], [field]: text });
    expect(evaluate(good), good).toEqual([]);
    expect(evaluate(bad), bad).not.toEqual([]);
  }
});

it("allows a topic once per group, and checks the lead threshold in that group", () => {
  const section = { heading: "Health", topic: "health", paragraphs: ["Letters concerned clinics."], cite: false };
  const story: Story = { headline: "Campaign letters focused on Health.", dek: "", briefs: [],
    sections: [{ ...section, group: "written" }, { ...section, group: "campaign" }] };
  expect(storyProblems(report(), story)).toEqual([]);
  const headline = "Sender-written letters focused on Health.";
  expect(storyProblems(report(), { ...story, headline }).join(" ")).toContain("100 letters");
  expect(storyProblems(report({ ...stats, topics: [health] }), { ...story, headline })).toEqual([]);
  expect(storyProblems(report(), { ...story, sections: [...story.sections, story.sections[1]] }).join(" ")).toContain("Merge");
  expect(sectionProblems("Campaigns focused on clinics. People sent 120 letters.", "written")).not.toEqual([]);
});

it("keeps topic names available when checking doubling outside a topic section", () => {
  expect(sectionProblems("Campaign letters doubled.", "", "")).toEqual([]);
  expect(sectionProblems("Health campaign letters doubled.", "", "")).not.toEqual([]);
  expect(sectionProblems("Health campaign letters rose 50%.", "", "")).toEqual([]);
});

it("distinguishes a request for oversight from a claim of independent participation", () => {
  expect(sectionProblems("Campaign letters asked Congress for an independent review.", "campaign")).toEqual([]);
  expect(sectionProblems("Campaign letters came from many independent writers.", "campaign")).not.toEqual([]);
});

it("doesn't take campaign finance for the campaign group", () => {
  const data = { ...stats, topics: [{ ...health, asks: [{ label: "Limit campaign spending", letters: 35 }] }] };
  expect(check("In 35 letters, people asked Congress to limit campaign spending.", "", "health", data)).toEqual([]);
  expect(check("In 35 campaign letters, people asked Congress to limit spending.", "", "health", data)).not.toEqual([]);
});

// Sentences the model filed in trial runs, with invented counts.
it.each([
  ["In the campaign group, 1,150 letters asked for a vote against the defense bill, while letters people wrote themselves most often asked to protect Medicaid funding, at 165.", ["1,150", "165"], ["165", "1,150"]],
  ["In the campaign group, 1,270 letters fell under Armed Forces and National Security, while in letters people wrote themselves Health led with 415.", ["1,270", "415"], ["145", "105"]],
  ["In letters people wrote themselves, 60 of the 145 in Armed Forces and National Security sought a war powers resolution on Iran.", ["60", "145"], ["35", "1,270"]],
  ["In letters people wrote themselves, 85 asked senators to vote against the SAVE Act and 70 asked them to support it.", ["85", "70"], ["70", "95"]],
] as const)("lets a lead cite a request in its own group: %s", (text, counts, wrong) => {
  const defense = { ...health, name: "Armed Forces and National Security", slug: "defense", previous: null, change: null };
  const votes = { ...health, name: "Government Operations and Politics", slug: "government", previous: null, change: null };
  const data = report({ total: 1705, previous: 0, states: [], topics: [
    { ...health, letters: 415, asks: [{ label: "Protect Medicaid funding", letters: 165 }] },
    { ...defense, letters: 145, asks: [{ label: "Pass a war powers resolution on Iran", letters: 60 }] },
    { ...votes, letters: 240, asks: [{ label: "Vote against the SAVE Act", letters: 85 }, { label: "Support the SAVE Act", letters: 70 }] },
  ] });
  data.campaign.topics = [
    { ...defense, letters: 1270, asks: [{ label: "Vote against the defense bill", letters: 1150 }, { label: "Pass a war powers resolution on Iran", letters: 35 }] },
    { ...votes, letters: 155, asks: [{ label: "Vote against the SAVE Act", letters: 95 }] }, { ...health, letters: 105 },
  ];
  const problems = (dek: string) => storyProblems(data, { headline: "", dek, sections: [], briefs: [] }).filter(p => p.startsWith("Unsupported"));
  expect(problems(text)).toEqual([]);
  counts.forEach((count, i) => expect(problems(text.replace(count, wrong[i])), `${count} as ${wrong[i]}`).not.toEqual([]));
});

it("lets the most common request in a group lead even when its topic is small", () => {
  const topics = [{ ...health, letters: 60, asks: [{ label: "Protect Medicaid funding", letters: 15 }] },
    { ...health, slug: "welfare", name: "Social Welfare", letters: 45, asks: [{ label: "Protect Social Security benefits", letters: 25 }, { label: "Expand housing aid", letters: 10 }] }];
  const lead = (headline: string) => storyProblems(report({ ...stats, topics }), { headline, dek: "", sections: [], briefs: [] });
  expect(lead("Letters people wrote themselves asked to protect Social Security benefits")).toEqual([]);
  expect(lead("Letters people wrote themselves asked to expand housing aid").join(" ")).toContain("Social Welfare");
  expect(lead("Letters people wrote themselves focused on Social Welfare").join(" ")).toContain("Social Welfare");
});

it("rejects an order of events that monthly counts cannot show", () => {
  const brief = "The House passed the defense bill.";
  expect(check("Letters asked for a no vote after the House passed the bill.", brief)).not.toEqual([]);
  expect(check("Letters asked for a no vote in the same month that the House passed the bill.", brief)).toEqual([]);
});

it("reads a count in the dek with the bill named in the headline", () => {
  const data = report({ ...stats, topics: [{ ...health, name: "Elections", letters: 240, asks: [
    { label: "Vote against the SAVE Act", letters: 85 }, { label: "Support the SAVE Act", letters: 70 }] }] });
  const lead = (dek: string) => storyProblems(data, { headline: "Letters asked for opposite votes on the SAVE Act", dek, sections: [], briefs: [] });
  expect(lead("Letters people wrote themselves split on the bill, with 85 asking for a no vote and 70 asking for support.")).toEqual([]);
  expect(lead("Letters people wrote themselves asked for votes against the SAVE Act (85 letters) and for it (70 letters).")).toEqual([]);
  expect(lead("Letters people wrote themselves split on the bill, with 80 asking for a no vote.")).not.toEqual([]);
});

it("pairs opposed and backed with the right request", () => {
  const data = report({ ...stats, topics: [{ ...health, name: "Elections", letters: 240, asks: [
    { label: "Vote against the SAVE Act", letters: 85 }, { label: "Support the SAVE Act", letters: 70 }] }] });
  const lead = (dek: string) => storyProblems(data, { headline: "", dek, sections: [], briefs: [] });
  expect(lead("Among letters people wrote themselves, 85 opposed the SAVE Act and 70 backed it.")).toEqual([]);
  expect(lead("Among letters people wrote themselves, 70 opposed the SAVE Act.")).not.toEqual([]);
  expect(lead("Among letters people wrote themselves, 85 backed the SAVE Act.")).not.toEqual([]);
});

it("scopes figures on each side of ahead of", () => {
  const data = report({ ...stats, topics: [{ ...health, letters: 60, asks: [{ label: "Protect Medicaid funding", letters: 15 }] },
    { ...health, slug: "welfare", name: "Social Welfare", letters: 45, asks: [{ label: "Protect Social Security benefits", letters: 25 }] }] });
  const lead = (a: number, b: number) => storyProblems(data, { headline: "", sections: [], briefs: [],
    dek: `In letters people wrote themselves, ${a} sought to protect Social Security benefits, ahead of the ${b} that asked to protect Medicaid funding under Health.` });
  expect(lead(25, 15)).toEqual([]);
  expect(lead(15, 25)).not.toEqual([]);
});

it("rejects claims that a group made only one request", () => {
  for (const text of ["Campaign letters asked for one thing, a vote against the bill.", "Campaign letters on the bill all opposed it.",
    "Campaign letters asked only for a vote against the bill.", "Campaign letters made a single request."])
    expect(sectionProblems(text, "campaign"), text).not.toEqual([]);
  expect(sectionProblems("Campaign letters most often asked for a vote against the bill.", "campaign")).toEqual([]);
  expect(sectionProblems("The same request came first in letters people wrote themselves on Health.", "campaign")).toEqual([]);
});

it("allows most often in a lead only for the most common request in that group", () => {
  const topics = [{ ...health, letters: 415, asks: [{ label: "Protect Medicaid funding", letters: 165 }] },
    { ...health, slug: "defense", name: "Armed Forces", letters: 145, asks: [{ label: "Pass a war powers resolution on Iran", letters: 60 }] }];
  const lead = (dek: string) => storyProblems(report({ ...stats, topics }), { headline: "", dek, sections: [], briefs: [] });
  expect(lead("Letters people wrote themselves most often asked to protect Medicaid funding.")).toEqual([]);
  expect(lead("Letters people wrote themselves on Armed Forces most often asked for a war powers resolution on Iran.")).toEqual([]);
  expect(lead("Letters people wrote themselves most often asked for a war powers resolution on Iran.")).not.toEqual([]);
  expect(lead("Letters people wrote themselves put a war powers resolution on Iran first, at 60 letters.")).not.toEqual([]);
  expect(lead("Letters people wrote themselves put protecting Medicaid funding first, at 165 letters.")).toEqual([]);
});

it.each([
  ["opposite requests", "Among Health letters, 85 opposed the SAVE Act and 70 backed it.", "Among Health letters, 70 opposed the SAVE Act and 85 backed it."],
  ["the topic in a comparison", "Health drew 120 campaign letters, compared with 200 sender-written letters.", "Health drew 120 campaign letters, compared with 400 sender-written letters."],
  ["alongside", "Health drew 120 campaign letters, alongside 200 sender-written letters.", "Health drew 200 campaign letters, alongside 200 sender-written letters."],
  ["a share", "Health accounted for 50% of sender-written letters.", "Health accounted for 100% of sender-written letters."],
  ["a change", "Health saw a 100% increase in sender-written letters.", "Health saw a 50% increase in sender-written letters."],
  ["this month and last", "Health letters numbered 200 this month and 100 last month.", "Health letters numbered 100 this month and 200 last month."],
  ["the month before", "Health letters rose to 200, compared with 100 the month before.", "Health letters fell to 100, compared with 200 the month before."],
])("keeps each figure to what it measures: %s", (_, good, bad) => {
  const data = report({ ...stats, total: 400, topics: [{ ...health, letters: 200, previous: 100, change: 100, share: 50,
    asks: [{ label: "Vote against the SAVE Act", letters: 85 }, { label: "Support the SAVE Act", letters: 70 }] }] });
  const problems = (text: string) => storyProblems(data, { headline: "", dek: "", briefs: [],
    sections: [{ group: "written", topic: "health", heading: "Requests", paragraphs: [text], cite: false }] });
  expect(problems(good)).toEqual([]);
  expect(problems(bad)).not.toEqual([]);
});

it("carries the topic across a comparison in a lead", () => {
  const data = report({ ...stats, total: 400, topics: [{ ...health, letters: 200 }] });
  const lead = (dek: string) => storyProblems(data, { headline: "", dek, sections: [], briefs: [] });
  expect(lead("Health drew 120 campaign letters, compared with 200 sender-written letters.")).toEqual([]);
  expect(lead("Health drew 120 campaign letters, compared with 400 sender-written letters.")).not.toEqual([]);
});

it("counts letters, never people", () => {
  for (const text of ["Campaign letters came from 120 different people.", "On Health, 120 people separately called on Congress to act.", "Letters came from 120 constituents."])
    expect(sectionProblems(text, "campaign"), text).not.toEqual([]);
  expect(sectionProblems("People sent 120 campaign letters. Many people raised the issue independently.", "", "")).not.toEqual([]);
  expect(sectionProblems("People sent 120 letters.", "campaign")).toEqual([]);
});

it("accepts supported lines the model often files", () => {
  const data = report({ ...stats, total: 210, topics: [{ ...health, letters: 60, asks: [{ label: "Protect Medicaid funding", letters: 15 }] },
    { ...health, slug: "welfare", name: "Social Welfare", letters: 45, asks: [{ label: "Protect Social Security benefits", letters: 25 }] }] });
  data.campaign.topics.push({ ...health, slug: "environment", name: "Environment", letters: 130, asks: [{ label: "Protect the Endangered Species Act", letters: 95 }] });
  const filed = (dek: string, paragraph = "Letters covered funding.") => storyProblems(data, { headline: "Letters people wrote themselves most often sought protection for Social Security benefits",
    dek, briefs: [], sections: [{ group: "campaign", topic: "health", heading: "Requests", paragraphs: [paragraph], cite: false }] });
  expect(filed("In letters people wrote themselves, Health drew more letters overall, with 60.")).toEqual([]);
  expect(filed("In letters people wrote themselves, Health drew more letters overall, with 210.")).not.toEqual([]);
  expect(filed("Among letters people wrote themselves, 25 under Social Welfare sought that protection.")).toEqual([]);
  expect(filed("", "Protecting the Endangered Species Act drew 95 campaign letters under Environment.")).toEqual([]);
  expect(filed("", "Protecting the Endangered Species Act drew 120 campaign letters under Environment.")).not.toEqual([]);
});

it("tells a tax credit from credit for an outcome", () => {
  expect(check("Letters asked for a tax credit, and the tax credit request came second.")).toEqual([]);
  expect(check("Letters deserve credit for the vote.")).not.toEqual([]);
  expect(check("The vote was credited to letters.")).not.toEqual([]);
});

it.each([
  ["Health drew 120 campaign letters, including 35 asking to fund clinics.", "Health drew 120 campaign letters, including 85 asking to protect Medicaid."],
  ["Among letters people wrote themselves on Health, 85 opposed the SAVE Act and 70 backed it.", "Among letters people wrote themselves on Health, 70 opposed the SAVE Act and 85 backed it."],
  ["In letters people wrote themselves on Health, 85 asked Congress to vote against the SAVE Act.", "In letters people wrote themselves on Health, 70 asked Congress to vote against the SAVE Act."],
  ["Of 120 campaign letters on Health, 35 asked to fund clinics.", "All 120 campaign letters on Health asked to fund clinics."],
  ["The 120 campaign letters on Health most often asked to fund clinics.", "The 120 campaign letters on Health asked to fund clinics."],
  ["Health drew 120 campaign letters and 200 sender-written letters.", "Health drew 120 campaign letters and 400 sender-written letters."],
  ["Health letters made up 50% of sender-written letters.", "Sender-written letters made up 50% of Health letters."],
  ["Health letters rose to 200 from 100.", "Health letters rose to 100 from 200."],
  ["Health drew 200 letters, compared with 100 in December.", "Health drew 100 letters, compared with 200 in December."],
  ["Letters asked Congress to independently review the budget.", "Letters came from 120 local residents who raised it by themselves."],
])("accepts %s but not %s", (good, bad) => {
  const data = report({ ...stats, total: 400, topics: [{ ...health, letters: 200, previous: 100, change: 100, share: 50,
    asks: [{ label: "Vote against the SAVE Act", letters: 85 }, { label: "Vote for the SAVE Act", letters: 70 }, { label: "Protect Medicaid", letters: 85 }] }] });
  data.campaign.topics[0].asks = [{ label: "Fund clinics", letters: 35 }];
  const problems = (text: string) => storyProblems(data, { headline: "", dek: "", briefs: [],
    sections: [{ group: "written", topic: "health", heading: "Requests", paragraphs: [text], cite: false }] });
  expect(problems(good)).toEqual([]);
  expect(problems(bad)).not.toEqual([]);
});

it.each([
  ["85 urged senators to reject the SAVE Act and 70 urged them to pass it.", "70 urged senators to reject the SAVE Act and 85 urged them to pass it."],
  ["Unlike letters people wrote themselves, campaign letters on Health numbered 120.", "Unlike letters people wrote themselves, campaign letters on Health numbered 200."],
  ["Campaign letters on Health drew 120 letters, fewer than letters people wrote themselves.", "Campaign letters on Health drew 200 letters, more than letters people wrote themselves."],
  ["California sent 65 letters on Health.", "On Health, 65 letters asked to expand clinic hours."],
  ["Letters asked Congress to protect voters' access to mail ballots.", "Letters asked Congress to listen to voters."],
  ["Letters asked Congress to fund grassroots clinics.", "Letters showed grassroots support for clinics."],
  ["Health drew 200 letters.", "Health drew 200 letters from different people."],
  ["Health drew 200 letters.", "On Health, 200 families wrote letters."],
])("accepts the line %s but not %s", (good, bad) => {
  const data = report({ ...stats, total: 400, topics: [{ ...health, letters: 200, states: [{ state: "CA", letters: 65 }],
    asks: [{ label: "Vote against the SAVE Act", letters: 85 }, { label: "Support the SAVE Act", letters: 70 },
      { label: "Protect voters' access to mail ballots", letters: 40 }, { label: "Fund grassroots clinics", letters: 25 }] }] });
  const problems = (text: string) => storyProblems(data, { headline: "", dek: "", briefs: [],
    sections: [{ group: "written", topic: "health", heading: "Requests", paragraphs: [text], cite: false }] });
  expect(problems(good)).toEqual([]);
  expect(problems(bad)).not.toEqual([]);
});

it("calls votes opposite only when letters took both sides of one measure", () => {
  const lead = (headline: string, second: string) => {
    const data = report({ ...stats, topics: [{ ...health, asks: [{ label: "Vote against the SAVE Act", letters: 30 }, { label: second, letters: 20 }] }] });
    return storyProblems(data, { headline, dek: "", briefs: [], sections: [{ group: "written", topic: "health", heading: "Requests", paragraphs: ["Letters covered funding."], cite: false }] });
  };
  expect(lead("Letters ask for opposite votes on the SAVE Act", "Support the SAVE Act")).toEqual([]);
  expect(lead("Letters ask for opposite votes on the SAVE Act and Iran war powers", "Pass a war powers resolution on Iran")).not.toEqual([]);
});

it("reads counts after a bill and names for the written group in lead sentences", () => {
  const data = report({ ...stats, total: 1705, topics: [{ ...health, letters: 415, asks: [{ label: "Protect Medicaid funding", letters: 165 }] }] });
  data.campaign.total = 1495;
  data.campaign.topics = [{ ...health, slug: "defense", name: "Defense", letters: 1270, asks: [{ label: "Vote against the defense bill", letters: 1150 }] }];
  const lead = (dek: string) => storyProblems(data, { headline: "", dek, briefs: [], sections: [{ group: "written", topic: "health", heading: "Requests", paragraphs: ["Letters covered funding."], cite: false }] });
  expect(lead("Campaign letters asked for a vote against the defense bill 1,150 times.")).toEqual([]);
  expect(lead("Campaign letters asked for a vote against the defense bill 1,250 times.")).not.toEqual([]);
  expect(lead("Campaign letters on Defense totaled 1,270, while people writing themselves put Health first with 415 letters.")).toEqual([]);
  expect(lead("Campaign letters on Defense leaned the other way, toward the defense bill.")).not.toEqual([]);
});
