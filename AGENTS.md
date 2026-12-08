# AGENTS.md

## Current Status

The `revamp` branch is moving democracy.io to Cloudflare Workers (see `docs/revamp-scope.md`).
Production still runs the legacy stack from `master` (`frontend/` + `backend/`) until cutover.

## Repo Layout

- `apps/web/`: React Router app on Cloudflare Workers. Pages, `/api/*` JSON routes, `/mcp`, queue consumer.
  - `app/routes/`: route modules; register each in `app/routes.ts`
  - `workers/app.ts`: Worker entry
  - `wrangler.jsonc`: Worker config (`--env staging` for staging)
- `apps/relay/`: Node service on the fixed-IP droplet. Forwards HMAC-signed requests to Action Network's Phantom (POTC). Only `/retrieve-form-elements`, `/fill-out-form` and `/fill-out-captcha` are allowed.
- `packages/core/`: shared, Workers-safe domain logic (no Node-only APIs). Imported as `@dio/core`.
- `apps/web/migrations/`: Cloudflare D1 (SQLite) migrations, applied with `wrangler d1 migrations apply DB`. `0001_baseline.sql` matches the old Supabase tables so existing data can be imported at cutover.
- `frontend/`, `backend/`: legacy stack, kept for reference while porting. Do not add features there.

## Working Rules

- New code goes in `apps/` or `packages/`, not the legacy folders.
- Keep `packages/core` runtime-neutral: Web Crypto and `fetch`, no `node:` imports.
- Never log message bodies, names, emails, phone numbers or street addresses.
- Tests must be able to fail for real bugs. Use the real local D1 (`getPlatformProxy` from `wrangler`) rather than mocking the database. Mock only external services (POTC, OpenRouter).
- Generated output: `apps/*/build/`, `apps/*/dist/`, `.react-router/`, `.wrangler/`, `node_modules/`.
- Commands: `npm test`, `npm run typecheck`, `npm run build`, `npm run dev` (web app).
