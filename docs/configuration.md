# apps/web configuration

Plain settings live in `apps/web/wrangler.jsonc` under `vars` (and `env.staging.vars`).
Secrets are set per environment with `wrangler secret put NAME` (add `--env staging`
for staging). Locally, copy `apps/web/.dev.vars.example` to `.dev.vars`; never commit it.

## Secrets

| Name | What it is |
| - | - |
| `RELAY_SECRET` | Shared HMAC secret with `apps/relay`. At least 32 characters. Must match the relay's `RELAY_SECRET`. |
| `SENDER_SECRET` | Optional. Shared HMAC secret of at least 32 characters with `apps/sender`. Production uses `SENDER_SECRET_PRODUCTION`. Keep it separate from `RELAY_SECRET`. |
| `SENDER_URL` | Optional. The production deploy puts the GitHub variable `SENDER_URL` (planned value `https://sender.democracy.io`) in the Worker secrets file. Leave it out of `wrangler.jsonc`. |
| `SMARTY_AUTH_ID`, `SMARTY_AUTH_TOKEN` | Smarty US Street API credentials, for address verification and the congressional district. |
| `HERE_API_KEY` | Optional. HERE API key for street address suggestions as people type (Geocoding and Search v7 Autocomplete, called from `/api/address-suggest` so the key stays server-side). Base plan: 30,000 lookups a month free, then $0.83 per 1,000; `ADDRESS_SUGGEST_MONTHLY_LIMIT` caps the bill. Without it the street field is a plain text box. Not Mapbox Geocoding: its terms only allow results shown on a Mapbox map. |
| `CONGRESS_API_KEY` | Optional. Free [Congress.gov API key](https://api.congress.gov/sign-up/) for "Recent bills" on the legislator pages. The hourly cron refreshes 60 members at a time into `member_bills`, each about once a day; pages only read that table. Without it no bills are shown. |
| `OPENROUTER_API_KEY` | OpenRouter key for topic suggestions, the "Find your words" editor, issue tagging and moderation. Without it these fall back (keywords) or switch off. |
| `SESSION_SECRET` | Signs address tokens, result tokens and sign-in sessions. Encrypts held letters and derives a separate HMAC key for duplicate checks. At least 32 random characters. Rotating it signs everyone out, voids in-flight tokens, makes existing holds unreadable and stops new sends from matching existing fingerprints. |
| `IP_SALT` | Salt for hashing IP addresses before they're used for rate limits. IPs are never stored raw. |
| `ADMIN_EMAIL` | Comma-separated emails that can open `/admin/sends`, `/admin/issues` and `/admin/feedback` and receive the weekly digest. Not secret, but kept out of the public repo. |
| `TRIAGE_GITHUB_TOKEN` | Optional. Fine-grained GitHub token with Issues read/write on the private triage repo only. Feedback, errors and failing forms are filed there. See docs/feedback-loop.md. |
| `TRIAGE_REPO` | Optional. `owner/name` of the private triage repo. |
| `SENTRY_AUTH_TOKEN` | Build time only, not a Worker secret. Sentry organization token (scope `org:ci`) that uploads source maps when `apps/web` is built. A GitHub Actions secret for CI, and in the gitignored `apps/web/.dev.vars` for builds on Sina's Mac (`vite.config.ts` reads it from there). Without it, builds skip the upload. See docs/feedback-loop.md, "Sentry". |

Staging gets neither sender setting and cannot send to Congress through this service.
If either setting is missing, offices on the [own sender list](own-sender.md) fail with
`Sender is not configured.` The Worker never falls back to Phantom for them.

## Variables (wrangler.jsonc)

| Name | Default | Notes |
| - | - | - |
| `SITE_URL` | `https://democracy.io` | Used in emails, canonical links and the MCP address shown on `/assistants`. |
| `GA_MEASUREMENT_ID` | `G-1MYD224GDE` in production only | Google Analytics for public pages on the exact origin of `SITE_URL`. Remove to turn it off. See [Visit counts](analytics.md). |
| `GA_DEV` | unset | Any origin other than `https://democracy.io` requires `1` to enable Google Analytics. The origin must still match `SITE_URL`. Stub the tag first as described in [Visit counts](analytics.md). |
| `RELAY_URL` | `https://relay.democracy.io` | The fixed-IP relay in front of Phantom. |
| `EMAIL_FROM` | `Democracy.io <hello@democracy.io>` | Must be a verified sender on the Cloudflare Email Sending domain. |
| `OPENROUTER_MODEL` | `openai/gpt-6-luna` | Everyday model: questions, editor, topics, issue tagging, first-pass moderation, and topic news research. Chosen 2026-12-08 after `scripts/compare-models.ts`: the only model that passed every task, at about the same cost as Gemma 4 31B. |
| `OPENROUTER_RESEARCH_MODEL` | (unset: uses `OPENROUTER_MODEL`) | Model for the background topic news briefs (web search). |
| `OPENROUTER_STRONG_MODEL` | `anthropic/claude-sonnet-5.5` | Moderation appeals. |
| `CAMPAIGN_TAG` | `democracy.io` | Tag sent to Phantom on non-campaign messages. |
| `ADDRESS_SUGGEST_MONTHLY_LIMIT` | `100000` | Address suggestion lookups per calendar month (UTC), site-wide. Once reached, the street field is plain text until the 1st. Bounds a traffic spike's HERE bill (about $58 at the default). |
| `TRANSCRIBE_MONTHLY_SECONDS` | `3600000` | Seconds of voice-note audio per calendar month (UTC), site-wide. Once reached, voice notes pause until the 1st. Whisper costs about $0.0005 a minute, so the default (1,000 hours) bounds the bill at about $31. |
| `TRANSCRIBE_DEV_URL` | unset | Local dev only: the transcription stand-in in `dev-fixtures/mock-services.mjs` (`http://localhost:8799/transcribe`). Used instead of the `AI` binding when set. |
| `SENTRY_DSN` | the democracy-io project's DSN | Where errors go in Sentry. Public by design (it's in every page). Remove it to turn Sentry off; errors still reach `error_groups`. |
| `SENTRY_ENVIRONMENT` | `production` / `staging` | Sentry's environment. PR previews run on the staging Worker, so they report as `staging`. |
| `SENTRY_DEV` | unset | `npm run dev` never reports to Sentry unless this is `1` (then as `development`). |
| `EMAIL_MODE` | unset | `log` prints emails to the console instead of sending (local dev). |
| `CENSUS_GEOCODER_URL` | `https://geocoding.geo.census.gov` | Where congressional districts come from (no key needed). Smarty's district follows the old maps, so it's used only when the geocoder fails (and in the first 90 days of a new Congress, not even then: the page lists just the senators and offers to check again). `off` skips the geocoder and keeps Smarty's. Each Congress's vintage and layer are in `app/lib/districts.server.ts`: add the next one before January 3 of each odd year, and check each redrawn state against the map its members were elected on (`STATE_LAYERS` has the exceptions, such as Missouri for the 120th). New maps take over together with the new members, once congress-legislators lists them (about a day after January 3); until then the site keeps the old Congress's members and maps. |
| `OPENROUTER_BASE_URL`, `SMARTY_BASE_URL`, `HERE_BASE_URL`, `LEGISLATOR_DATA_BASE`, `CENSUS_GEOCODER_URL`, `CONGRESS_API_BASE` | unset | Point at `dev-fixtures/mock-services.mjs` locally. |

## Bindings

- `DB`: D1. Apply migrations with `npx wrangler d1 migrations apply DB --remote` (add `--env staging`).
- `DELIVERY_QUEUE`: Cloudflare Queue `democracy-io-delivery` with a dead-letter queue. Holds deliveries while the relay or sender is down.
- `EMAIL`: Cloudflare Email Sending, for sign-in links, message copies, MCP confirmations and the digest.
- `AI`: Workers AI. Voice notes on the write page send each spoken phrase (a 16 kHz WAV, under 30 seconds) to `/api/transcribe`, which checks the write page's address token, rate-limits per IP (30 a minute, 300 an hour), accepts only that exact WAV format, and runs `@cf/openai/whisper-large-v3-turbo` with voice-activity filtering. Nothing is stored. The binding is remote-only, so local dev and tests leave remote bindings off (`REMOTE_BINDINGS=1 npm run dev` to try the real one after `wrangler login`).
- Crons: hourly (cleanup, recent bills for the legislator pages, moderating public letters, tagging messages with specific issues) and Mondays 14:00 UTC (weekly digest; production only).

## Public endpoints worth knowing

- `/mcp`: the remote MCP server (no auth). Rate limits: 300 requests per IP per hour; message preparation 20 per IP per hour, 3 per email per hour and 10 per email per day. Every prepared message needs the person's click on an emailed link.
- `/admin/issues`: review AI-suggested issues. Only `ADMIN_EMAIL` accounts; everyone else gets a 404.
- `/admin/sends`: whether messages reach Congress: delivered share against the period before, people/sends/office messages, a chart per hour, 4 hours, day or week (24 hours, 7, 30 or 90 days), failures grouped by reason and by office, where sends came from, and the latest 50 failed messages (no message text or sender details). Test sends (subject "TEST - please ignore…") are left out unless `?tests=1`. The hourly delivery alert links here. Phantom failures can show a recognized error code or exception alongside the HTTP status. See [production monitoring](production.md) for route alerts. Same access rule.
- `/admin/feedback`: feedback, grouped errors and offices with failing forms (same access rule). Its "Send a test error" button sends one error from the Worker and one from the browser straight to Sentry.
- `/api/diag`: the browser's Sentry reports, passed on to Sentry without the visitor's IP address. Only envelopes for our own DSN, at most 256 KB, 60 per IP per hour.
