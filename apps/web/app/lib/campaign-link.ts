/** Use the browser's URL parser for both organizer links and the displayed host. */
export function campaignUrl(value: string, nextStep = false): URL | null {
  if (value.length > 300 || !/^https:\/\/[^/]/i.test(value) || /^https:\/\/[^/?#]*@/i.test(value) || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/, "");
    if (!host.includes(".") || host.startsWith(".") || host.includes("..") || url.username || url.password) return null;
    if (nextStep && /(^|\.)democracy\.io$|democracy-io(-staging)?\.[^.]+\.workers\.dev$/.test(host)) {
      const path = decodeURIComponent(url.pathname).replace(/\\/g, "/");
      if (/^\/*(sent|write)(\/|$)/i.test(new URL("https://democracy.io" + path).pathname)) return null;
    }
    return url;
  } catch {
    return null;
  }
}
