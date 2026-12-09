# Feedback, error tracking and the AI fixer

How problems on democracy.io get found and fixed, mostly without a person in the loop.

```
people ──/feedback──┐
browsers ─/api/errors┤                      hourly Worker cron         private triage repo        daily AI fixer
Worker errors ───────┼──► D1 (private) ──► AI triage + redaction ──► GitHub issues ──────────► fix PRs, merged when CI is green
failed deliveries ───┘                                                    ▲                       contact-congress YAML PRs
daily Form check (GitHub Action) ─────────────────────────────────────────┘
```

## What collects what

| Source | Where it lands | Code |
|---|---|---|
| "Report a problem or suggest an idea" (footer, error pages, failed sends) | `feedback` table | `apps/web/app/routes/feedback.tsx` |
| Browser errors (`window.onerror`, unhandled rejections, error boundaries) | `error_groups`, grouped by fingerprint | `app/lib/report-error.ts`, `app/routes/api.errors.ts` |
| Server errors (loaders, actions, rendering), queue and cron failures | `error_groups` | `app/entry.server.tsx`, `workers/app.ts` |
| Offices whose real deliveries keep failing | `form_health` | `app/lib/triage.server.ts` (`checkFormHealth`) |
| Office forms that no longer match their YAML | issues directly | `apps/form-check`, `.github/workflows/form-check.yml` |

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

## The AI fixer (daily scheduled Claude session)

Instructions: [docs/ai-fixer.md](ai-fixer.md). It works through open triage issues and opens fix PRs against `revamp`. It merges a PR itself (which deploys to staging) only when CI is green, the diff is small, it stays out of protected files (auth, privacy, CI, dependencies, migrations, the triage code itself), and an independent review of the diff alone finds no problem; otherwise it leaves the PR for Sina. For broken YAMLs it opens PRs to unitedstates/contact-congress, which Action Network merges.

## Setup

1. **Triage repo**: a private repo (e.g. `sinak/democracy-io-triage`) with labels `from-site`, `bug`, `idea`, `error`, `broken-form`, `delivery-outage`, `needs-sina`, `ai-in-progress`, `ai-skip`.
2. **Token**: a fine-grained personal access token with access to the triage repo only, permission *Issues: read and write*. Store it as the repo secret `TRIAGE_GITHUB_TOKEN`, and set the repo Actions *variable* `TRIAGE_REPO` to `owner/name`. The staging deploy copies both to the Worker and the Form check uses them; for production, `wrangler secret put` them.
3. `.github/workflows/form-check.yml` must also be on `master` (scheduled workflows only run from the default branch).
