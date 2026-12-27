// A rounded endpoint cannot establish that every letter or no letter matched.
export function copyShareText(share: number) {
  if (share === 0) return "few or no";
  if (share === 100) return "nearly all";
  return `about ${share}%`;
}

export function copySentence(share: number, topic?: string) {
  const amount = copyShareText(share);
  const group = topic ? `${topic} letters` : "letters";
  const of = share === 0 || share === 100 ? " " : " of ";
  return amount[0].toUpperCase() + amount.slice(1) + of + group + " used shared text.";
}
