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
  const sections = input.stats.topics.filter(t => t.kind === "policy_area").slice(0, 4).map(t => {
    const ask = t.asks[0];
    const brief = input.briefs.find(b => b.slug === t.slug);
    const paragraphs = [];
    if (ask) {
      const request = ask.label[0].toLowerCase() + ask.label.slice(1);
      const opening = t.slug === "health" ? "People writing through Democracy.io asked Congress" :
        t.slug === "education" ? "On education, letters urged Congress" : "Letters asked Congress";
      paragraphs.push(`${opening} to ${request}.`);
    }
    if (brief) paragraphs.push(brief.summary);
    const comparison = t.previous !== null && t.change === null ? `, compared with ${t.previous} the month before` : "";
    const details = [`People sent about ${t.letters} letters on this topic${comparison}.`];
    if (t.copyShare === 0) paragraphs.push("Few or no letters used shared text.");
    else if (t.copyShare === 100) details.push("Nearly all letters used shared text.");
    else if (t.copyShare !== null) details.push(`About ${t.copyShare}% of letters used shared text.`);
    if (t.copyShare !== 0) paragraphs.push(details.join(" "));
    return { heading: t.name, paragraphs, topic: t.slug, cite: !!brief };
  });
  return {
    headline: "Letters on the defense bill often shared wording but differed on what to do",
    dek: "Some letters asked Congress to vote against the bill while others sought changes to it.",
    sections,
  };
}
