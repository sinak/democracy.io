#!/usr/bin/env bash
# Run one of the scheduled maintenance jobs with the Codex CLI on Sina's Mac.
# See docs/codex-runs.md.
#
#   scripts/codex-run.sh ai-fixer
#   scripts/codex-run.sh inbox-triage
#
# Run it from inside the main checkout. Scheduled runs use the newest copy:
#   git fetch -q origin revamp && bash <(git show origin/revamp:scripts/codex-run.sh) ai-fixer
#
# Each run gets a fresh worktree of origin/revamp under
# .worktrees/codex-runs/<job>-<time>/wt and writes Codex's final message to
# summary.md next to it. The script prints that summary when Codex finishes.
set -euo pipefail

job="${1:-}"
case "$job" in
  ai-fixer) doc="docs/ai-fixer.md" ;;
  inbox-triage) doc="docs/contact-inbox.md" ;;
  *) echo "usage: $0 ai-fixer|inbox-triage" >&2; exit 2 ;;
esac

repo="$(git rev-parse --path-format=absolute --git-common-dir)"
repo="$(dirname "$repo")"
model="${CODEX_MODEL:-gpt-6.3-astra}"
effort="${CODEX_EFFORT:-high}"
stamp="$(date -u +%Y%m%d-%H%M)"
runs="$repo/.worktrees/codex-runs"
run="$runs/$job-$stamp"
wt="$run/wt"

mkdir -p "$run"
git -C "$repo" fetch -q origin revamp
git -C "$repo" worktree add -q --detach "$wt" origin/revamp

# Gmail through the ChatGPT connector: read-only tools only. Everything else
# (send, draft, forward, delete, archive, labels) is switched off for the run.
gmail="connector_2128aebfecb84f64a069897515042a44"
gmail_read='{"search_emails"={enabled=true},"search_email_ids"={enabled=true},"read_email"={enabled=true},"read_email_thread"={enabled=true},"batch_read_email"={enabled=true},"batch_read_email_threads"={enabled=true},"read_attachment"={enabled=false},"list_labels"={enabled=true},"get_profile"={enabled=true}}'
gmail_args=(-c "apps.$gmail.default_tools_enabled=false" -c "apps.$gmail.tools=$gmail_read")
if [ "$job" != "inbox-triage" ]; then
  gmail_args=(-c "apps.$gmail.enabled=false")
fi

prompt="You are running unattended as democracy.io's scheduled \"$job\" job, started from Sina's Claude project. Nobody is watching this run and nobody can answer questions until it ends; your final message is posted to the project as the run's report.

Your working tree is a fresh worktree of origin/revamp: $wt (the main checkout is $repo; keep every file you create under $repo/.worktrees/).
First read docs/codex-runs.md (what is different when Codex runs these jobs), then follow $doc exactly, and AGENTS.md.
Finish with the short summary that $doc asks for, as plain Markdown. Never put people's names, email addresses, street addresses or phone numbers in that summary."

echo "Codex $job run: $run" >&2
set +e
codex exec \
  --strict-config \
  -m "$model" \
  -c "model_reasoning_effort=\"$effort\"" \
  -c 'approval_policy="never"' \
  --sandbox workspace-write \
  -c sandbox_workspace_write.network_access=true \
  -C "$wt" \
  --add-dir "$repo/.git" \
  --add-dir "$repo/.worktrees" \
  --add-dir "$HOME/.npm" \
  --add-dir "$HOME/Library/Preferences/.wrangler" \
  "${gmail_args[@]}" \
  -o "$run/summary.md" \
  "$prompt" < /dev/null > "$run/codex.log" 2>&1
status=$?
set -e

echo "exit $status" >> "$run/codex.log"
if [ -s "$run/summary.md" ]; then
  cat "$run/summary.md"
else
  echo "Codex finished with exit code $status and no summary. Last lines of the log:"
  tail -n 40 "$run/codex.log"
fi

# The worktree is throwaway (branches Codex pushed live on GitHub). Keep the
# summary and log, and drop run folders older than 14 days.
git -C "$repo" worktree remove --force "$wt" || true
find "$runs" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} + 2>/dev/null || true
exit "$status"
