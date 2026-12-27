// Used both in the local seed and by mock-services when an editor starts over.
export function reportReply(kind, input) {
  if (kind === "letter_ask") {
    if (/medicaid/i.test(input.message)) return { position: "for", label: "Restore Medicaid funding" };
    if (/clinic/i.test(input.message)) return { position: "for", label: "Expand rural clinic funding" };
    if (/amend/i.test(input.message)) return { position: "change", label: "Amend the defense bill" };
    if (/defense/i.test(input.message)) return { position: "against", label: "Vote against the defense bill" };
    if (/meal/i.test(input.message)) return { position: "for", label: "Expand school meal funding" };
    return { position: "none", label: null };
  }
  if (kind !== "monthly_report") return null;
  const sections = input.stats.topics.filter(t => t.kind === "policy_area").slice(0, 3).map(t => ({
    heading: t.name,
    paragraphs: [
      `People sent ${t.letters} letters on this topic.` +
      (t.copyShare === null ? "" : ` About ${t.copyShare}% used shared text.`),
      ...(t.asks.length ? [`The leading request was to ${t.asks[0].label[0].toLowerCase()}${t.asks[0].label.slice(1)}. It appeared in about ${t.asks[0].letters} letters.`] : []),
    ],
    topic: t.slug,
    cite: input.briefs.some(b => b.slug === t.slug),
  }));
  return {
    headline: "Shared wording shaped the month’s letters on defense",
    dek: "Requests on the defense bill stood out among the letters sent through Democracy.io.",
    sections,
  };
}
