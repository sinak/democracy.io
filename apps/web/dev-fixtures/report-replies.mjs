// Used both in the local seed and by mock-services when an editor starts over.
export function reportReply(kind, input) {
  if (kind === "letter_ask") {
    if (/medicaid/i.test(input.message)) return { label: "Restore Medicaid funding" };
    if (/clinic/i.test(input.message)) return { label: "Expand rural clinic funding" };
    if (/amend/i.test(input.message)) return { label: "Amend the defense bill" };
    if (/defense/i.test(input.message)) return { label: "Vote against the defense bill" };
    if (/meal/i.test(input.message)) return { label: "Expand school meal funding" };
    return { label: null };
  }
  if (kind !== "monthly_report") return null;
  const sections = input.stats.topics.filter(t => t.kind === "policy_area").slice(0, 3).map(t => {
    const ask = t.asks[0];
    const brief = input.briefs.find(b => b.slug === t.slug);
    const paragraphs = [];
    if (brief) paragraphs.push(brief.summary);
    if (ask) paragraphs.push(`About ${ask.letters} letters asked Congress to ${ask.label[0].toLowerCase()}${ask.label.slice(1)}.`);
    if (t.copyShare !== null) {
      const amount = t.copyShare === 0 ? "Few or no letters" : t.copyShare === 100 ? "Nearly all" : `About ${t.copyShare}%`;
      paragraphs.push(`${amount} used shared text.`);
    }
    if (!paragraphs.length) paragraphs.push(`People sent about ${t.letters} letters on this topic.`);
    return { heading: t.name, paragraphs, topic: t.slug, cite: !!brief };
  });
  return {
    headline: "Letters on the defense bill often used shared wording, while requests on health varied",
    dek: "Requests on the defense bill stood out among the letters sent through Democracy.io.",
    sections,
  };
}
