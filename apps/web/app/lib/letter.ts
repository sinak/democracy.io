// The letter an office receives: our greeting ("Dear Senator Durbin,"), the person's
// text, and a signed closing with their name and city, so staff see a finished letter
// from a constituent. Used by every send path (lib/send.server.ts) and by the length
// checks that run before a send (lib/potc.server.ts officeErrors).

export const CLOSING = "Sincerely,";

/** "Dear …," or "To the Honorable …" on a line of its own: we replace it with the office's own greeting. */
const GREETING_LINE = /^(?:dear|to the honou?rable)\b[^\n]{0,100}$/i;

/** A closing line on its own: "Sincerely," "Respectfully," "Thank you," and the like. */
const CLOSING_LINE =
  /^(?:(?:yours\s+)?sincerely(?:\s+yours)?|(?:very\s+)?respectfully(?:\s+yours)?|(?:with\s+)?(?:best|warm|kind|warmest|kindest)?\s*regards|best(?:\s+wishes)?|thank\s+you(?:\s+for\s+your\s+(?:time|consideration|service|attention))?|thanks|yours\s+truly|with\s+(?:gratitude|thanks|appreciation)|gratefully|cordially|your\s+constituent|a\s+concerned\s+constituent)\s*[,.!]?$/i;

/** "[Your name]", "<NAME>", "Your Name", "{name}": a spot for the sender's name. */
const NAME_PLACEHOLDER = /^(?:\[[^\]\n]{1,40}\]|<[^>\n]{1,40}>|\{[^}\n]{1,40}\}|your\s+(?:full\s+)?name)$/i;

export interface Signer {
  firstName: string;
  lastName: string;
}

/** "Chicago, IL" from an address; just the state when the city is missing. */
export function placeLine(a: { cityName?: string; stateAbbreviation?: string } | undefined, state?: string): string {
  const st = a?.stateAbbreviation ?? state ?? "";
  const city = a?.cityName?.trim();
  return city ? `${city}, ${st}`.replace(/,\s*$/, "") : st;
}

function fullName(s: Signer): string {
  return `${s.firstName.trim()} ${s.lastName.trim()}`.trim();
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The person's text without a greeting line of its own (ours replaces it). */
export function withoutGreeting(text: string): string {
  const t = text.replace(/\r\n/g, "\n").trim();
  const nl = t.indexOf("\n");
  const first = (nl === -1 ? t : t.slice(0, nl)).trim();
  if (nl !== -1 && GREETING_LINE.test(first)) return t.slice(nl + 1).trim();
  return t;
}

/**
 * Signs the text: adds "Sincerely," with the name and city, or finishes a closing the
 * text already has. Text that already ends with the person's name gets only the city.
 */
export function signed(text: string, signer: Signer, place: string): string {
  const name = fullName(signer);
  const t = text.trim();
  const lines = t.split("\n");
  const last = lines[lines.length - 1].trim();
  const before = lines.length > 1 ? lines[lines.length - 2].trim() : "";
  const tail = [name, place].filter(Boolean).join("\n");
  if (!name) return t;
  // "Sincerely," with nothing under it.
  if (CLOSING_LINE.test(last)) return `${t}\n${tail}`;
  // "Sincerely,\n[Your name]": fill the spot in.
  if (NAME_PLACEHOLDER.test(last)) return [...lines.slice(0, -1), tail].join("\n");
  // Already signed with their name and city.
  if (place && norm(last) === norm(place) && norm(before).includes(norm(name))) return t;
  // Already signed with their own name.
  if (norm(last) === norm(name) || (norm(last).includes(norm(name)) && last.length <= name.length + 20)) {
    return place && norm(last) !== norm(place) ? `${t}\n${place}` : t;
  }
  // Signed "Sincerely,\nName, City": leave it as the person wrote it.
  if (CLOSING_LINE.test(before) && norm(last).startsWith(norm(signer.firstName)) && last.length <= 80) return t;
  return `${t}\n\n${CLOSING}\n${tail}`;
}

/** The whole letter an office gets. */
export function letterBody(greeting: string, text: string, signer: Signer, place: string): string {
  return `${greeting}\n\n${signed(withoutGreeting(text), signer, place)}`;
}

/**
 * A stored letter as shown in public (campaign pages): no greeting, and no signature
 * block, whose full name and city the public view never shows.
 */
export function publicText(body: string): string {
  let t = body.replace(/^Dear [^\n]*,\n\n/, "");
  const lines = t.split("\n");
  // Our signature ends "Name\nCity, ST" (or just "ST").
  const last = lines[lines.length - 1]?.trim() ?? "";
  if (lines.length >= 3 && /^(?:[^\n,]{1,60}, )?[A-Z]{2}$/.test(last)) {
    const closing = lines[lines.length - 3].trim();
    if (CLOSING_LINE.test(closing)) t = lines.slice(0, -3).join("\n").trimEnd();
    else t = lines.slice(0, -2).join("\n").trimEnd();
  }
  return t;
}

/**
 * A campaign letter as supporters preview it: their own greeting line dropped, and the
 * signature we'll add shown with placeholders. `tail` is what we add after `body`.
 */
export function letterPreview(text: string): { body: string; tail: string; attached: boolean } {
  const body = withoutGreeting(text);
  const out = signed(body, { firstName: "[Your", lastName: "name]" }, "[Your city, state]").split("\n");
  const lines = body.split("\n");
  let k = 0;
  while (k < lines.length && k < out.length && lines[k] === out[k]) k++;
  // attached: the tail goes straight under the letter's own closing, in the same paragraph.
  return { body: lines.slice(0, k).join("\n").trimEnd(), tail: out.slice(k).join("\n").replace(/^\n+/, ""), attached: k < out.length && out[k] !== "" };
}
