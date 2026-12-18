// The "Email me a copy" emails (lib/message-copy.server.ts sends them). Pure, for tests.

import { letterBody, type Signer } from "./letter";
import { fillFields, type OfficeFields } from "./office-fields";

export const ACTION_NETWORK_STATUS = "On its way. Action Network delivers these messages in batches, usually within 6 hours. We don’t receive a delivery confirmation.";

export interface CopyRequest {
  greeting: string;
  fields?: OfficeFields;
  signer: Signer;
  place: string;
  subject: string;
  message: string;
  /** Offices the message went to, or will once a CAPTCHA is solved. */
  recipients: string[];
  queuedWithAn?: string[];
}

export interface CopyEmail {
  subject: string;
  text: string;
  /** Paragraphs for simpleHtml, plus an optional button and a closing note. */
  paragraphs: string[];
  button?: { label: string; url: string };
  footnote?: string;
}

export function otherOffices(names: string[]): string {
  if (!names.length) return "";
  const list = new Intl.ListFormat("en").format(names);
  return `${list} ${names.length === 1 ? "gets" : "get"} the same letter, ${names.length > 1 ? "each " : ""}with their own greeting and name.`;
}

function handoffNote(i: Pick<CopyRequest, "queuedWithAn">): string {
  return i.queuedWithAn?.length ? `${new Intl.ListFormat("en").format(i.queuedWithAn)} — ${ACTION_NETWORK_STATUS}` : "";
}

/** Signed in: the full copy (the address is proven). */
export function fullCopyEmail(i: CopyRequest): CopyEmail {
  const subject = fillFields(i.subject, i.fields);
  const letter = letterBody(i.greeting, fillFields(i.message, i.fields), i.signer, i.place);
  const note = otherOffices(i.recipients.slice(1));
  const paragraphs = ["Here is a copy of your message.", `Subject: ${subject}`, letter, note, handoffNote(i)].filter(Boolean);
  return {
    subject: `Your message to Congress: ${subject}`,
    text: [...paragraphs, "— Democracy.io"].join("\n\n"),
    paragraphs,
  };
}

/** A guest: only a link, never words the sender typed, since anyone can type anyone's email. */
export function linkCopyEmail(i: Pick<CopyRequest, "recipients" | "queuedWithAn">, url: string): CopyEmail {
  const intro = `You asked for a copy of your message to ${i.recipients.join(", ")}, written on Democracy.io. Open it here (the link works for 30 days):`;
  const paragraphs = [handoffNote(i), intro].filter(Boolean);
  const footnote = "If you didn't send a message, someone may have typed your email by mistake. You can ignore this email.";
  return {
    subject: "Your copy of your message to Congress",
    text: [...paragraphs, url, footnote, "— Democracy.io"].join("\n\n"),
    paragraphs,
    button: { label: "View your message", url },
    footnote,
  };
}
