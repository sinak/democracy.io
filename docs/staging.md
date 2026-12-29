# Staging

Staging runs the `revamp` branch on Cloudflare. It uses its own Worker
(`democracy-io-staging`), its own D1 database (`democracy-io-staging`) and its own delivery
queue (`democracy-io-delivery-staging`). Nothing it does touches production data.

Every push to `revamp` runs the `deploy-staging` job in `.github/workflows/ci.yml` once
`check` passes. The job:

1. creates the staging queue if it doesn't exist yet
2. applies any new D1 migrations to the staging database
3. builds `apps/web` for the staging environment
4. deploys the Worker, generating any secrets it still lacks (see below)

The address appears on the job's summary and under the repo's **Environments → staging**. It
is `https://democracy-io-staging.<your-subdomain>.workers.dev` until a custom domain is added.

Without `CLOUDFLARE_API_TOKEN` the job logs a notice and finishes green without deploying.

## Safe by default: no real deliveries

Staging gets a randomly generated `RELAY_SECRET` that does **not** match the production
relay's. The relay rejects every staging request, so staging can never send a real message
to Congress. The send flow will report the relay as unavailable, and queued deliveries will
retry and then stop. Testing end-to-end delivery needs a separate decision, such as a staging
relay or a dry-run mode.

## One-time setup (Sina)

### 1. Cloudflare API token

Use the same token as preview deploys (see `docs/preview-deploys.md`), with these permissions,
restricted to the democracy.io account:

| Permission | Why |
|---|---|
| Account · Workers Scripts · Edit | deploy the Worker, its secrets and its cron triggers |
| Account · D1 · Edit | apply migrations to the staging database |
| Account · Queues · Edit | create the staging queue and attach the Worker as its consumer |

### 2. Repository secrets

GitHub → **Settings → Secrets and variables → Actions**.

Required:

| Secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | the token from step 1 |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → **Workers & Pages**, Account ID in the sidebar |

Optional: each one is copied to the staging Worker on the next deploy when it's set. Without
them, staging still runs with features switched off.

| Secret | Without it |
|---|---|
| `SMARTY_AUTH_ID`, `SMARTY_AUTH_TOKEN` | address lookup fails, so the send flow stops at the address step |
| `HERE_API_KEY` | no address suggestions; the street field is plain text |
| `OPENROUTER_API_KEY` | topics fall back to keyword matching; AI help and moderation are off |
| `ADMIN_EMAIL` | nobody can open `/admin/issues` |

`SESSION_SECRET`, `IP_SALT` and `RELAY_SECRET` are generated on the first deploy and then kept.
To rotate one, delete it from the Worker (`npx wrangler secret delete NAME --env staging`) and
push again.

### 3. Check the staging database exists

`wrangler.jsonc` points staging at D1 database `democracy-io-staging`
(`357743a5-4113-4b8a-b8c4-eb02f80a104f`). If Cloudflare → **Storage & Databases → D1** doesn't
list it, create it with `npx wrangler d1 create democracy-io-staging` and put the new ID in
`apps/web/wrangler.jsonc` under `env.staging`.

### 4. Optional: a custom domain

`SITE_URL` for staging is `https://democracy-io-staging.waveform.workers.dev`, which is used in
email links and other absolute links. To serve staging from another address, open the `democracy-io-staging` Worker in the
Cloudflare dashboard → **Settings → Domains & Routes → Add → Custom domain**, then change
`SITE_URL` under `env.staging` in `apps/web/wrangler.jsonc` to match.

`staging.democracy.io` is not this Worker. It pointed at the legacy site on the droplet, which was
turned off on 2026-12-28 (see [Rollback](production.md#rollback)).

## Things to know

- **Email.** Sign-in links and message copies go through Cloudflare Email Sending from
  `hello@democracy.io`, so the democracy.io domain must be set up for Email Sending.
- **Crons.** Staging runs the hourly job (cleanup, moderation, issue tagging) but not the
  weekly digest.
- **Search engines.** `robots.txt` blocks indexing everywhere except production.
- **Redeploy without a code change.** Re-run the latest `CI` run on `revamp` from the Actions tab.
