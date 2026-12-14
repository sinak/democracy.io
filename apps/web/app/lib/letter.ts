// The letter an office receives: our greeting ("Dear Senator Durbin,"), the person's
// text, and a signed closing with their name and city, so staff see a finished letter
// from a constituent. Used by every send path (lib/send.server.ts), the length checks
// before a send (lib/potc.server.ts officeErrors) and the previews people see first.
//
// Privacy: only the copy handed to the office's form is signed. What we store
// (message_body) is the greeting and their text, never the signature block, so public
// letters, the topic tagger and a deleted account's leftovers carry no full name or city.

export const CLOSING = "Sincerely,";

/** A greeting at the start: "Dear Senator," / "To the Honorable Jane Doe:" / "Hello Rep. Kim," and the like. */
const GREETING_PREFIX = /^(?:dear|hello|hi|greetings|to the honou?rable)\b[^,:\n.!?]{0,40}[,:]\s*/i;
/** A line that is only a form of address: "Senator Durbin," "Rep. Kim," "Members of Congress:" */
const ADDRESS_LINE =
  /^(?:(?:the\s+)?(?:senators?|representatives?|congress(?:wo)?m[ae]n|congressmembers?|congressional representatives?|rep\.?|sen\.?|members? of congress|lawmakers|my legislators?)\b[^,:\n.!?]{0,40}|\[[^\]\n]{1,40}\])\s*[,:]\s*$/i;

/** A closing line on its own: "Sincerely," "Respectfully," "Thank you," and the like. */
const CLOSING_LINE =
  /^(?:(?:yours\s+)?sincerely(?:\s+yours)?|(?:very\s+)?respectfully(?:\s+yours)?|(?:with\s+)?(?:best|warm|kind|warmest|kindest)?\s*regards|best(?:\s+wishes)?|thank\s+you(?:\s+for\s+your\s+(?:time|consideration|service|attention|leadership))?|thanks|yours\s+truly|with\s+(?:gratitude|thanks|appreciation)|gratefully|cordially|(?:your\s+|a\s+concerned\s+)?constituent)\s*[,.!]?$/i;

/** "[Your name]", "<NAME>", "{City, State}", "Your Name": a spot for the sender's details. */
const PLACEHOLDER_LINE =
  /^(?:[[<{(]\s*(?:your\s+|sender'?s?\s+)?(?:full\s+|first\s+|last\s+|printed\s+)?(?:name|signature|city|state|town|address|zip(?:\s*code)?|email|phone)\b[^\]>})\n]{0,40}[\]>})]|your\s+(?:full\s+)?name|your\s+city(?:,?\s*state)?)\s*$/i;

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

/** For comparing names and places: case, accents and punctuation don't matter; any script does. */
const norm = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Whether `text` (normalized) begins with the whole word(s) `word` (normalized). */
const startsWithWord = (text: string, word: string) => Boolean(word) && (text === word || text.startsWith(`${word} `));

/**
 * The person's text without a greeting of its own (each office gets ours), and without
 * template placeholders for their details at the end ("[Your Name]", "[City, State]").
 */
export function withoutGreeting(text: string): string {
  let t = text.replace(/\r\n/g, "\n").trim();
  const nl = t.indexOf("\n");
  const first = nl === -1 ? t : t.slice(0, nl);
  if (ADDRESS_LINE.test(first.trim()) && nl !== -1) {
    t = t.slice(nl + 1).trim();
  } else {
    const m = GREETING_PREFIX.exec(t);
    // "Dear Senator, please fund the clinics." keeps "please fund the clinics." (capitalized).
    if (m && t.length > m[0].length) {
      const rest = t.slice(m[0].length).replace(/^\n+/, "");
      t = rest.charAt(0).toUpperCase() + rest.slice(1);
    }
  }
  return stripPlaceholders(t);
}

function stripPlaceholders(t: string): string {
  const lines = t.split("\n");
  while (lines.length > 1 && PLACEHOLDER_LINE.test(lines[lines.length - 1].trim())) lines.pop();
  return lines.join("\n").trimEnd();
}

/**
 * Signs the text: adds "Sincerely," with the name and city, or finishes a closing the
 * text already has. Text that already ends with the person's name gets only the city.
 */
export function signed(text: string, signer: Signer, place: string): string {
  const name = fullName(signer);
  const t = stripPlaceholders(text.trim());
  if (!name) return t;
  const lines = t.split("\n");
  const last = lines[lines.length - 1].trim();
  const before = lines.length > 1 ? lines[lines.length - 2].trim() : "";
  const tail = [name, place].filter(Boolean).join("\n");
  // "Sincerely," with nothing under it.
  if (CLOSING_LINE.test(last)) return `${t}\n${tail}`;

  const n = norm(name);
  const l = norm(last.replace(/^[-–—~\s]+/, ""));
  const p = norm(place);
  // Signed with their name and city on separate lines, or on one ("Jo Rivera, Chicago, IL").
  if (p && l === p && norm(before).includes(n)) return t;
  if (startsWithWord(l, n)) return p && !l.includes(p) && l === n ? `${t}\n${place}` : t;
  // Signed after a closing with a short form of their name: "Jo", "Ms. Rivera", "Dr. Jo Rivera", "— Jo".
  const short = last.length <= 60 && (startsWithWord(l, norm(signer.firstName)) || l.split(" ").includes(norm(signer.lastName)));
  if (short && CLOSING_LINE.test(before)) return p && !l.includes(p) ? `${t}\n${place}` : t;
  return `${t}\n\n${CLOSING}\n${tail}`;
}

/** What we keep of a letter (message_body): the office's greeting and the person's text, unsigned. */
export function storedBody(greeting: string, text: string): string {
  return `${greeting}\n\n${withoutGreeting(text)}`;
}

/** The whole letter an office gets. */
export function letterBody(greeting: string, text: string, signer: Signer, place: string): string {
  return `${greeting}\n\n${signed(withoutGreeting(text), signer, place)}`;
}

/** A stored letter as shown in public (campaign pages): without the office's greeting. */
export function publicText(body: string): string {
  return body.replace(/^Dear [^\n]*,\n\n/, "");
}

/**
 * A campaign letter as supporters preview it: their own greeting line and placeholders
 * dropped, and the signature we'll add shown with placeholders. `tail` is what we add
 * after `body`; `attached` when it goes straight under the letter's own closing.
 */
export function letterPreview(text: string): { body: string; tail: string; attached: boolean } {
  const body = withoutGreeting(text);
  const out = signed(body, { firstName: "[Your", lastName: "name]" }, "[Your city, state]").split("\n");
  const lines = body.split("\n");
  let k = 0;
  while (k < lines.length && k < out.length && lines[k] === out[k]) k++;
  return { body: lines.slice(0, k).join("\n").trimEnd(), tail: out.slice(k).join("\n").replace(/^\n+/, ""), attached: k < out.length && out[k] !== "" };
}
