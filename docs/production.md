# Production

Production is the `democracy-io` Worker with D1 database `democracy-io` and queue
`democracy-io-delivery` (dead letters in `democracy-io-delivery-dlq`). It deploys only when
someone runs **Actions → Deploy production → Run workflow** (`.github/workflows/deploy-production.yml`,
default ref `revamp`). That job runs the typecheck and tests, creates the queues if they're
missing, applies D1 migrations, builds and deploys.

democracy.io and www.democracy.io are Custom Domains of the Worker, listed under `routes` in
`apps/web/wrangler.jsonc`, so every `wrangler deploy` keeps them attached. The Worker is also
still reachable at `https://democracy-io.<subdomain>.workers.dev`. The staging environment sets
`"routes": []` so it never inherits the production domains.

## Secrets

The workflow copies these from repository secrets and variables on every run (GitHub → Settings → Secrets
and variables → Actions). `SESSION_SECRET` and `IP_SALT` are generated on the first deploy and
then kept.

| Repo secret or variable | Worker secret | Notes |
|---|---|---|
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | (none) | Same token as staging. |
| `RELAY_SECRET_PRODUCTION` | `RELAY_SECRET` | Must equal `RELAY_SECRET` in the relay's `relay.env`. Without it, production can't deliver through Phantom. |
| `SENDER_SECRET_PRODUCTION` | `SENDER_SECRET` | Optional. Must match the sender's `sender.env`. |
| Variable `SENDER_URL` | `SENDER_URL` | Optional. Planned address is `https://sender.democracy.io`. |
| `OPENROUTER_API_KEY_PRODUCTION` | `OPENROUTER_API_KEY` | Optional own key and spending cap. Falls back to `OPENROUTER_API_KEY`. |
| `SMARTY_AUTH_ID`, `SMARTY_AUTH_TOKEN`, `HERE_API_KEY`, `ADMIN_EMAIL` | same | Shared with staging. |
| `TRIAGE_GITHUB_TOKEN` (+ variable `TRIAGE_REPO`) | same | See docs/feedback-loop.md. |

Make the relay secret once, on a machine with `gh` signed in:

```sh
openssl rand -hex 32 > /tmp/relay-secret
gh secret set RELAY_SECRET_PRODUCTION --repo sinak/democracy.io < /tmp/relay-secret
# then put the same value in /opt/dio-relay/relay.env on the droplet, and delete /tmp/relay-secret
```

## Delivery relay

Action Network's Phantom only accepts allowlisted IPs, and Workers have none, so production
sends through Phantom go Worker → `https://relay.democracy.io` → Phantom. The relay (`apps/relay`) runs on the
droplet whose IP Action Network allowlists (`democracy-new`, 209.38.77.171), in Docker, next to
the legacy site without touching it. Cloudflare Tunnel publishes it, so no port is opened on the
droplet and nothing about the legacy site's web server changes.

1. On a Mac with `cloudflared` (`brew install cloudflared`): run `cloudflared tunnel login` once (a
   browser opens: pick democracy.io, Authorize), then `apps/relay/deploy/make-tunnel.sh` from the repo
   root. It creates the tunnel `dio-relay`, writes `apps/relay/deploy/cloudflared/` (gitignored)
   and prints the DNS record to add in the democracy.io zone: CNAME `relay` to
   `<tunnel id>.cfargotunnel.com`, proxied. (`ROUTE_DNS=1` makes it add the record itself, but only
   if the login picked democracy.io; otherwise it lands in the other domain's zone.) In production
   the tunnel id is `a5fc310a-f580-4118-b21f-bbfb1728df1e`.
2. Create `apps/relay/deploy/relay.env` from `relay.env.example` (relay secret, Phantom URL and debug
   key from the legacy config). It's gitignored.
3. From the repo root: `apps/relay/deploy/push.sh root@209.38.77.171`. It builds the relay, copies
   it and the tunnel files over, starts both with `docker compose`, and checks `/health`.
4. Check: `curl https://relay.democracy.io/health` → `{"status":"ok"}`. Ask Action Network to confirm
   the droplet's IP is still allowlisted.

Update the relay later by running step 3 again. Logs: `docker compose -f /opt/dio-relay/compose.yml logs -f relay`.

## Own sender

`apps/sender` runs on its own droplet, `democracy-io-sender` ($24 a month), at
`https://sender.democracy.io`. Deploy the sender before adding offices to the list.
Staging gets neither sender setting. A listed office never falls back to Phantom.
See [Own sender](own-sender.md) for testing, deployment, journal storage and rollback.

## Email

Sign-in links, message copies and MCP confirmations go through Cloudflare Email Sending as
`hello@democracy.io`. One-time setup: Cloudflare dashboard → Compute → Email Service → Email
Sending → **Onboard Domain** → democracy.io. Cloudflare adds its records on the `cf-bounce`
subdomain only (MX and SPF on `cf-bounce.democracy.io`, DKIM at `cf-bounce._domainkey`). The
root MX (forwardemail.net), root SPF and the existing DMARC record are left as they are, so
existing mail keeps working.

## Before switching the domain

1. Relay up and `RELAY_SECRET_PRODUCTION` set, then run **Deploy production** again.
2. Old data imported (optional; see `apps/web/scripts/import-legacy.ts`).
3. Send one real message to your own legislators through the workers.dev address and confirm
   it arrives (the result page shows each office's status; `/admin/feedback` shows failures).
4. Sign in once to check email arrives.

## Switching the domain

Done on 2026-12-11. For the record, and in case it ever has to be redone:

1. Note the current records for `democracy.io` and `www` (they were proxied A records to the
   droplet, 209.38.77.171).
2. Deploy with the two Custom Domains in `wrangler.jsonc`. When wrangler isn't run from a
   terminal (CI, or a script), it tells Cloudflare to replace any A/AAAA/CNAME record that
   holds the name; from a terminal it asks first. Other records on the names (MX, TXT) stay.
3. Re-run the legacy import (`apps/web/scripts/import-legacy.ts`) to pick up the last sends made
   on the old site. It skips rows it already has.

Leave the droplet running: the relay lives there, and it's the rollback.

The deploy token (`CLOUDFLARE_API_TOKEN`) needs **Workers Routes: Edit** and **DNS: Edit** on the
democracy.io zone, or the Custom Domain step of **Deploy production** fails.

## Rollback

- **Bad release:** `npx wrangler rollback` in `apps/web` (with `CLOUDFLARE_ENV` unset), or run
  **Deploy production** with an older commit as `ref`.
- **Back to the legacy site:** the legacy app has been off since 2026-12-28, so turn it back on
  first: `ssh democracy-new 'bash /root/dio-legacy-restore.sh'` (backup of its config in
  `/root/dio-legacy-off-20261228`). Its origin certificate expires on 2027-02-15 and may not have
  renewed, so check it before switching. Then Workers → `democracy-io` → Settings → Domains &
  Routes → remove both Custom Domains, then add proxied A records for `democracy.io` and `www`
  pointing to 209.38.77.171. Takes effect within a minute or two. Also take the two entries out of `routes`
  in `wrangler.jsonc`, or the next deploy attaches them again.
- **Database:** D1 Time Travel restores to any minute in the last 30 days:
  `npx wrangler d1 time-travel restore democracy-io --timestamp <ISO time>`.

## Monitoring

- **Uptime:** Sentry uptime monitors (org taskforceis, project democracy-io) check `https://democracy.io/health` and
  `https://relay.democracy.io/health`. The site's `/health` answers 200 only when D1 answers and the relay's own
  `/health` does. Otherwise it answers 503. The separate `sender` field reports `ok`, `down`
  or `not configured` without changing the site's status or HTTP code. Once deployed, monitor
  `https://sender.democracy.io/health` separately and check `/admin/sends` for delivery errors.
- **Scheduled jobs:** in production, each cron run checks in with a Sentry cron monitor (`hourly-jobs`, `weekly-digest`,
  workers/app.ts), so a run that never happens or hangs raises an alert. Staging doesn't check in.
- **Deliveries and AI spend:** the hourly job emails ADMIN_EMAIL when OpenRouter spending passes 80%.
  In production it also checks for widespread failures, a stuck queue and outages on each route
  (House via Phantom, Senate via Phantom and our own sender).
  It checks the last hour, adding an hour at a time up to four hours to find three letters
  (and, for the House and Senate, two offices).
  Three catches a slow night at one letter an hour while ignoring one or two isolated failures.
  The route check skips test letters, cancellations, offices without forms, CAPTCHAs and missing fields.
  It counts a queued letter only when the first send failed. A route alert requires every attempt
  in the window to fail. For the House and Senate, the failures must affect at least two offices.
  One office is enough for our sender. The job sends at most one outage email per route every six hours, unless it recovered in between.
  A handoff to Action Network prevents an outage alert.
  Only a confirmed success triggers the one-time recovery email.

## Security headers

workers/app.ts adds HSTS (6 months, no subdomains or preload yet), COOP, and `Cache-Control: private, no-store` on
pages whose URLs carry signed tokens. HTML pages get a nonce-based Content-Security-Policy from entry.server.tsx
(app/lib/csp.ts); violations land in /admin/feedback as "CSP blocked …" errors via /api/csp-report. A new outside
script, font, frame or fetch target on those pages needs an entry in app/lib/csp.ts, or browsers will block it.
The [visit counter](analytics.md) has its own policy on `/visits-frame` only.
