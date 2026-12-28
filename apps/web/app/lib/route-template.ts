// Paths as route templates, for feedback reports: /u/jane-doe becomes
// /u/[handle] and /c/my-draft/edit becomes /c/[campaign]/edit, so a report
// never names a person, a private draft or a token. Only routes this site has
// are kept; anything else (a mistyped address, a 404) becomes [other]. Used in
// the browser (feedback-context.ts) and again on the server (feedback.server.ts).

// Pages whose path holds nothing private: kept as they are.
const PUBLIC = /^\/(?:|write|sent|copy|campaigns|campaigns\/new|assistants|embed|embed-code|confirm|topics|legislators|legislators\/[a-z]{2}|l\/[A-Z]\d{6}|sign-in|welcome|account|account\/export|privacy|about|terms|feedback|health|visits-frame|sitemap\.xml|robots\.txt|admin\/issues|admin\/feedback|admin\/sends|api\/(?:topics|words|address-suggest|transcribe|errors|feedback|diag|csp-report)|mcp)$/;

// Pages whose path names a person, a campaign (maybe a private draft) or a token.
const DYNAMIC: Array<[RegExp, string]> = [
  [/^\/u\/[^/]+$/, "/u/[handle]"],
  [/^\/c\/[^/]+$/, "/c/[campaign]"],
  [/^\/c\/[^/]+\/edit$/, "/c/[campaign]/edit"],
  [/^\/c\/[^/]+\/stats$/, "/c/[campaign]/stats"],
  [/^\/c\/[^/]+\/stats\.csv$/, "/c/[campaign]/stats.csv"],
  [/^\/auth\/verify(?:\/.*)?$/, "/auth/verify"],
  // Public pages, but a mistyped or made-up slug could hold anything (a 404 still lands here).
  [/^\/topics\/[^/]+$/, "/topics/[topic]"],
  [/^\/senator\/[^/]+$/, "/senator/[name]"],
  [/^\/representative\/[^/]+$/, "/representative/[name]"],
  // Share images (routes/og.ts): the key names a campaign, topic, state or legislator.
  [/^\/og\/[a-z]+\/[^/]+$/, "/og/[kind]/[image]"],
];

export function routeTemplate(path: string): string {
  let p = String(path ?? "").split(/[?#]/)[0].replace(/\/{2,}/g, "/");
  if (p.length > 1) p = p.replace(/\/$/, "");
  // React Router matches routes in any case; data requests add ".data".
  const data = p.endsWith(".data") ? ".data" : "";
  if (data) p = p.slice(0, -5) || "/";
  // The home page's data URL: /_.data (React Router 8), /_root.data (older).
  if (p === "/_root" || p === "/_") return `/${data}`;
  const lower = p.toLowerCase();
  if (PUBLIC.test(p) || PUBLIC.test(lower)) return (PUBLIC.test(p) ? p : lower) + data;
  for (const [re, to] of DYNAMIC) if (re.test(lower)) return to + data;
  return "[other]";
}
