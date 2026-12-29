# AGENTS.md

## Current Status

The `revamp` branch is moving democracy.io to Cloudflare Workers (see `docs/revamp-scope.md`).
Production still runs the legacy stack from `master` (`frontend/` + `backend/`) until cutover.

## Repo Layout

- `apps/web/`: React Router app on Cloudflare Workers. Pages, `/api/*` JSON routes, `/mcp`, queue consumer.
  - `app/routes/`: route modules; register each in `app/routes.ts`
  - `workers/app.ts`: Worker entry
  - `wrangler.jsonc`: Worker config (`--env staging` for staging)
- `apps/relay/`: Node service on the fixed-IP droplet. Forwards HMAC-signed requests to Action Network's Phantom (POTC). Only `/retrieve-form-elements`, `/fill-out-form`, `/fill-out-captcha` and `/letter-status` are allowed.
- `apps/sender/` is the Playwright service for Senate forms Phantom can't fill. Its YAMLs live in `members/`. Route only offices listed in `packages/core/src/own-sender-offices.json` to it. See `docs/own-sender.md`.
- `packages/form-filler/` runs the contact-congress form steps shared by the sender and `apps/form-check/`, the local form checker.
- `packages/core/`: shared, Workers-safe domain logic (no Node-only APIs). Imported as `@dio/core`.
- `apps/web/migrations/`: Cloudflare D1 (SQLite) migrations, applied with `wrangler d1 migrations apply DB`. `0001_baseline.sql` matches the old Supabase tables so existing data can be imported at cutover.
- `frontend/`, `backend/`: legacy stack, kept for reference while porting. Do not add features there.

## Working Rules

- New code goes in `apps/` or `packages/`, not the legacy folders.
- Keep `packages/core` runtime-neutral: Web Crypto and `fetch`, no `node:` imports.
- Never log message bodies, names, emails, phone numbers or street addresses.
- Tests must be able to fail for real bugs. Use the real local D1 (`getPlatformProxy` from `wrangler`) rather than mocking the database. Mock only external services (POTC, our sender, OpenRouter).
- Generated output: `apps/*/build/`, `apps/*/dist/`, `packages/*/dist/`, `.react-router/`, `.wrangler/`, `node_modules/`.
- Commands: `npm test`, `npm run typecheck`, `npm run build`, `npm run dev` (web app).

## Cloudflare CLIs

- Wrangler owns this project: `npm run dev` and `npm run build` go through React Router's Cloudflare Vite plugin, and Wrangler does `deploy`, `versions upload`, D1 migrations, queues and secrets, locally and in CI. Keep it that way while `apps/web/wrangler.jsonc` is the config.
- Use Cloudflare's `cf` CLI (`npm i -g cf`, beta) for account work Wrangler cannot do, such as DNS records and zone settings (`cf dns records list --zone democracy.io`). It also does read-only checks well (`cf workers list`, `cf d1 list`). Find commands with `cf cli search "<task>"` and preview writes with `--dry-run`.
- Do not run `cf dev`, `cf build` or `cf deploy` here: they read only `cloudflare.config.ts`, which this project does not have. Do not run `cf migrate` either; it would generate that file and add `cf` as a dependency, and moving off Wrangler is a separate decision.
- `cf` has its own login (`cf auth login`), separate from `wrangler login`. Most resource commands take IDs, not names (D1 database IDs are in `wrangler.jsonc`); `--zone` accepts a domain.
