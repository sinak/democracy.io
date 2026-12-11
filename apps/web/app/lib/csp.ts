// Content-Security-Policy for HTML pages (set in entry.server.tsx).
// Scripts must come from this site or carry the per-response nonce, so an injected
// <script> can't run. Cloudflare Web Analytics (added to pages at the edge) is the
// one outside script. Images may come from anywhere: office CAPTCHAs come from each
// office's form or the delivery service, and we don't control those hosts or schemes. Violations are reported to /api/csp-report.

export function makeNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export function contentSecurityPolicy({ nonce, frameable }: { nonce: string; frameable: boolean }): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' https://static.cloudflareinsights.com`,
    "style-src 'self' 'unsafe-inline'",
    "img-src * data: blob:",
    "font-src 'self'",
    "connect-src 'self' https://cloudflareinsights.com",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Only the embeddable send flow may sit in another site's frame (lib/embed.ts).
    frameable ? "frame-ancestors *" : "frame-ancestors 'none'",
    "report-uri /api/csp-report",
  ].join("; ");
}

/** "script-src blocked static.example.com", or null for reports that aren't ours to fix. */
export function describeViolation(report: unknown): { message: string; page: string | null } | null {
  if (!report || typeof report !== "object") return null;
  const r = report as Record<string, unknown>;
  const directive = String(r["effective-directive"] ?? r["violated-directive"] ?? "").split(" ")[0];
  const blocked = String(r["blocked-uri"] ?? "");
  if (!directive || /^(?:chrome|moz|safari|safari-web|ms-browser)-extension/.test(blocked)) return null;
  const source = String(r["source-file"] ?? "");
  if (/^(?:chrome|moz|safari|safari-web)-extension/.test(source)) return null;
  let what = blocked;
  try {
    if (/^https?:/.test(blocked)) what = new URL(blocked).host;
  } catch {
    what = "an address";
  }
  if (!/^[\w.:-]{1,100}$/.test(what)) what = "something else";
  let page: string | null = null;
  try {
    page = new URL(String(r["document-uri"] ?? "")).pathname;
  } catch {
    page = null;
  }
  return { message: `CSP blocked ${directive.slice(0, 40)} from ${what}`, page };
}
