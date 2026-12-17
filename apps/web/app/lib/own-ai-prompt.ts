// Builds the "Copy a prompt for my AI" text. Runs in the browser.
export function promptForOwnAi(input: { recipients: string[]; subject: string; maxLength: number; draft: string }): string {
  const to = input.recipients.length ? input.recipients.join(", ") : "my members of Congress";
  return [
    `I want to write a message to ${to}${input.subject ? ` about "${input.subject}"` : ""}.`,
    "",
    "Please don't write it for me. Interview me first, one question at a time:",
    "1. How does this affect me, my family, my work or my community?",
    "2. What exactly do I want them to do (vote, cosponsor, fund, oppose)?",
    "3. What compromise could I accept?",
    "",
    "Then help me turn my own answers into a message in my own voice. Keep my personal details and opinions. Don't add facts or statistics I didn't give you. Keep it respectful, specific and short.",
    "Preserve bracketed office fields exactly as written. Democracy.io fills them in separately for each recipient.",
    `Hard limit: ${input.maxLength.toLocaleString("en-US")} characters. Don't include a greeting ("Dear …") or a signature; the site adds those.`,
    input.draft.trim() ? `\nHere's what I have so far:\n\n${input.draft.trim()}` : "",
  ]
    .join("\n")
    .trim();
}
