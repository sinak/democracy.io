/**
 * Cloudflare's send binding takes a display name only as { name, email }; a
 * "Name <address>" string isn't a documented form. Turns EMAIL_FROM into the right shape.
 */
export function senderAddress(from: string): string | { name: string; email: string } {
  const m = /^\s*"?([^"<]*?)"?\s*<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/.exec(from);
  if (!m) return from.trim();
  return m[1] ? { name: m[1], email: m[2] } : m[2];
}
