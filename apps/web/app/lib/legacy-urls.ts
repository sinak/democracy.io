/**
 * Old democracy.io links keep working (docs/legacy-urls.md).
 *
 * The site was an AngularJS app (2015-2025) and then a React app with a hash
 * router (2026), so most links people shared look like
 * https://democracy.io/#!/ or /#!/compose or /#/location. Every one of those
 * old steps starts the send flow from the address form, which is now the home
 * page, so a legacy link lands on the page it names (usually /) with the hash
 * dropped.
 *
 * Two halves, because a #fragment never reaches the server:
 *   - legacyRedirect(): old path shapes the Worker sees (/privacy-policy,
 *     /%23!/, http and www) get a 301 before React Router runs.
 *   - LEGACY_URL_SCRIPT: an inline script in <head> drops a legacy hash before
 *     the page hydrates.
 */

export const CANONICAL_HOST = "democracy.io";

/**
 * Hashes the old apps used: #!/…, #/…, and the same with the first characters
 * percent-encoded (#%21%2F…, #%2F…, #%23…), which some sites and mail clients
 * produce. Plain in-page anchors (#join, #faq) never start with these.
 */
export const LEGACY_HASH = /^#(?:!|\/|%21|%2f|%23)/i;

export function isLegacyHash(hash: string): boolean {
  return LEGACY_HASH.test(hash);
}

/** The one old hash route with its own page today (the 2015 Angular app had /about). */
export const LEGACY_ABOUT_HASH = /^#!?\/about(?:[/?#]|$)/i;

// Shared by the inline startup handler and the Worker's stale asset response.
const RELOAD_GUARD = `var k="dio-stale-reload",t=+sessionStorage.getItem(k)||0;if(Date.now()-t<30000)return;sessionStorage.setItem(k,String(Date.now()))`;

/**
 * Runs in <head>, before React hydrates. Legacy hashes only change the address bar
 * (no reload), so the server-rendered page for the same path stays valid. The
 * old /#/about link loads /about instead. It also runs on hashchange, for an
 * old link pasted into a democracy.io tab; there the router's own idea of the
 * hash goes stale, which nothing reads.
 *
 * React Router's inline bootstrap uses TextEncoderStream before the client
 * bundle loads. Some browsers have the underlying streams but lack this
 * encoder. Keep a trailing high surrogate for the next chunk so encoding
 * the chunks separately doesn't replace a split character with two U+FFFDs.
 *
 * A shared chunk replaced by STALE_ASSET_SCRIPT exports nothing. Linking then
 * fails before that script can execute. Recover on the home page only during
 * startup, before anyone types, and only if we can guard against reload loops.
 * Kept as plain ES5 so the tests run the exact script sent to the browser.
 */
export const LEGACY_URL_SCRIPT = `(function(){function f(){try{var l=window.location;if(!${LEGACY_HASH.toString()}.test(l.hash))return;if(${LEGACY_ABOUT_HASH.toString()}.test(l.hash)&&l.pathname!=="/about"){l.replace("/about");return}window.history.replaceState(window.history.state,"",l.pathname+l.search)}catch(e){}}f();try{window.addEventListener("hashchange",f)}catch(e){}
if(!window.TextEncoderStream&&window.TransformStream&&window.TextEncoder){
  window.TextEncoderStream=function(){
    var encoder=new TextEncoder(),tail="";
    return new TransformStream({
      transform:function(chunk,controller){
        var text=tail+chunk,last=text.charCodeAt(text.length-1);
        tail=last>=0xd800&&last<=0xdbff?text.slice(-1):"";
        if(tail)text=text.slice(0,-1);
        if(text)controller.enqueue(encoder.encode(text));
      },
      flush:function(controller){
        if(tail)controller.enqueue(encoder.encode(tail));
      }
    });
  };
}
if(window.location.pathname!=="/"||!window.addEventListener)return;
function stop(){
  window.removeEventListener("error",missing);
  window.removeEventListener("input",stop,true);
  window.removeEventListener("load",stop);
}
function missing(e){
  if(e.error&&e.error.name!=="SyntaxError")return;
  if(e.filename&&e.filename.indexOf(window.location.origin+"/")!==0)return;
  var message=e.error&&e.error.message||e.message||"";
  if(!/Importing binding name '[^']+' is not found|does not provide an export named '/.test(message))return;
  stop();
  try{${RELOAD_GUARD}}catch(err){return}
  window.location.reload();
}
window.addEventListener("error",missing);
window.addEventListener("input",stop,true);
window.addEventListener("load",stop);
})();`;

/** Exact old paths (lowercased, without a trailing slash) and where they live now. */
const LEGACY_PATHS: Record<string, string> = {
  // Old app steps, if anyone typed them without the hash.
  "/location": "/",
  "/compose": "/",
  "/captcha": "/",
  "/thanks": "/",
  "/index.html": "/",
  "/index.htm": "/",
  "/index.php": "/",
  "/home": "/",
  // Privacy policy (served at /privacy-policy/ since 2015).
  "/privacy-policy": "/privacy",
  "/privacy-policy/index.html": "/privacy",
  "/privacy.php": "/privacy",
  "/privacy.html": "/privacy",
  "/about.php": "/about",
  "/about.html": "/about",
  "/img/favicon.ico": "/favicon.ico",
};

/** Paths whose names are never rewritten (http and www still move to https://democracy.io). */
const NEVER = /^\/(?:assets|api)\//;

function decodePath(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

/**
 * Where an old URL now lives, as an absolute URL for a 301, or null when the
 * request should go on to the app. Only GET and HEAD are redirected.
 */
export function legacyRedirectHeaders(location: string): Record<string, string> {
  // A query can carry a sign-in or receipt token: such redirects are never cached.
  const cache = new URL(location).search ? "private, no-store" : "public, max-age=86400";
  return { Location: location, "Cache-Control": cache };
}

/** See legacyRedirectHeaders for the response. */
export function legacyRedirect(url: URL, method = "GET"): string | null {
  if (method !== "GET" && method !== "HEAD") return null;
  // Domain checks and the like: answered on whatever host and scheme they were asked on.
  if (url.pathname.startsWith("/.well-known/")) return null;

  const host = url.hostname.toLowerCase();
  const ours = host === CANONICAL_HOST || host === `www.${CANONICAL_HOST}`;
  let path = url.pathname;

  if (!NEVER.test(path)) {
    const decoded = decodePath(path);
    const key = decoded.toLowerCase().replace(/\/+$/, "") || "/";
    if (LEGACY_PATHS[key]) path = LEGACY_PATHS[key];
    // A hash that was percent-encoded into the path (/%23!/, /%23/compose), or a
    // pasted link with stray characters in front (/%20Find, /-, /"): the home page.
    else if (/^\/[^A-Za-z0-9._~]/.test(decoded) && decoded !== "/") path = "/";
    // Old-style page names (self-defense.php and the like) never existed here.
    else if (/\.(?:php|aspx?|cgi)$/i.test(key)) path = "/";
    // Legislator profile URLs from other civic sites.
    else if (/^\/represent(?:\/|$)/.test(key)) path = "/legislators";
  }

  const moved = path !== url.pathname;
  const wrongHost = ours && (host !== CANONICAL_HOST || url.protocol !== "https:");
  if (!moved && !wrongHost) return null;

  const to = new URL(url.toString());
  if (ours) {
    to.protocol = "https:";
    to.hostname = CANONICAL_HOST;
    to.port = "";
  }
  to.pathname = path;
  to.hash = "";
  return to.toString();
}

/**
 * Browsers that visited the old site can still hold its index.html in their HTTP cache
 * (it was served without Cache-Control, so they reuse it for days). That page loads
 * /assets/index-<hash>.js, which no longer exists, and shows a blank page. Static assets
 * that exist are answered before the Worker runs, so any /assets/*.js that reaches the
 * Worker is stale: answer it with a script that refreshes the cached page and reloads.
 * The same rescues a tab left open across a deploy whose route chunk is gone.
 * Clear-Site-Data empties this site's HTTP cache where browsers support it; the fetch
 * with cache "reload" covers the rest. A 30-second guard stops a reload loop.
 */
export const STALE_ASSET_SCRIPT = `(function(){try{${RELOAD_GUARD}}catch(e){}var l=window.location,u=l.pathname+l.search;try{fetch(u,{cache:"reload",credentials:"same-origin"}).then(function(){l.reload()},function(){l.reload()})}catch(e){l.reload()}})();`;

/** A response for a JS file under /assets/ that the static assets didn't have, or null. */
export function staleAssetResponse(url: URL, method = "GET"): Response | null {
  if (method !== "GET" && method !== "HEAD") return null;
  if (!/^\/assets\/[^/]+\.m?js$/i.test(url.pathname)) return null;
  return new Response(method === "HEAD" ? null : STALE_ASSET_SCRIPT, {
    status: 200,
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-store",
      "Clear-Site-Data": '"cache"',
      "X-Content-Type-Options": "nosniff",
    },
  });
}
