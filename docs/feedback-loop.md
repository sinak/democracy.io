# Feedback, error tracking and the AI fixer

How problems on democracy.io get found and fixed, mostly without a person in the loop.

```
Feedback button ────┐
people ──/feedback──┤
browsers ─/api/errors┤                      hourly Worker cron         private triage repo        AI fixer, every 6 hours
Worker errors ───────┼──► D1 (private) ──► AI triage + redaction ──► GitHub issues ──────────► fix PRs, merged when CI is green
failed deliveries ───┘        ▲                                           ▲                       contact-congress YAML PRs
                              └── "it's fixed" email to the reporter ◄────┤ (closed as completed, fix deployed)
daily Form check (GitHub Action) ─────────────────────────────────────────┘
```

## What collects what

| Source | Where it lands | Code |
|---|---|---|
| The floating **Feedback** button, bottom right on every page | `feedback` table (through the `/feedback` action) | `app/components/feedback-button.tsx`, `app/lib/feedback-context.ts` |
| "Report a problem or suggest an idea" (footer, failed sends; works without JavaScript) | `feedback` table | `apps/web/app/routes/feedback.tsx` |
| Browser errors (`window.onerror`, unhandled rejections, error boundaries) | `error_groups`, grouped by fingerprint | `app/lib/report-error.ts`, `app/routes/api.errors.ts` |
| Server errors (loaders, actions, rendering), queue and cron failures | `error_groups` | `app/entry.server.tsx`, `workers/app.ts` |
| Offices whose real deliveries keep failing | `form_health` | `app/lib/triage.server.ts` (`checkFormHealth`) |
| Office forms that no longer match their YAML | issues directly | `apps/form-check`, `.github/workflows/form-check.yml` |

### The Feedback button

Modelled on the one on netsnaplab.com. A pill at the bottom right ("Feedback"; an icon-only circle on phones) opens a small panel: what it's about (something's wrong, idea, other), the message, an optional email, and **Include technical details** (on by default) with **See exactly what's sent**. On an error page the pill turns into "Report a problem" and the panel says the error was already logged.

The panel is a native modal `<dialog>` (inert page behind, Escape closes, focus returns); on phones it's a bottom sheet kept above the on-screen keyboard, and the round button hides while someone types into the page. Before JavaScript runs, the button is a plain link to `/feedback`. On /sent, an office that didn't accept the message also turns the button into "Report a problem" and attaches those offices.

Technical details are a snapshot taken when the panel opens (the preview shows exactly that snapshot): the page as a **route template** (`/u/[handle]`, `/c/[campaign]`, long ids as `[id]`), viewport/screen/pixel ratio, language, online/touch/dark-mode/reduced-motion, connection type, up to 5 errors seen, and the last 30 steps: page changes, clicks recorded by element, id and destination only (`button#find submit`, `a → /topics/[slug]`, never a label, since labels can show saved facts or addresses), and same-site requests that failed (method, route, status). Never form input, page text, titles, cookies, storage, query strings or the full user agent. `cleanDetails` in `feedback.server.ts` rebuilds them from known fields in exactly those shapes (anything else is dropped), scrubs and link-strips error text, and drops extension noise; they're stored in `feedback.context.technical` and put in the triage issue in a collapsed block. The `/feedback` action rate-limits before reading the body and reads at most 64 KB.

### "It's fixed" emails

Someone who leaves an email with a **problem or idea** (`notify_when_fixed`, migration 0008; older rows and "Other" feedback never get one) is emailed once by `emailFixedReports` (hourly) when all of these hold:

- the issue was **closed as completed**;
- it has a comment `Fixed in sinak/democracy.io@<commit>` (the AI fixer writes it; do the same when closing one by hand);
- that commit is in the build this Worker runs. `vite.config.ts` bakes the build's last 120 days of commit hashes into the bundle, so the production Worker only emails once production has the fix. CI checks out full history for this.

Rows for the issue are claimed before sending (two runs can't both send), one email goes to each address, and the address is then deleted. The email is a fixed text with no words from the report. A failed send is marked, not retried, and shows on /admin/feedback for a personal reply. Issues closed as not planned email nobody. Fixes that are only contact-congress YAML changes don't get a "Fixed in" commit here, so they email nobody.

Errors are scrubbed before they're stored: emails, phone numbers, street addresses, ZIP codes, long numbers and URL query strings are replaced. Feedback is stored as written (it's private), deleted after a year, exported with an account and deleted with it.

## Triage (hourly, in the Worker's cron)

`runTriage` in `app/lib/scheduled.server.ts`:

1. **Feedback**: an AI model classifies each item as bug, idea, question, praise or spam, writes a title and a summary *without personal details*, and spots duplicates of open issues. Bugs and ideas become issues labelled `from-site` + `bug`/`idea` (duplicates become comments). Anything the AI calls spam stays on /admin/feedback as "Not filed" so a misjudged report isn't lost; only the hidden honeypot field and the admin Spam button hide feedback. The original text and any reply email never leave D1.
2. **Errors**: each new error group becomes an `error` issue. Issues get a comment only when the count at least doubles (and by 5+). An error that comes back after its issue was closed reopens it.
3. **Failing forms**: an office with 3+ failures and a 50%+ failure rate over 7 days (ignoring relay outages and unsolved CAPTCHAs) gets a `broken-form` issue, or a comment on the one the Form check already opened. If nearly every office fails at once, one `delivery-outage` issue is filed instead: that's Phantom or its credentials, not a form.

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

House offices aren't checked: their messages go through the House's CWC API, not web forms.

## The AI fixer (scheduled Claude session, every 6 hours)

Instructions: [docs/ai-fixer.md](ai-fixer.md). It runs at 00:23, 06:23, 12:23 and 18:23 UTC, a few minutes after the hourly triage. It works through open triage issues and opens fix PRs against `revamp`. It merges a PR itself (which deploys to staging) only when CI is green, the diff is small, it stays out of protected files (auth, privacy, CI, dependencies, migrations, the triage code itself), and an independent review of the diff alone finds no problem; otherwise it leaves the PR for Sina. For broken YAMLs it opens PRs to unitedstates/contact-congress, which Action Network merges.

## Setup

1. **Triage repo**: a private repo (e.g. `sinak/democracy-io-triage`) with labels `from-site`, `bug`, `idea`, `error`, `broken-form`, `delivery-outage`, `needs-sina`, `ai-in-progress`, `ai-skip`.
2. **Token**: a fine-grained personal access token with access to the triage repo only, permission *Issues: read and write*. Store it as the repo secret `TRIAGE_GITHUB_TOKEN`, and set the repo Actions *variable* `TRIAGE_REPO` to `owner/name`. The staging deploy copies both to the Worker and the Form check uses them; for production, `wrangler secret put` them.
3. `.github/workflows/form-check.yml` must also be on `master` (scheduled workflows only run from the default branch).
