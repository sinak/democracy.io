// Used both in the local seed and by mock-services when an editor starts over.
export function reportReply(kind, input) {
  if (kind === "letter_ask") {
    if (/grid/i.test(input.message)) return { label: "Fund grid repairs" };
    if (/medicaid/i.test(input.message)) return { label: "Restore Medicaid funding" };
    if (/clinic/i.test(input.message)) return { label: "Expand rural clinic funding" };
    if (/amend/i.test(input.message)) return { label: "Amend the defense bill" };
    if (/defense/i.test(input.message)) return { label: "Vote against the defense bill" };
    if (/meal/i.test(input.message)) return { label: "Expand school meal funding" };
    return { label: null };
  }
  if (kind !== "monthly_report") return null;
  const health = input.briefs.find(b => b.slug === "health");
  return {
    headline: "People writing about health asked Congress to restore Medicaid funding",
    dek: "The largest campaign asked Congress to vote against the defense bill.",
    sections: [
      { group: "written", topic: "health", heading: "Clinic grants and Medicaid", cite: !!health,
        paragraphs: [
          "In letters people wrote themselves, health care led the requests. People sent 110 letters on the subject through Democracy.io.",
          "We count letters sent from campaign pages and matching pasted letters as campaigns. Other letters with text count as written by the sender.",
          ...(health ? [health.summary] : []),
        ] },
      { group: "campaign", topic: "armed-forces-and-national-security", heading: "A vote against the defense bill", cite: false,
        paragraphs: ["A copied letter asked Congress to vote against the defense bill. It accounted for 225 letters."] },
      { group: "campaign", topic: "education", heading: "School meals", cite: false,
        paragraphs: ["A campaign for more school meal funding drew 60 letters."] },
    ],
  };
}
