# Feedback, error tracking and the AI fixer

How problems on democracy.io get found and fixed, mostly without a person in the loop.

```
Feedback button ────┐
people ──/feedback──┤
browsers ─/api/errors┤                      hourly Worker cron         private triage repo        AI fixer, twice daily
Worker errors ───────┼──► D1 (private) ──► AI triage + redaction ──► GitHub issues ──────────► fix PRs, merged when CI is green
failed deliveries ───┘        ▲                                           ▲                       contact-congress YAML PRs
                              └── "it's fixed" email to the reporter ◄────┤ (closed as completed, fix deployed)
daily Form check (GitHub Action) ─────────────────────────────────────────┘
```

## What collects what

| Source | Where it lands | Code |
|---|---|---|
| The floating **Feedback** button, bottom right on every page | `feedback` table (posted as JSON to `/api/feedback`, the same handler as the `/feedback` page, in `app/lib/feedback-post.server.ts`) | `app/components/feedback-button.tsx`, `app/lib/feedback-context.ts` |
| "Report a problem or suggest an idea" (footer, failed sends; works without JavaScript) | `feedback` table | `apps/web/app/routes/feedback.tsx` |
| Browser errors (`window.onerror`, unhandled rejections, error boundaries) | `error_groups`, grouped by fingerprint, and Sentry | `app/lib/report-error.ts`, `app/routes/api.errors.ts`, `app/lib/diag-client.ts` |
| Server errors (loaders, actions, rendering), queue and cron failures | `error_groups` and Sentry | `app/entry.server.tsx`, `workers/app.ts`, `app/lib/sentry.server.ts` |
| Offices whose real deliveries keep failing | `form_health` | `app/lib/triage.server.ts` (`checkFormHealth`) |
| Answers to the sent page's "did you use the old site, which do you prefer?" question (asked once per browser, never filed as issues; read them on `/admin/feedback`) | `site_survey` | `app/components/site-survey.tsx`, `app/lib/site-survey.server.ts` |
| Office forms that no longer match their YAML | issues directly | `apps/form-check`, `.github/workflows/form-check.yml` |

### The Feedback button

Modelled on the one on netsnaplab.com. A pill at the bottom right ("Feedback"; an icon-only circle on phones) opens a small panel: what it's about (something's wrong, idea, other), the message, an optional email, and **Include technical details** (on by default) with **See exactly what's sent**. On an error page the pill turns into "Report a problem" and the panel says the error was already logged.

The panel is a native modal `<dialog>` (inert page behind, Escape closes, focus returns); on phones it's a bottom sheet kept above the on-screen keyboard, and the round button hides while someone types into the page. Before JavaScript runs, the button is a plain link to `/feedback`. It posts to `/api/feedback` with `fetch`, so a failure (offline, rate limit) shows inside the panel with the draft kept, and the page underneath is never replaced or reloaded. Signing out clears an unsent draft and the recent steps. On /sent, an office that didn't accept the message also turns the button into "Report a problem" and attaches those offices.

Technical details are a snapshot taken when the panel opens (the preview shows exactly that snapshot): the page as a **route template** (`/u/[handle]`, `/c/[campaign]`; `/topics/[topic]`, `/senator/[name]`, since a mistyped slug could hold anything; fixed pages like `/write` as they are; anything else `[other]`), viewport/screen/pixel ratio, language, online/touch/dark-mode/reduced-motion, connection type, up to 5 errors seen, and the last 30 steps: page changes, clicks recorded by element, id and destination only (`button#find submit`, `a → /topics/[slug]`, never a label, since labels can show saved facts or addresses), and same-site requests that failed (method, route, status). Never form input, page text, titles, cookies, storage, query strings or the full user agent. `cleanDetails` in `feedback.server.ts` rebuilds them from known fields in exactly those shapes (anything else is dropped), scrubs error text (links, quoted values and paths replaced), drops extension noise, and keeps failed office ids (bioguide only, from /sent) only when the box is ticked; they're stored in `feedback.context.technical` and put in the triage issue in a collapsed block. The feedback handler rate-limits before reading the body and reads at most 64 KB. The site sends `Referrer-Policy: strict-origin`, so the report's request never carries the page's query string (like a signed `/sent?r=…` receipt) into logs.

### "It's fixed" emails

Someone who leaves an email with a **problem or idea** (`notify_when_fixed`, migration 0008; older rows and "Other" feedback never get one) is emailed once by `emailFixedReports` (hourly) when all of these hold:

- the issue was **closed as completed**;
- it has a comment whose first line is `Fixed in sinak/democracy.io@<full 40-character merge sha>` (the AI fixer writes it; do the same when closing one by hand). Comments that carry a report (duplicates) are never read for it;
- that commit is in the build this Worker runs. `vite.config.ts` bakes the build's last 120 days of commit hashes into the bundle, so the production Worker only emails once production has the fix. Build from full history: CI checks out with `fetch-depth: 0`, and a deploy from Sina's Mac uses the full clone.

Each run looks at up to 25 waiting issues (in rotation), reading the issue and its comments directly. Each address is claimed just before its email (two runs can't both send; an interrupted run leaves the rest waiting), one email goes to each address per issue, and the address is then deleted. A keyed hash of issue and address (`notified_key`, HMAC with `IP_SALT`) is kept so a duplicate moved onto an issue later doesn't email the same person again. Only forms whose copy promises the email send `notify_when_fixed=1`; without it (a page loaded before that copy existed) the address is for a reply only. The email is a fixed text with no words from the report. A failed send is marked, not retried, and shows on /admin/feedback for a personal reply. Closed as not planned: nobody is emailed and checking stops (shown on /admin/feedback), except that a `Duplicate of #N` comment moves the waiting reporters to issue N. Fixes that are only contact-congress YAML changes have no "Fixed in" commit here, so they email nobody.

Errors are scrubbed before they're stored: emails, phone numbers, street addresses, ZIP codes, long numbers and URL query strings are replaced. Feedback is stored as written (it's private), deleted after a year, exported with an account and deleted with it.

## Sentry

Every error that lands in `error_groups` also goes to [Sentry](https://taskforceis.sentry.io/issues/?project=4512581983207424) (org `taskforceis`, project `democracy-io`, Sina's sponsored plan). Sentry adds what our own table can't: stack traces mapped back to the source with source maps, the steps before each error (breadcrumbs), and which release an error first appeared in. Our own pipeline stays: it's what files triage issues for the AI fixer, it works with nothing but D1, and it feeds the Feedback panel's "recent errors". Sentry is where you (or the fixer) go to read an error properly. If Sentry is ever dropped or swapped (GlitchTip and Bugsink take the same SDK and DSN format), nothing else changes.

**Privacy.** Sentry gets errors, not people:

- Browser reports go to our own `/api/diag` (`app/lib/sentry-tunnel.server.ts`). The DSN is public, so the tunnel trusts nothing: it reads at most 256 KB (counted as it reads), takes the envelope apart, keeps only one error event for our own DSN (no attachments, replays, sessions or traces, and no payload with a `type`, whatever its item header says), rebuilds it field by field, sets environment and release from our own settings (so nobody can post as the production release), and sends a fresh envelope, passing Sentry's rate-limit headers back. Malformed input gets a 400, never an error report of our own. It takes POST only, 60 an hour per visitor and 1,000 real error events an hour for the whole site (junk doesn't count against that). Only our own SDK name and a plain version go in the envelope header, and browser and OS names must be known ones. Sentry sees the Worker's Cloudflare address, never a visitor's (the forwarded request carries none of the visitor's headers). The project also has "Prevent storing of IP addresses" and server-side data scrubbing on.
- The SDKs collect nothing about the person (`SENTRY_DATA_COLLECTION` in `app/lib/error-privacy.ts`: no user, cookies, bodies, query strings, local variables; only the User-Agent header, which is turned into browser and OS names and versions and never sent itself). It lists every option, so an SDK update that adds a new kind of data fails the typecheck until someone decides on it. No trace headers go out on our requests to other services, and trace headers callers send us are dropped before Sentry sees the request.
- Before anything leaves, `sanitizeEvent` and `sanitizeBreadcrumb` (same file) rebuild the event from an allowlist (anything not listed, such as threads, spans, measurements, fingerprints, extra data, function names or mechanism data, is left out) and:
  - keep an error **message** only if it's one of a fixed list of common ones (`safeErrorMessage`: "Cannot read properties of undefined (reading 'map')", "x is not a function", "Failed to fetch", React's minified errors and so on), in its fixed wording plus the code name it mentions. Every other message becomes `[message withheld]`: messages can quote what someone typed, and four review rounds showed no word list or scrubber can reliably tell letter text from error wording. The exception type, the stack and the steps are still there, and our own `error_groups` table (`/admin/feedback`, and the triage issue) keeps a scrubbed copy of every message. If a common message keeps showing up withheld, add it to `TEMPLATES` or `FIXED_PREFIXES`;
  - turn our page addresses into route templates (`/u/[handle]`) and strip query strings everywhere; the services we call (exact host names: Smarty, HERE, OpenRouter, GitHub) keep only their host, any other site is `[external]`, and `file:`, `blob:` and similar frames only their scheme. Our built files (`/assets/*-<hash>.js`, `/embed.js`, `/voice-worklet.js`, and the Worker's `index.js`) keep their names so source maps match;
  - keep only a few contexts (no time zone), known browser and OS names, and our own tags (`source`, `route`, `page`, `step`, `cron`) with values of the expected shape;
  - keep only two kinds of steps: page changes (route templates) and requests that failed (method, URL, status). No console output, clicks or typing (a button's label can hold someone's text), no requests to pages behind sign-in (account, admin, welcome, campaign editing), and page changes to or from them say only `[signed-in]`. Capitalised code names in messages ('Alice' in "reading 'Alice'") become `[name]`, in case a typed name was used as a key.
- Signing out clears the steps Sentry recorded, like the Feedback panel's.
- No session replay, no tracing (spans would carry third-party URLs), no feedback widget, no release-health sessions.

**Browser.** `app/lib/diag-client.ts` (named so content blockers that match "sentry" can't break the main bundle) loads the SDK (`app/lib/diag-sdk.ts`, about 35 KB gzipped) when the browser is idle after the page loads, or at once when an error comes first, so it never slows the page; if a blocker stops it, nothing else breaks. An inline script in `<head>` holds errors from before any of our code runs and, if our code never takes over (5 seconds after load, or when the page closes), sends them to `/api/errors` itself; our own scripts that fail to load are sent to `/api/errors` at once; `report-error.ts` takes over as soon as its code loads (before hydration) and forwards each error, at most 5 per page, holding up to 5 that happen before the SDK arrives, each tagged with the page it happened on. Errors from extensions, ad blockers and flaky networks (`isClientNoise`) are skipped before they count. Uncaught errors are marked unhandled; ones an error page showed stay handled. No client reports (they'd be extra requests to `/api/diag`). The server puts the DSN, environment and release in `<meta name="dio-sentry">` (root.tsx); no meta tag, no Sentry.

**Worker.** `workers/app.ts` is wrapped in `withSentry` (fetch, queue, cron; the cron awaits all its jobs, even when one fails, so events are sent before it ends). The Worker has no dedupe: one client serves many visitors in an isolate, so the same error from two of them must count twice. `handleError` in `entry.server.tsx` captures loader, action and render errors, including ones while streaming, and each failing step of the hourly jobs is captured too. `SENTRY_DSN` unset, or `npm run dev` without `SENTRY_DEV=1`: the client is switched off and drops everything (never left to the SDK's defaults, which would read the DSN from the Worker's variables).

**Source maps.** Builds with `SENTRY_AUTH_TOKEN` set (CI from the repo secret; Sina's Mac from `apps/web/.dev.vars`, which the Cloudflare plugin also copies into the gitignored `build/server/`, as it does every other local secret) run `@sentry/vite-plugin`: it creates a release named after the commit, injects debug IDs and uploads the browser's and the Worker's source maps. The browser's maps are deleted from the build afterwards (never served); the Worker's stay for Cloudflare. If Sentry is down the upload fails and the build carries on.

**Checking it works.** `/admin/feedback` has a "Send a test error" button (one error from the Worker, one from the browser, straight to Sentry, so no triage issue is filed).



`runTriage` in `app/lib/scheduled.server.ts`:

1. **Feedback**: an AI model classifies each item as bug, idea, question, praise or spam, writes a title and a summary *without personal details*, and spots duplicates of open issues. Bugs and ideas become issues labelled `from-site` + `bug`/`idea` (duplicates become comments). Anything the AI calls spam stays on /admin/feedback as "Not filed" so a misjudged report isn't lost; only the hidden honeypot field and the admin Spam button hide feedback. The original text and any reply email never leave D1.
2. **Errors**: each new error group becomes an `error` issue. Issues get a comment only when the count at least doubles (and by 5+). An error that comes back after its issue was closed as fixed reopens it; one closed as *not planned* (not ours) stays closed and only gets those growth comments.
3. **Failing forms**: an office with 3+ failures and a 50%+ failure rate over 7 days (ignoring relay outages and unsolved CAPTCHAs) gets a `broken-form` issue, or a comment on the one the Form check already opened. If nearly every office fails at once, one `delivery-outage` issue is filed instead: that's Phantom or its credentials, not a form. Only deliveries since the office was last known to be fine count: since it recovered, or since the last hour it was on the no-contact-form list. So an office that comes off that list isn't flagged for the failures that put it there.

Nothing is filed until `TRIAGE_REPO` and `TRIAGE_GITHUB_TOKEN` are set; until then everything is still visible at `/admin/feedback`. The weekly digest email now includes feedback counts, ideas, and failing forms.

## Form check (daily, GitHub Actions)

Message delivery goes through Phantom of the Capitol (run by Action Network), which fills each office's web form by following a YAML file in [unitedstates/contact-congress](https://github.com/unitedstates/contact-congress). When an office changes its website, its YAML breaks.

`apps/form-check` opens each current senator's form in headless Chromium and follows the YAML **without submitting**: it fills fields with sample data, checks every selector and option list, stops at the first `click_on`, and looks for required fields the YAML doesn't fill. Results:

- `ok` / `warning` (e.g. new topic options) / `broken` / `incomplete` (a multi-step form or an unknown step: not all of it could be checked) / `blocked` (bot protection) / `skipped` (CWC stub) / `error` (the checker failed). Only `broken` opens issues, and only `ok`/`warning` closes them.
- Safety: it only visits https pages on senate.gov or house.gov, stops before the first `click_on` or any javascript step that clicks or submits, and once it starts filling fields it answers every non-GET request locally. An in-page guard also disables `form.submit()`, `requestSubmit()`, submit events and `sendBeacon`, and WebSockets and service workers are blocked. Chromium's sandbox stays on.
- A required field the site has already filled in (like a State select preset to the senator's state) isn't reported as new.
- `broken` offices get a `broken-form` issue in the triage repo, updated only when the problems change and closed when the form passes again. Issues the Worker opened from failed deliveries stay open until messages get through.
- Each run uploads a `form-check-artifacts` artifact with a screenshot and the form's HTML per office, so a fix can be written without visiting the site.

Run it by hand: Actions → Form check → Run workflow. To check a proposed fix, set `cc_ref` to its contact-congress branch and `members` to the bioguide id, with `file_issues` off. Locally (needs Chromium and access to senate.gov):

```sh
npm run form-check -- --repo ../contact-congress --members S001150 --artifacts /tmp/fc
```

House offices aren't checked: their messages go through the House's CWC API, not web forms. A House failure shows up only as a bare `error`. One known cause is handled in code: the House rejects subjects shorter than 6 characters, so `officeSubject` (`packages/core/src/potc-message.ts`) sends a short one as "Regarding …". The row keeps the subject as written, so `subject_length` under 6 on a delivered House row is expected.

## The AI fixer (scheduled Claude session, twice daily)

Instructions: [docs/ai-fixer.md](ai-fixer.md). It runs daily at 9:31 AM and 3:31 PM Pacific (the scheduled task uses CRON_TZ=America/Los_Angeles, so it follows daylight saving time), well after the morning Form check. It works through open triage issues and opens fix PRs against `revamp`. It merges a PR itself (which deploys to staging) only when CI is green, the diff is small, it stays out of protected files (auth, privacy, CI, dependencies, migrations, the triage code itself), and an independent review of the diff alone finds no problem; otherwise it leaves the PR for Sina. For broken YAMLs it opens PRs to unitedstates/contact-congress, which Action Network merges.

## Setup

1. **Triage repo**: a private repo (e.g. `sinak/democracy-io-triage`) with labels `from-site`, `bug`, `idea`, `error`, `broken-form`, `delivery-outage`, `needs-sina`, `ai-in-progress`, `ai-skip`.
2. **Token**: a fine-grained personal access token with access to the triage repo only, permission *Issues: read and write*. Store it as the repo secret `TRIAGE_GITHUB_TOKEN`, and set the repo Actions *variable* `TRIAGE_REPO` to `owner/name`. The staging deploy copies both to the Worker and the Form check uses them; for production, `wrangler secret put` them.
3. `.github/workflows/form-check.yml` must also be on `master` (scheduled workflows only run from the default branch).
