// The letter an office receives: our greeting ("Dear Senator Durbin,"), the person's
// text, and a signed closing with their name and city, so staff see a finished letter
// from a constituent. Used by every send path (lib/send.server.ts), the length checks
// before a send (lib/potc.server.ts officeErrors) and the previews people see first.
//
// Privacy: only the copy handed to the office's form is signed. What we store
// (message_body) is the greeting and their text, never the signature block, so public
// letters, the topic tagger and a deleted account's leftovers carry no full name or city.

import { cleanFormField } from "@dio/core";

export const CLOSING = "Sincerely,";

/**
 * A greeting at the start: "Dear Senator," / "To the Honorable Jane Doe:" / "Hello Rep. Kim," and
 * the like. A period only after a title or initial ("Sen.", "J."), so a sentence never matches.
 */
const GREETING_PREFIX = /^(?:dear|hello|hi|greetings|to the honou?rable|to whom it may concern)\b(?:[^,:\n.!?]|(?<=\b(?:sen|rep|del|mr|mrs|ms|mx|dr|hon|jr|sr|[a-z]))\.){0,40}[,:]\s*/i;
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
  String.raw`^(?:[[<{(]\s*${DETAIL}(?:\s*(?:,|/|and|&|\s)\s*${DETAIL})*\s*[\]>})][,\s]*)+$|^your\s+(?:full\s+)?name$|^your\s+city(?:,?\s*state)?$`,
  "i",
);

export interface Signer {
  firstName: string;
  lastName: string;
}

export function cleanSigner(signer: Signer): Signer {
  return {
    firstName: cleanFormField("$NAME_FIRST", signer.firstName).trim(),
    lastName: cleanFormField("$NAME_LAST", signer.lastName).trim(),
  };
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
    } else if (nl !== -1 && /^dear\s+(?:[^\n.!?,:]|(?<=\b(?:sen|rep|del|mr|mrs|ms|mx|dr|hon|[a-z]))\.){1,50}$/i.test(first.trim()) && first.trim().split(/\s+/).length <= 5) {
      // "Dear Senator" on a line of its own, without a comma.
      t = t.slice(nl + 1).trim();
    }
  }
  return t;
}

export function senderPlaceholder(line: string): boolean {
  return PLACEHOLDER_LINE.test(line) && !/^\[state\]$/i.test(line);
}

function stripPlaceholders(t: string): string {
  const lines = t.trimEnd().split("\n");
  // A standalone [STATE] is an office field. [City, State] is still a sender placeholder.
  const gone = (l: string) => !l.trim() || senderPlaceholder(l.trim());
  while (lines.length > 1 && gone(lines[lines.length - 1])) lines.pop();
  return lines.join("\n").trimEnd();
}

/** The text with nothing but template spots for the sender's details: "[Your full name]". */
export function substantive(text: string, signer?: Signer): string {
  const t0 = text.replace(/\r\n/g, "\n").trim();
  // A greeting alone ("Dear Senator,") isn't a message.
  const g = GREETING_PREFIX.exec(t0);
  if ((g && g[0].trim() === t0) || isAddressLine(t0)) return "";
  const kept = withoutGreeting(t0);
  const lines = (signer ? withoutSignature(kept, signer) : kept).split("\n");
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

  // Signed already (withoutSignature finds their own sign-off): add the city if it's missing.
  const p = norm(place);
  const city = norm(place.split(",")[0] ?? "");
  const dashed = /^[-–—~]/.test(last) && namesSigner(last, signer) && !sentenceEnd(last);
  if (withoutSignature(t, signer) !== t || dashed) {
    const end = norm(lines.slice(-6).join(" "));
    const hasPlace = !p || end.includes(p) || (city !== "" && end.includes(city));
    const ps = lines.slice(-6).some((x) => /^p\.?\s?s\b/i.test(x.trim()));
    return hasPlace || ps ? t : `${t}\n${place}`;
  }
  return `${t}\n\n${CLOSING}\n${tail}`;
}

/** Ends like a sentence ("… these lands."), not like a name with an initial ("Jo R."). */
const sentenceEnd = (l: string) => /[!?]$/.test(l) || (/\.$/.test(l) && !/(?:^|\s)\p{L}\.$/u.test(l));

/** Their name run together, as names in some scripts are written: "王明" for 明 王. */
const joined = (signer: Signer) => [norm(signer.lastName + signer.firstName), norm(signer.firstName + signer.lastName)].map((x) => x.replace(/ /g, ""));

/** Whether a short line names the signer: "Jo Rivera", "Jo M. Rivera", "Ms. Rivera", "— Jo", "Jo R., Chicago", "王明". */
function namesSigner(line: string, signer: Signer, strict = false): boolean {
  const l = norm(line.replace(/^[-–—~\s]+/, ""));
  const words = l.split(" ");
  if (line.trim().length > 80) return false;
  if (joined(signer).includes(l.replace(/ /g, ""))) return true;
  const first = words.includes(norm(signer.firstName)) || startsWithWord(l, norm(signer.firstName));
  const last = words.includes(norm(signer.lastName));
  // Without a closing above it, a line must have both names to count ("Green energy" isn't Will Green).
  return strict ? first && last : first || last;
}

/** A line that could be part of a sign-off: short, not a sentence, not a list item. */
const signOffLine = (l: string) => l.length <= 80 && l.split(/\s+/).length <= 8 && !sentenceEnd(l) && !/^[-*•]\s/.test(l);

/** "Sincerely, Jo M. Rivera" on one line: the closing and what follows it. */
function closingWithName(line: string): { closing: string; rest: string } | null {
  const m = /^([^,]{2,40},)\s*(.+)$/.exec(line);
  return m && CLOSING_LINE.test(m[1]) ? { closing: m[1], rest: m[2] } : null;
}

/**
 * The text without a signature block of the person's own: the lines naming them under a
 * closing ("Sincerely,\nJo M. Rivera\n123 Main St\nChicago, IL"), or at the very end. The
 * closing and any P.S. stay. The office gets their signature as written (letterBody); we
 * keep this, so a public letter never shows more than the first name and state they chose.
 */
export function withoutSignature(text: string, signer: Signer): string {
  // Splitting a name across more lines can hide a signature we used to find.
  const kept = stripSignature(text, signer, /\n/g);
  return /[\r\u0085\u2028\u2029]/.test(kept) ? stripSignature(kept, signer, /\r\n?|[\n\u0085\u2028\u2029]/g) : kept;
}

function stripSignature(text: string, signer: Signer, lineBreak: RegExp): string {
  const lines = text.split(lineBreak);
  const filled = lines.map((l, i) => [l.trim(), i] as const).filter(([l]) => l);
  const n = filled.length;
  // A P.S. at the end stays; the sign-off is what's above it.
  let end = n;
  for (let i = Math.max(1, n - 6); i < n; i++) {
    if (/^p\.?\s?s\b/i.test(filled[i][0])) {
      end = i;
      break;
    }
  }
  const drop = new Set<number>();
  const block = (from: number) => filled.slice(from, end);
  // Under a closing: up to five sign-off lines, the first naming them.
  for (let k = end - 2; k >= Math.max(0, end - 6); k--) {
    if (!CLOSING_LINE.test(filled[k][0])) continue;
    const under = block(k + 1);
    if (under.length && under.every(([l]) => signOffLine(l)) && namesSigner(under[0][0], signer)) under.forEach(([, i]) => drop.add(i));
    break;
  }
  if (!drop.size && end >= 1) {
    const one = closingWithName(filled[end - 1][0]);
    if (one && namesSigner(one.rest, signer)) {
      lines[filled[end - 1][1]] = one.closing;
    } else {
      // No closing: up to four sign-off lines at the end, the first with their whole name.
      for (let k = Math.max(1, end - 4); k < end; k++) {
        const tail = block(k);
        if (tail.every(([l]) => signOffLine(l)) && namesSigner(tail[0][0], signer, true) && tail[0][0].split(/\s+/).length <= 6) {
          tail.forEach(([, i]) => drop.add(i));
          break;
        }
      }
    }
  }
  // Keep each remaining line's original separator in the stored letter.
  const breaks = text.match(lineBreak) ?? [];
  return lines
    .map((line, i) => drop.has(i) ? "" : (breaks[i - 1] ?? "") + line)
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}

/**
 * What we keep of a letter (message_body): the office's greeting and the person's text,
 * unsigned, and without a signature they wrote themselves when we know who they are.
 */
export function storedBody(greeting: string, text: string, signer?: Signer): string {
  const t = withoutGreeting(text);
  return `${greeting}\n\n${signer ? withoutSignature(t, signer) : t}`;
}

/** The signed copy shown to the sender. */
export function letterBody(greeting: string, text: string, signer: Signer, place: string): string {
  return `${greeting}\n\n${signed(withoutGreeting(text), signer, place)}`;
}

/** Parse the same lines for the office's length check and delivery. */
export function officeLetter(greeting: string, text: string, signer: Signer, place: string): string {
  return letterBody(greeting, cleanFormField("$MESSAGE", text), cleanSigner(signer), place);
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

/** Compare the unfilled campaign text. Insertions can be anywhere, including above the letter. */
export function personalization(template: { letter_text: string; subject: string }, message: string, subject: string, signer: Signer) {
  const normalize = (s: string) => s.trim().replace(/\s+/g, " ");
  if (normalize(subject) !== normalize(template.subject)) return "changed";
  const original = normalize(substantive(template.letter_text, signer));
  const sent = normalize(substantive(message, signer));
  if (original === sent) return "written";
  const words = original.split(" ");
  let i = 0;
  for (const word of sent.split(" ")) {
    if (word === words[i]) i++;
  }
  return i === words.length ? "added" : "changed";
}
