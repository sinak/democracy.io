# Pull request preview deploys

Each pull request gets its own preview of `apps/web`, served by the **staging** Worker
(`democracy-io-staging`) with the **staging** D1 database. The `preview` job in
`.github/workflows/ci.yml` runs after `check` passes, uploads a new Worker version with the
alias `pr-<number>`, and posts (then keeps updating) one comment on the PR with:

- the PR URL, `https://pr-<number>-democracy-io-staging.<your-subdomain>.workers.dev`, which
  always points at the latest push to that PR
- the URL for that exact commit's version

Uploading a version does **not** change what staging or production serve. Nothing goes live
until someone runs `wrangler deploy` or `wrangler versions deploy`.

When `CLOUDFLARE_API_TOKEN` is not set, the job logs a notice and finishes green without
deploying. PRs from forks never receive secrets, so they skip the same way.

## One-time setup

### 1. Create the API token

Cloudflare dashboard → **My Profile → API Tokens → Create Token → Create Custom Token**.

| Setting | Value |
|---|---|
| Name | `democracy.io GitHub preview deploys` |
| Permissions | **Account · Workers Scripts · Edit** |
| | **Account · D1 · Edit** |
| | **Account · Queues · Edit** (for staging deploys, see `docs/staging.md`) |
| Account Resources | Include → *the democracy.io account only* |
| Zone Resources | none needed (previews use workers.dev, not a custom route) |
| Client IP filtering | leave empty (GitHub runners have changing IPs) |
| TTL | optional; set an end date if you want it to expire |

Why each permission:

- *Workers Scripts: Edit* lets Wrangler upload a new version of `democracy-io-staging`, read
  the account's workers.dev subdomain, and create the preview alias.
- *D1: Edit* covers the Worker's `DB` binding to `democracy-io-staging` and leaves room to
  apply staging migrations from CI later (`npm run db:migrate:staging --workspace apps/web`).

No user-level permissions are needed, because the workflow passes the account ID directly.
If Wrangler still reports an authentication error (code 10000), recreate the token from the
**Edit Cloudflare Workers** template, keep the account restriction, and add *Account · D1 · Edit*.

### 2. Add two repository secrets

GitHub → repo **Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | the token from step 1 |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → **Workers & Pages**, the Account ID in the right sidebar |

If the token is set but the account ID is missing, the job fails with a message saying so,
rather than skipping.

### 3. Make sure the staging Worker exists

`wrangler versions upload` only adds versions to a Worker that already exists. The
`deploy-staging` job creates `democracy-io-staging` on the first push to `revamp` after the
token is added (see `docs/staging.md`), so previews start working after that.

Preview URLs follow `workers_dev`, which is on by default. If you ever set
`"workers_dev": false` in `wrangler.jsonc`, also set `"preview_urls": true`, or the job will
fail with "No preview URL".

## Things to know

- **Environment selection.** The Cloudflare Vite plugin writes the chosen environment into
  `build/server/wrangler.json`. The workflow sets `CLOUDFLARE_ENV=staging` for the build *and*
  the upload. Passing only `wrangler versions upload --env staging` after a plain build is
  ignored by Wrangler and would upload to the production Worker instead.
- **Shared staging data.** Every preview uses the same staging D1 database. A PR that adds a
  migration needs it applied to staging (`npm run db:migrate:staging`) before its preview works.
- **Cleanup.** Aliases are not removed when a PR closes. Cloudflare keeps the 1000 most recently
  deployed aliases and drops the oldest after that.
- **Turning it off.** Delete the `CLOUDFLARE_API_TOKEN` secret; the job goes back to skipping.
