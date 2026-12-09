// Paths as route templates, for feedback reports: /u/jane-doe becomes
// /u/[handle] and /c/my-draft/edit becomes /c/[campaign]/edit, so a report
// never names a person, a private draft or a token. Used in the browser
// (feedback-context.ts) and again on the server (feedback.server.ts).
const DYNAMIC: Array<[RegExp, string]> = [
  [/^\/u\/[^/]+/, "/u/[handle]"],
  [/^\/c\/(?!new$|new\/)[^/]+/, "/c/[campaign]"],
];

export function routeTemplate(path: string): string {
  let p = path.split(/[?#]/)[0];
  for (const [re, to] of DYNAMIC) p = p.replace(re, to);
  // Anything that looks like an id or token, in any route.
  return p
    .split("/")
    .map((seg) => (/^[A-Za-z0-9_-]{24,}$/.test(seg) || /^[0-9a-f-]{32,36}$/i.test(seg) ? "[id]" : seg))
    .join("/")
    .slice(0, 120);
}
