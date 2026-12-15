# Old democracy.io links

Democracy.io was an AngularJS app from 2015 (`#!/` hash routes) and a React app with a hash
router in 2026 (`#/` routes). Thousands of sites link to those URLs, so the revamp keeps every
one of them working. Code: `apps/web/app/lib/legacy-urls.ts`; tests: `apps/web/test/legacy-urls.test.ts`.

## What people link to

From Ahrefs backlink data (2026-12-10), by referring domains:

| URL | Domains | Lands on |
| --- | ---: | --- |
| `https://democracy.io/` | 3,279 | `/` |
| `https://democracy.io/#!/` | 864 | `/` |
| `http://democracy.io/` | 232 | `https://democracy.io/` |
| `https://www.democracy.io/` (and `http://www`) | 147 | `https://democracy.io/` |
| `/#!/%20And`, `/#!/%20Music`, `/#!/#%2F`, `/#!/%23/`, other broken `#!` tails | ~110 | `/` |
| `/#!/compose`, `/#!/thanks`, `/#!/location` | 22 | `/` |
| `/privacy-policy`, `/privacy-policy/`, `/privacy.php` | 15 | `/privacy` |
| `/?ref=…`, `/?fbclid=…`, `/?utm_…` (with or without `#!/`) | many | `/` with the query kept |
| `/%23!/`, `/%20Find`, `/-` | 4 | `/` |
| `/about.php` | 2 | `/about` |

Every old app step (`location`, `compose`, `captcha`, `thanks`) starts the send flow over, and the
address form is now the home page, so they all land on `/`.

## How it works

- **Hashes** never reach the server. An inline script at the top of `<head>` (`LEGACY_URL_SCRIPT`)
  drops any hash starting `#!`, `#/`, `#%21`, `#%2F` or `#%23` with `history.replaceState`, before
  React hydrates, and again on `hashchange`. The path and query stay, so the server-rendered page is
  still the right one. Ordinary anchors (`#join`, `#faq`) are untouched. The 2015 app's `#/about`
  is the one hash that loads another page (`/about`).
- **Paths** are 301-redirected by the Worker (`legacyRedirect` in `workers/app.ts`) before React
  Router runs: http and www go to `https://democracy.io`, old page names go to their new pages, a hash
  that got percent-encoded into the path (`/%23!/`) or a path starting with a stray character goes
  home. Browsers carry the `#fragment` across a redirect, so `http://www.democracy.io/#!/compose`
  ends on `https://democracy.io/` after both steps. Only GET and HEAD are redirected, and
  `/.well-known/` never is. Redirects carry the usual security headers; one whose URL has a query
  (which can hold a sign-in or receipt token) is `no-store`, plain ones are cached for a day.
- `embed.js` treats `www.democracy.io` and `http://democracy.io` iframes as `https://democracy.io`,
  where they end up after the redirect, so resizing keeps working.
- The www redirect needs `www.democracy.io` attached to the Worker as a custom domain at cutover
  (docs/production.md step 2).

Not carried over: the old share image (`/img/opengraph.jpg`, `/static/<version>/img/opengraph.jpg`)
said "A project of EFF", so it isn't served any more. Old Facebook and X previews keep their cached
copy. Subdomains seen in backlinks (`act.`, `azsl.`) never belonged to this app.

## Old pages still in browser caches

The old site's index.html was served without Cache-Control, so browsers that visited it can
keep showing it from their HTTP cache for days after the switch. Its script
(`/assets/index-<hash>.js`) no longer exists, which left a blank page. Any `/assets/*.js` that
reaches the Worker (real assets are answered before it) now gets `STALE_ASSET_SCRIPT`
(`app/lib/legacy-urls.ts`): it re-fetches the page with `cache: "reload"` and reloads, and the
response carries `Clear-Site-Data: "cache"`. A 30-second sessionStorage guard prevents loops.

A stale shared module can fail to link before that reload code runs. The home page's
inline URL script also catches missing exports during startup. It uses the same reload
guard and stops listening on the first input or when the page finishes loading.
