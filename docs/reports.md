# Monthly reports

The first edition covers January 2027. Its scheduled release is Tuesday, February 2, 2027 at 9 AM Eastern (14:00 UTC). Every edition requires approval. Creating or editing a draft never schedules it.

## Review and release

1. Sign in with an account in `ADMIN_EMAIL` and open `/admin/reports`. The production hourly job emails a link once the previous month's draft is ready. To test or recover a missing edition, choose any finished UTC month. Opening an existing month leaves it unchanged.
2. Check **Current request coverage**. The read count includes letters with a request, letters with no specific request and unusable replies. Letters still waiting and letters sent before tracking began or without text are separate. These exact counts are live and visible only to admins. The draft is a snapshot. If any letters are waiting, start over after tagging catches up to include them.
3. Check suggested issues with at least five letters. Use `/admin/issues` to approve or merge them. Choose **Start over**, tick the confirmation and confirm the rewrite to pick up topic decisions, late deliveries or new ask classifications. This recounts the whole month and discards all edits. Only drafts can be regenerated.
4. Read the story against the charts and linked sources. Verify that each figure describes the right group, every news claim is supported, and shared wording is explained alongside large counts. Check for personal details and quotes. A spike alone shows neither public opinion nor the reason people wrote. The automated checks catch common errors but cannot verify the meaning of every sentence.
5. Edit the headline, dek, headings, paragraphs and ask labels. Keep the direction in the label, for example “Vote against the defense bill.” Matching labels in a policy area merge case-insensitively by adding their published counts. Check that you have kept opposing requests distinct. Edits affect only this edition. Save and review the warnings. A field error keeps your edits. A revision conflict means the saved edition changed, so copy any unsaved work before reloading. An explicit override lets the reviewer accept a warning.
6. For advance access, use **Copy link** beside the private reporter link. Anyone holding it can see the current edition for 14 days, including later edits. The token is signed with `SESSION_SECRET` and bound to this month and purpose. Previews are marked, private, uncached and excluded from indexing. Once public, the preview redirects to the regular edition. CSVs and share cards require public release.
7. Choose **Publish now** or the first Tuesday of the next month at 9 AM in New York. The schedule option disappears after that time. The site checks approval and release time on each read. No publishing job is needed. **Unpublish** clears the release time and returns the edition to draft. Already downloaded or cached copies may persist.

## Counting and privacy

Apply `0018_reports.sql` before deploying the Worker. It is additive. `reports` already stores moderation reports, so editions live in `monthly_reports`. Ship the privacy page and hourly job together. Never backdate `report_meta.asks_since`. The first hourly run records it even without an API key.

* The ask tagger runs after the specific issue tagger. Only sends at or after that cutoff with text are eligible, including campaigns. It ignores test subjects starting with `TEST - please ignore`, errors and unsolved captchas. It asks OpenRouter for a single label or null under a strict schema with data collection denied. Matching normalized text in the same area can reuse an `ask` or `none` outcome by hash, including within the same run. No subjects, letters or individual answers go into logs.
* A run takes up to 120 batches, with five concurrent tasks and a two-minute window to start calls. At full throughput that covers 2,880 sends a day. Network failures, timeouts and unreadable replies remain pending. A parsed but invalid reply gets one immediate retry with the reason. A second invalid reply marks that letter `unusable`. Other letters never inherit that outcome.
* Request labels start with an action verb, use common names for legislation and programs, and have 2 to 10 words and at most 90 characters. Keep out quotes, URLs, @ signs and runs of five or more digits outside bill numbers. Public officials may be named only for requests about their office or official acts. Review every label for private names, identifying locations or other personal details before approval.
* In production, from January 2027 onward, the previous month is drafted when eligible asks are complete or on day two regardless. Check for partial coverage before approving. Late tags require a recount. The draft and jump emails use `alert_log` to suppress repeats.
* Count distinct batches delivered or queued, including those without a topic in the total. Exclude tests, errors and captchas. Policy areas include their active issues. The monthly report shows requests only under policy areas. States with more people usually send more letters. Suggested issues count toward their area only. Overall comparisons can use December 2026. Topic comparisons begin with February versus January 2027 because older tagging was different.
* `publish()` hides counts below five and rounds to the nearest five before computing percentages or ranking rows. There are no remainder buckets. Independent rounding and overlapping topics mean the rows need not add up. The CSV contains the same publishable topic and state pairs as the snapshot.
* Copy detection stays on the Worker. Ignore greetings, case, punctuation and whitespace. At least half the eight-word phrases must occur in five distinct letters in the group. Letters under 20 words need five exact normalized matches. Missing text is unknown. Report shares to the nearest ten percentage points using published copy and known-text counts, with at least 25 letters and 80% coverage. A suppressed numerator also hides the share.
* The strong model gets only the published snapshot and fresh briefs for leading topics. Numbers are checked against the snapshot or a brief cited in that section. Numbers in a law, section or bill name can be used with the matching name from a topic or request, but do not authorize a count. Sources are frozen with the story. The model gets up to two attempts to correct the rejected story using the reported problems, then the draft uses a marked template. The reviewer remains responsible for accuracy and neutrality.
* Production jump alerts compare the last seven days with the median of the preceding twelve seven-day windows, including zero weeks. A topic needs at least 100 letters and triple its usual count. Each topic can trigger once per seven days. When the oldest comparison window starts before 2026-12-11 17:28 UTC, the alert warns that the change from keyword sorting could explain the jump.

## Local fixture

Use a fresh local D1. Local databases that already ran the earlier version of migration 0018 need a fresh database for the revised schema. From the repository root run

```sh
npm run db:migrate:local
cd apps/web
npx tsx dev-fixtures/reports.ts
```

This creates 420 fictional sends for the last finished month and calls both taggers for the report (ask classification and story generation) through local stand-ins. The seed checks that the Education request for school meal funding has 60 letters. It refuses a database containing non-fixture sends or an approved target edition. Run it again to replace a fixture draft. Pass `2027-01` to simulate the first edition and inspect the schedule before February. Use a finished month for live regeneration.

For interactive rewrites run `node dev-fixtures/mock-services.mjs` in `apps/web`. Set `OPENROUTER_BASE_URL=http://localhost:8799`, a dummy `OPENROUTER_API_KEY`, a local `SESSION_SECRET`, `EMAIL_MODE=log`, `SITE_URL` pointing to the dev origin and a fictional `ADMIN_EMAIL` in `apps/web/.dev.vars`. Run `npm run dev` from the root and sign in with that address using the local sign-in link. Open `/admin/reports`. Publish only the local fixture to try the CSV and share image.
