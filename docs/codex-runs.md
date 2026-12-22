# Scheduled jobs run by Codex

**Paused since 2026-12-21.** Claude runs both jobs again until Sina says otherwise, so don't start `scripts/codex-run.sh` from a scheduled run. To switch back, turn the two "via Codex" scheduled tasks in the Claude project on again and turn Claude's two off. The rest of this page describes how it works when it's on.

From 2026-12-15 to 2026-12-21 the two twice-daily jobs, the AI fixer (docs/ai-fixer.md) and the contact@ inbox triage (docs/contact-inbox.md), were done by the Codex CLI (`gpt-6.3-astra`, high reasoning effort) on Sina's Mac instead of by Claude. Results landed in Sina's Claude project:

1. A scheduled task in the Claude project starts a thread (around 9:30 AM and 3:30 PM Pacific).
2. That thread starts Remote Control on Sina's Mac in `~/Git/democracy.io`, which runs the newest `scripts/codex-run.sh` from `origin/revamp` (`git fetch -q origin revamp && bash <(git show origin/revamp:scripts/codex-run.sh) ai-fixer`, or `inbox-triage`).
3. The script makes a fresh worktree of `origin/revamp` under `.worktrees/codex-runs/<job>-<time>/`, runs `codex exec` there with the job's doc, and prints Codex's final message (also saved as `summary.md` beside the worktree, with `codex.log`).
4. For the AI fixer, the Claude session on the Mac then does what Codex can't: the TEST sends for fixed contact forms and the independent review and merge step (below).
5. The thread posts the summary in the project.

The Mac has to be awake with the Claude desktop app running. If Remote Control can't reach it, the run is skipped and the thread says so.

## How Codex is run

- `--sandbox workspace-write` with network on and `approval_policy="never"`: a command that needs more access fails instead of being approved by Codex's automatic reviewer. Writable: the run's worktree, the repo's `.git`, `.worktrees/` (the contact-congress checkout and send-test output live there), `~/.npm` and `~/.wrangler` (wrangler's login lives in `~/.wrangler/config/default.toml`; it must be writable or wrangler can't save a refreshed token and every run reports the login as expired). `gh` and `git push` (SSH) use Sina's own credentials.
- **SSH to the relay droplet**: use the `democracy-new` host alias (`ssh -o BatchMode=yes democracy-new ...`), which picks the right key from `~/.ssh/config`. `root@209.38.77.171` by IP uses no key and fails with `Permission denied (publickey)`. Read-only from a scheduled run: GETs against Phantom (docs/ai-fixer.md), no restarts, deploys or edits on the droplet.
- `--strict-config`, so a mistyped override fails the run rather than being ignored.
- Gmail: Codex reaches Sina's Gmail through the ChatGPT Gmail connector its sign-in brings. The script turns that connector off for the AI fixer and, for the inbox triage, allows only its read tools (search and read emails and threads, list labels, profile). Send, draft, forward, delete, archive and label tools are switched off for the run, so the inbox rules hold even if an email tries to talk Codex into something.

## What is different under Codex

The job docs were written for Claude. Where they name a Claude tool, do this instead:

- **No subagents and no PR subscriptions.** Wait for CI with `gh pr checks <n> --watch --fail-fast` (give up after 30 minutes and say so). Don't merge anything yourself: when a PR meets every merge guardrail in docs/ai-fixer.md and CI is green, end your summary with a line `Ready for review: sinak/democracy.io#<n> (triage #<m>)`. The Claude session that started you reviews the diff independently (a different model from you, with only the diff, AGENTS.md and docs/revamp-scope.md), merges it if the review passes, and does the post-merge steps (the `Fixed in` comment and closing the triage issue). Leave those to it.
- **No Sentry connector.** Work from the triage issue's technical details block, as docs/ai-fixer.md allows.
- **Test sends** (docs/ai-fixer.md, Broken forms step 5): Chromium can't start inside Codex's macOS sandbox (it fails at `bootstrap_check_in`), so don't run `send-test.mjs` yourself and don't label the issue `needs-sina` for that alone. Once the Form check passes on your pushed `dio-fix/<bioguide>-<date>` branch, end your summary with a line `Needs TEST send: <bioguide> <branch> (triage #<m>)`, plus a line saying which option you changed. The Claude session that started you does the dry run and the one real send outside the sandbox, opens the contact-congress PR if the TEST is delivered, and comments on the triage issue. A form with a reCAPTCHA needs Sina to solve it in a headed send-test; that session asks.
- **Gmail** (inbox triage): the tools are `search_emails`, `read_email_thread` and so on from the Gmail connector. Link a thread as `https://mail.google.com/mail/u/0/#all/<thread id>` (no email address in the link).
- **No production deploys** from a scheduled run. Merges to `revamp` deploy staging through CI as usual.

## Running one by hand

From the Mac's main checkout: `scripts/codex-run.sh inbox-triage`. Override the model or effort with `CODEX_MODEL=... CODEX_EFFORT=...`. Run folders older than 14 days are deleted by the next run; they can hold email subjects, so keep them inside `.worktrees/`.
