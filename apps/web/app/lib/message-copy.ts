// The "Email me a copy" emails (lib/message-copy.server.ts sends them). Pure, for tests.

import { letterBody, type Signer } from "./letter";
import { fillFields, type OfficeFields } from "./office-fields";

export const ACTION_NETWORK_STATUS = "On its way via Action Network";
export const ACTION_NETWORK_NOTE = "Action Network has your message. It sends messages in batches, usually within about 6 hours. We’ll check for a confirmation and email you if your message doesn’t seem to have arrived.";

export const OUTAGE_NOTE = "The delivery service was down. We'll try again.";

export function relayOutage(error?: string | null) {
  return /^Relay (returned 5\d\d\b|unreachable: )/.test(error ?? "");
}

const notSent = { text: "Not sent", tone: "text-danger" };
export const NOT_SENT = {
  captcha_required: { ...notSent, note: "This office's form asks you to prove you're a person, which we can't do for you." },
  bot_wall: { ...notSent, note: "The office's website blocks automated visits, so we couldn't send your message." },
  cwc_refused: { ...notSent, note: "Congress's message system refused it and didn't tell us why." },
  over_limit: { ...notSent, note: "Your message is too long for this office's form. Shorten it and send it again." },
  subject_over_limit: { ...notSent, note: "Your subject is too long for this office's form. Shorten it and send it again." },
};

export function notSentStatus(status?: string): status is keyof typeof NOT_SENT {
  return !!status && Object.hasOwn(NOT_SENT, status);
}

/** The initial receipt uses the same outcomes as heldStatusSql after a retry. */
export function senderOutcome(error?: string) {
  if (!error) return;
  if (error === "submitted_unconfirmed" || error.startsWith("Sender unreachable:") ||
      (error !== "Sender returned 503" && /^Sender returned 5\d\d$/.test(error))) return "submitted_unconfirmed";
  if (error.startsWith("over_limit ($")) return error === "over_limit ($SUBJECT)" ? "subject_over_limit" : "over_limit";
  if (notSentStatus(error)) return error;
}

export function unconfirmedCall(phone?: string | null) {
  const who = phone ? "office" : "Capitol switchboard";
  return {
    text: `We tried to send it, but the office's website didn't confirm it arrived. We won't try again, so you don't write twice. To check, call the ${who} at`,
    number: phone || "(202) 224-3121",
  };
}

/** No record of how an earlier send ended. It may still be running, or we'll never know. */
export function awaitingCall(phone?: string | null, running = true) {
  const { number } = unconfirmedCall(phone);
  const call = `call the ${phone ? "office" : "Capitol switchboard"} at`;
  return {
    text: running
      ? `Your message may have gone through, but we can't confirm it yet. Reload this page in a few minutes to check. If it's still unconfirmed, ${call}`
      : `Your message may have gone through, but we couldn't confirm it. To check, ${call}`,
    number,
    after: "If the office doesn't have it, you can send it again an hour after you first sent it.",
  };
}

export function unconfirmedNote(phone?: string | null): string {
  const { text, number } = unconfirmedCall(phone);
  return `${text} ${number}.`;
}

/** The same, for an email, which can't be reloaded. */
function pendingNote(phone?: string | null): string {
  const { number, after } = awaitingCall(phone);
  return `Your message may have gone through, but we couldn't confirm it when we sent this email. To check, call the ${phone ? "office" : "Capitol switchboard"} at ${number}. ${after}`;
}

export interface CopyRequest {
  greeting: string;
  fields?: OfficeFields;
  signer: Signer;
  place: string;
  subject: string;
  message: string;
  /** Offices in the copy, in submission order. */
  recipients: string[];
  queuedWithAn?: string[];
  /** Recipient indexes waiting for the delivery service. */
  delayed?: number[];
  unconfirmed?: Array<{ name: string; phone?: string; index?: number; pending?: boolean }>;
  notSent?: Array<{ name: string; status: keyof typeof NOT_SENT; index: number; phone?: string; contactUrl?: string }>;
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

function deliveryNotes(i: Pick<CopyRequest, "recipients" | "queuedWithAn" | "delayed" | "unconfirmed" | "notSent">): string[] {
  const notes = i.unconfirmed?.map((o) => `${o.name} — ${(o.pending ? pendingNote : unconfirmedNote)(o.phone)}`) ?? [];
  for (const o of i.notSent ?? []) {
    const phone = o.phone ? ` Call ${o.phone}.` : "";
    const form = o.contactUrl ? ` Use the office's form at ${o.contactUrl}` : "";
    notes.push(`${o.name} — Not sent. ${NOT_SENT[o.status].note}${phone}${form}`);
  }
  for (const index of i.delayed ?? []) notes.push(`${i.recipients[index]} — ${OUTAGE_NOTE}`);
  if (i.queuedWithAn?.length) notes.push(`${new Intl.ListFormat("en").format(i.queuedWithAn)} — On its way. ${ACTION_NETWORK_NOTE}`);
  return notes;
}

/** Signed in: the full copy (the address is proven). */
export function fullCopyEmail(i: CopyRequest): CopyEmail {
  const subject = fillFields(i.subject, i.fields);
  const letter = letterBody(i.greeting, fillFields(i.message, i.fields), i.signer, i.place);
  const note = otherOffices(i.recipients.filter((name, index) =>
    index > 0 && !i.delayed?.includes(index) && !i.notSent?.some((o) => o.index === index)
      && !i.unconfirmed?.some((o) => o.index === undefined ? o.name === name : o.index === index),
  ));
  const paragraphs = ["Here is a copy of your message.", `Subject: ${subject}`, letter, note, ...deliveryNotes(i)].filter(Boolean);
  return {
    subject: `Your message to Congress: ${subject}`,
    text: [...paragraphs, "— Democracy.io"].join("\n\n"),
    paragraphs,
  };
}

/** A guest: only a link, never words the sender typed, since anyone can type anyone's email. */
export function linkCopyEmail(i: Pick<CopyRequest, "recipients" | "queuedWithAn" | "delayed" | "unconfirmed" | "notSent">, url: string): CopyEmail {
  const intro = i.notSent?.length ? "You asked for a copy of the message you wrote on Democracy.io."
    : `You asked for a copy of your message to ${i.recipients.join(", ")}, written on Democracy.io.`;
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
