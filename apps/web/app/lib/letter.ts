// The letter an office receives: our greeting ("Dear Senator Durbin,"), the person's
// text, and a signed closing with their name and city, so staff see a finished letter
// from a constituent. Used by every send path (lib/send.server.ts), the length checks
// before a send (lib/potc.server.ts officeErrors) and the previews people see first.
//
// Privacy: only the copy handed to the office's form is signed. What we store
// (message_body) is the greeting and their text, never the signature block, so public
// letters, the topic tagger and a deleted account's leftovers carry no full name or city.

export const CLOSING = "Sincerely,";

/**
 * A greeting at the start: "Dear Senator," / "To the Honorable Jane Doe:" / "Hello Rep. Kim," and
 * the like. A period only after a title or initial ("Sen.", "J."), so a sentence never matches.
 */
const GREETING_PREFIX = /^(?:dear|hello|hi|greetings|to the honou?rable|to whom it may concern)\b(?:[^,:\n.!?]|(?<=\b(?:sen|rep|mr|mrs|ms|dr|hon|jr|sr|[a-z]))\.){0,40}[,:]\s*/i;
/** The start of a line that is only a form of address: "Senator Durbin," "Rep. Kim," "Members of Congress:" */
const ADDRESS_TITLE =
  /^(?:the\s+)?(?:senators?|representatives?|congress(?:wo)?m[ae]n|congressmembers?|congressional representatives?|rep\.|rep|sen\.|sen|members? of congress|lawmakers|my legislators?|honou?rable|delegates?|del\.|resident commissioner)(?![\p{L}])/iu;

/** "Senator Durbin," "Rep. Jane Q. Doe," "Members of Congress:" "[Legislator]," but not "Senators should fund our clinics," */
function isAddressLine(line: string): boolean {
  const l = line.trim();
  if (/^\[[^\]\n]{1,40}\]\s*[,:]$/.test(l)) return true;
  const m = ADDRESS_TITLE.exec(l);
  if (!m || !/[,:]$/.test(l)) return false;
  // After the title, only a name: up to four capitalized words or initials.
  const rest = l.slice(m[0].length, -1).trim();
  return rest === "" || /^(?:\p{Lu}[\p{L}'’-]*\.?\s*){1,4}$/u.test(rest);
}

/** A closing line on its own: "Sincerely," "Respectfully," "Thank you," and the like. */
const CLOSING_LINE =
  /^(?:(?:yours\s+)?sincerely(?:\s+yours)?|(?:very\s+)?respectfully(?:\s+yours)?|(?:with\s+)?(?:best|warm|kind|warmest|kindest)?\s*regards|best(?:\s+wishes)?|thank\s+you(?:\s+for\s+your\s+(?:time|consideration|service|attention|leadership))?|thanks|yours\s+truly|with\s+(?:gratitude|thanks|appreciation)|gratefully|cordially|(?:your\s+|a\s+concerned\s+)?constituent)\s*[,.!]?$/i;

/** One detail of the sender's: "name", "full name", "city", "ZIP code", "phone number". */
const DETAIL = String.raw`(?:your\s+|sender'?s?\s+)?(?:full\s+|first\s+|last\s+|printed\s+|street\s+|home\s+)?(?:name|signature|city|state|town|address|zip(?:\s*code)?|e-?mail(?:\s+address)?|phone(?:\s+number)?)`;
/** "[Your name]", "<NAME>", "{City, State}", "[Name], [City]", "Your Name": a line that is only spots for the sender's details. */
const PLACEHOLDER_LINE = new RegExp(
  String.raw`^(?:[[<{(]\s*${DETAIL}(?:\s*(?:,|/|and|&)\s*${DETAIL})*\s*[\]>})][,\s]*)+$|^your\s+(?:full\s+)?name$|^your\s+city(?:,?\s*state)?$`,
  "i",
);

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
  // A template can stack two ("Members of Congress:\nDear Senator,"); drop each in turn.
  for (let i = 0; i < 3; i++) {
    const next = dropGreeting(t);
    if (next === t) break;
    t = next;
  }
  return stripPlaceholders(t);
}

function dropGreeting(text: string): string {
  let t = text;
  const nl = t.indexOf("\n");
  const first = nl === -1 ? t : t.slice(0, nl);
  if (isAddressLine(first) && nl !== -1) {
    t = t.slice(nl + 1).trim();
  } else {
    const m = GREETING_PREFIX.exec(t);
    // "Dear Senator, please fund the clinics." keeps "please fund the clinics." (capitalized
    // unless the word has capitals of its own, like "iPads").
    if (m && t.length > m[0].length) {
      const rest = t.slice(m[0].length).replace(/^\n+/, "");
      t = /^[a-z]+(?![\p{L}])/u.test(rest) ? rest.charAt(0).toUpperCase() + rest.slice(1) : rest;
    } else if (nl !== -1 && /^dear\s+[^\n.!?,:]{1,50}$/i.test(first.trim()) && first.trim().split(/\s+/).length <= 5) {
      // "Dear Senator" on a line of its own, without a comma.
      t = t.slice(nl + 1).trim();
    }
  }
  return t;
}

function stripPlaceholders(t: string): string {
  const lines = t.trimEnd().split("\n");
  const gone = (l: string) => !l.trim() || PLACEHOLDER_LINE.test(l.trim());
  while (lines.length > 1 && gone(lines[lines.length - 1])) lines.pop();
  return lines.join("\n").trimEnd();
}

/** The text with nothing but template spots for the sender's details: "[Your full name]". */
export function substantive(text: string): string {
  const lines = withoutGreeting(text).split("\n");
  // A closing left with nothing above it ("Sincerely," after the placeholders went) isn't a message either.
  while (lines.length && (!lines[lines.length - 1].trim() || CLOSING_LINE.test(lines[lines.length - 1].trim()))) lines.pop();
  const t = lines.join("\n").trim();
  return PLACEHOLDER_LINE.test(t) ? "" : t;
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
  // The line above the last that has text ("Sincerely,\n\nJo" still counts as signed).
  let b = lines.length - 2;
  while (b >= 0 && !lines[b].trim()) b--;
  const before = b >= 0 ? lines[b].trim() : "";
  const tail = [name, place].filter(Boolean).join("\n");
  // "Sincerely," with nothing under it.
  if (CLOSING_LINE.test(last)) return `${t}\n${tail}`;

  const n = norm(name);
  const l = norm(last.replace(/^[-–—~\s]+/, ""));
  const p = norm(place);
  // Signed with their name and city on separate lines, or on one ("Jo Rivera, Chicago, IL").
  if (p && l === p && norm(before).includes(n)) return t;
  // … or the city with the state spelled out: "Jo Rivera\nChicago, Illinois".
  const city = norm(place.split(",")[0] ?? "");
  if (city && city !== p && startsWithWord(l, city) && last.length <= 60 && norm(before).includes(n)) return t;
  // Their name alone on the last line, or with their city: "Jo Rivera" / "Jo Rivera, Chicago, IL".
  if (l === n) return p ? `${t}\n${place}` : t;
  if (p && l === `${n} ${p}`) return t;
  // Signed after a closing with a short form of their name: "Jo", "Ms. Rivera", "Dr. Jo Rivera", "— Jo".
  // A sentence ("Will you vote yes?") is never a signature, even when it starts with their name.
  const short =
    last.length <= 60 &&
    l.split(" ").length <= 5 &&
    !sentenceEnd(last) &&
    (startsWithWord(l, norm(signer.firstName)) || l.split(" ").includes(norm(signer.lastName)));
  if (short && (CLOSING_LINE.test(before) || /^[-–—~]/.test(last))) return p && !l.includes(p) ? `${t}\n${place}` : t;
  return `${t}\n\n${CLOSING}\n${tail}`;
}

/** Ends like a sentence ("… these lands."), not like a name with an initial ("Jo R."). */
const sentenceEnd = (l: string) => /[!?]$/.test(l) || (/\.$/.test(l) && !/(?:^|\s)\p{L}\.$/u.test(l));

/** Whether a short line names the signer: "Jo Rivera", "Jo M. Rivera", "Ms. Rivera", "— Jo", "Jo R., Chicago". */
function namesSigner(line: string, signer: Signer): boolean {
  const l = norm(line.replace(/^[-–—~\s]+/, ""));
  const words = l.split(" ");
  return line.trim().length <= 80 && (startsWithWord(l, norm(signer.firstName)) || words.includes(norm(signer.lastName)) || words.includes(norm(signer.firstName)));
}

/**
 * The text without a signature block of the person's own: the lines under a closing
 * ("Sincerely,\nJo M. Rivera\nChicago, IL"), or a last line or two naming them. The
 * closing itself stays. The office gets their signature as written (letterBody); we keep
 * this, so a public letter never shows more than the first name and state they chose.
 */
export function withoutSignature(text: string, signer: Signer): string {
  const lines = text.split("\n");
  const filled = lines.map((l, i) => [l.trim(), i] as const).filter(([l]) => l);
  // Under a closing: up to three short lines, none a sentence of the letter ("P.S. …").
  for (let k = filled.length - 2; k >= Math.max(0, filled.length - 4); k--) {
    if (!CLOSING_LINE.test(filled[k][0])) continue;
    const under = filled.slice(k + 1).map(([l]) => l);
    if (under.every((l) => l.length <= 80 && l.split(/\s+/).length <= 8 && !/^p\.?\s?s\b/i.test(l))) {
      return lines.slice(0, filled[k][1] + 1).join("\n").trimEnd();
    }
    break;
  }
  // No closing: a last line with their name (and maybe one more line under it with the place).
  const n = filled.length;
  if (n >= 2 && namesSigner(filled[n - 1][0], signer) && filled[n - 1][0].split(/\s+/).length <= 6 && !sentenceEnd(filled[n - 1][0])) {
    return lines.slice(0, filled[n - 1][1]).join("\n").trimEnd();
  }
  if (n >= 3 && namesSigner(filled[n - 2][0], signer) && filled[n - 2][0].split(/\s+/).length <= 6 && !sentenceEnd(filled[n - 2][0]) && filled[n - 1][0].length <= 40 && !sentenceEnd(filled[n - 1][0])) {
    return lines.slice(0, filled[n - 2][1]).join("\n").trimEnd();
  }
  return text;
}

/**
 * What we keep of a letter (message_body): the office's greeting and the person's text,
 * unsigned, and without a signature they wrote themselves when we know who they are.
 */
export function storedBody(greeting: string, text: string, signer?: Signer): string {
  const t = withoutGreeting(text);
  return `${greeting}\n\n${signer ? withoutSignature(t, signer) : t}`;
}

/** The whole letter an office gets. */
export function letterBody(greeting: string, text: string, signer: Signer, place: string): string {
  return `${greeting}\n\n${signed(withoutGreeting(text), signer, place)}`;
}

/** A stored letter as shown in public (campaign pages): without the office's greeting. */
export function publicText(body: string): string {
  const lines = body.replace(/^Dear [^\n]*,\n\n/, "").split("\n");
  // A closing with no name under it (the signature was the office's copy only) reads as cut off.
  const bare = (l: string) => !l.trim() || (CLOSING_LINE.test(l.trim()) && l.trim().endsWith(","));
  while (lines.length > 1 && bare(lines[lines.length - 1])) lines.pop();
  return lines.join("\n");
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
