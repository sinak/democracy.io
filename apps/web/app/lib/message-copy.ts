// The "Email me a copy" emails (lib/message-copy.server.ts sends them). Pure, for tests.

export interface CopyRequest {
  subject: string;
  message: string;
  /** Offices the message went to, or will once a CAPTCHA is solved. */
  recipients: string[];
}

export interface CopyEmail {
  subject: string;
  text: string;
  /** Paragraphs for simpleHtml, plus an optional button and a closing note. */
  paragraphs: string[];
  button?: { label: string; url: string };
  footnote?: string;
}

/** Signed in: the full copy (the address is proven). */
export function fullCopyEmail(i: CopyRequest): CopyEmail {
  const intro = `Here is a copy of your message to ${i.recipients.join(", ")}, written on Democracy.io.`;
  return {
    subject: `Your message to Congress: ${i.subject}`,
    text: `${intro}\n\nSubject: ${i.subject}\n\n${i.message}\n\n— Democracy.io`,
    paragraphs: [intro, `Subject: ${i.subject}`, ...i.message.split(/\n{2,}/)],
  };
}

/** A guest: only a link, never words the sender typed, since anyone can type anyone's email. */
export function linkCopyEmail(i: Pick<CopyRequest, "recipients">, url: string): CopyEmail {
  const intro = `You asked for a copy of your message to ${i.recipients.join(", ")}, written on Democracy.io. Open it here (the link works for 30 days):`;
  const footnote = "If you didn't send a message, someone may have typed your email by mistake. You can ignore this email.";
  return {
    subject: "Your copy of your message to Congress",
    text: `${intro}\n\n${url}\n\n${footnote}\n\n— Democracy.io`,
    paragraphs: [intro],
    button: { label: "View your message", url },
    footnote,
  };
}
