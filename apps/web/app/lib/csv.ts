// CSV for organizer downloads.

/** A CSV cell; text starting (after any spaces) with =, +, -, @ or | gets a leading ' so a spreadsheet doesn't run it as a formula. */
export function csvCell(v: string | number): string {
  let s = String(v);
  if (typeof v === "string" && /^[\s]*[=+\-@|\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
