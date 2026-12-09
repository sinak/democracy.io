# Production

Production is the `democracy-io` Worker with D1 database `democracy-io` and queue
`democracy-io-delivery` (dead letters in `democracy-io-delivery-dlq`). It deploys only when
someone runs **Actions → Deploy production → Run workflow** (`.github/workflows/deploy-production.yml`,
default ref `revamp`). That job runs the typecheck and tests, creates the queues if they're
missing, applies D1 migrations, builds and deploys.

Deploying doesn't move democracy.io. Until the custom domain is attached, the Worker is only
reachable at `https://democracy-io.<subdomain>.workers.dev`, and the legacy site keeps serving
democracy.io from the droplet.

## Secrets

The workflow copies these from repository secrets on every run (GitHub → Settings → Secrets
and variables → Actions). `SESSION_SECRET` and `IP_SALT` are generated on the first deploy and
then kept.

| Repo secret | Worker secret | Notes |
|---|---|---|
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | (none) | Same token as staging. |
| `RELAY_SECRET_PRODUCTION` | `RELAY_SECRET` | Must equal `RELAY_SECRET` in the relay's `relay.env`. Without it, production can't deliver. |
| `OPENROUTER_API_KEY_PRODUCTION` | `OPENROUTER_API_KEY` | Optional own key and spending cap. Falls back to `OPENROUTER_API_KEY`. |
| `SMARTY_AUTH_ID`, `SMARTY_AUTH_TOKEN`, `MAPBOX_ACCESS_TOKEN`, `ADMIN_EMAIL` | same | Shared with staging. |
| `TRIAGE_GITHUB_TOKEN` (+ variable `TRIAGE_REPO`) | same | See docs/feedback-loop.md. |

Make the relay secret once, on a machine with `gh` signed in:

```sh
openssl rand -hex 32 > /tmp/relay-secret
gh secret set RELAY_SECRET_PRODUCTION --repo sinak/democracy.io < /tmp/relay-secret
# then put the same value in /opt/dio-relay/relay.env on the droplet, and delete /tmp/relay-secret
```

## Delivery relay

Action Network's Phantom only accepts allowlisted IPs, and Workers have none, so production
sends go Worker → `https://relay.democracy.io` → Phantom. The relay (`apps/relay`) runs on the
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

1. DNS → note the current records for `democracy.io` and `www` (proxied A records to the droplet,
   209.38.77.171), then delete them. A custom domain can't be added while another record holds the name.
2. Workers → `democracy-io` → Settings → Domains & Routes → Add → Custom domain → `democracy.io`,
   then the same for `www.democracy.io`.
Leave the droplet running: the relay lives there, and it's the rollback.

## Rollback

- **Bad release:** `npx wrangler rollback` in `apps/web` (with `CLOUDFLARE_ENV` unset), or run
  **Deploy production** with an older commit as `ref`.
- **Back to the legacy site:** remove the custom domain from the Worker and restore the proxied
  A records for `democracy.io` and `www` to 209.38.77.171. Takes effect within minutes.
- **Database:** D1 Time Travel restores to any minute in the last 30 days:
  `npx wrangler d1 time-travel restore democracy-io --timestamp <ISO time>`.
