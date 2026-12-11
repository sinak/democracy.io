const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Blocks cross-site form posts (CSRF, and pages that make visitors' browsers
 * send messages or sign-in emails). /mcp is a public API called by servers,
 * not browsers, and carries no cookies, so it is exempt.
 */
export function crossSiteBlocked(request: Request): boolean {
  if (!UNSAFE.has(request.method)) return false;
  const url = new URL(request.url);
  if (url.pathname === "/mcp") return false;
  // Browsers send CSP reports themselves; a forged one can only add a row to the error list.
  if (url.pathname === "/api/csp-report") return false;
  const site = request.headers.get("Sec-Fetch-Site");
  if (site === "cross-site" || site === "same-site") return true;
  const origin = request.headers.get("Origin");
  return origin !== null && origin !== url.origin;
}
