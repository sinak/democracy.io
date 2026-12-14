/**
 * The weekly digest's schedule, exactly as in wrangler.jsonc. Cloudflare counts weekdays from
 * 1 = Sunday (so "0 14 * * 1" ran on Sundays), while Sentry's cron monitors count 1 = Monday: the
 * day is named here, and workers/app.ts gives Sentry the same time in its own numbering.
 */
export const WEEKLY_DIGEST_CRON = "0 14 * * MON";
