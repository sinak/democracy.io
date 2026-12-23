// The "Email me a copy" emails (lib/message-copy.server.ts sends them). Pure, for tests.

import { letterBody, type Signer } from "./letter";
import { fillFields, type OfficeFields } from "./office-fields";

export const ACTION_NETWORK_STATUS = "On its way via Action Network";
export const ACTION_NETWORK_NOTE = "Action Network sends these messages in batches, usually within about 6 hours. We don’t receive a delivery confirmation.";

export function unconfirmedNote(phone?: string | null): string {
  const call = phone ? `call the office at ${phone}` : "call the Capitol switchboard at (202) 224-3121";
  return `We sent it, but the office's website didn't confirm it arrived. We won't send it again. To check, ${call}.`;
}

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
  unconfirmed?: Array<{ name: string; phone?: string }>;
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

function deliveryNotes(i: Pick<CopyRequest, "queuedWithAn" | "unconfirmed">): string[] {
  const notes = i.unconfirmed?.map((o) => `${o.name} — ${unconfirmedNote(o.phone)}`) ?? [];
  if (i.queuedWithAn?.length) notes.push(`${new Intl.ListFormat("en").format(i.queuedWithAn)} — On its way. ${ACTION_NETWORK_NOTE}`);
  return notes;
}

/** Signed in: the full copy (the address is proven). */
export function fullCopyEmail(i: CopyRequest): CopyEmail {
  const subject = fillFields(i.subject, i.fields);
  const letter = letterBody(i.greeting, fillFields(i.message, i.fields), i.signer, i.place);
  const note = i.unconfirmed?.length ? "" : otherOffices(i.recipients.slice(1));
  const paragraphs = ["Here is a copy of your message.", `Subject: ${subject}`, letter, note, ...deliveryNotes(i)].filter(Boolean);
  return {
    subject: `Your message to Congress: ${subject}`,
    text: [...paragraphs, "— Democracy.io"].join("\n\n"),
    paragraphs,
  };
}

/** A guest: only a link, never words the sender typed, since anyone can type anyone's email. */
export function linkCopyEmail(i: Pick<CopyRequest, "recipients" | "queuedWithAn" | "unconfirmed">, url: string): CopyEmail {
  const intro = `You asked for a copy of your message to ${i.recipients.join(", ")}, written on Democracy.io.`;
  const paragraphs = [intro, ...deliveryNotes(i), "Open your copy using the link below. It works for 30 days."].filter(Boolean);
  const footnote = "If you didn't send a message, someone may have typed your email by mistake. You can ignore this email.";
  return {
    subject: "Your copy of your message to Congress",
    text: [...paragraphs, url, footnote, "— Democracy.io"].join("\n\n"),
    paragraphs,
    button: { label: "View your message", url },
    footnote,
  };
}
