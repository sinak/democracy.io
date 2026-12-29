// Typed access to the Worker's bindings, variables and secrets.
// Secrets are set with `wrangler secret put` (or .dev.vars locally).
import { env as rawEnv } from "cloudflare:workers";

export interface AppEnv {
  DB: D1Database;
  DELIVERY_QUEUE?: Queue<unknown>;
  EMAIL?: { send(msg: { to: string; from: string | { name: string; email: string }; subject: string; html?: string; text?: string }): Promise<{ messageId: string }> };
  SITE_URL?: string;
  /** Google Analytics ID, production only (docs/analytics.md). Unset: no visits are sent. */
  GA_MEASUREMENT_ID?: string;
  /** "1" to allow a matching SITE_URL origin outside https://democracy.io. */
  GA_DEV?: string;
  RELAY_URL?: string;
  RELAY_SECRET?: string;
  SENDER_URL?: string;
  SENDER_SECRET?: string;
  SMARTY_BASE_URL?: string;
  SMARTY_AUTH_ID?: string;
  SMARTY_AUTH_TOKEN?: string;
  /** Census geocoder for congressional districts (default https://geocoding.geo.census.gov); "off" keeps Smarty's. */
  CENSUS_GEOCODER_URL?: string;
  /** Congress.gov API key, for recent bills on the legislator pages. Unset: no bills shown. */
  CONGRESS_API_KEY?: string;
  CONGRESS_API_BASE?: string;
  /** HERE API key for street address suggestions as people type. Unset: no suggestions. */
  HERE_API_KEY?: string;
  HERE_BASE_URL?: string;
  /** Site-wide address suggestion lookups per calendar month before they switch off (default 100,000). */
  ADDRESS_SUGGEST_MONTHLY_LIMIT?: string;
  /** Workers AI, for voice notes (Whisper). Unset locally unless TRANSCRIBE_DEV_URL points at the stand-in. */
  AI?: { run(model: string, input: Record<string, unknown>): Promise<unknown> } | null;
  /** Local development only: a stand-in transcription service. */
  TRANSCRIBE_DEV_URL?: string;
  /** Site-wide seconds of voice-note audio per calendar month before voice notes pause (default 3,600,000). */
  TRANSCRIBE_MONTHLY_SECONDS?: string;
  OPENROUTER_BASE_URL?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL?: string;
  OPENROUTER_STRONG_MODEL?: string;
  OPENROUTER_RESEARCH_MODEL?: string;
  SESSION_SECRET?: string;
  IP_SALT?: string;
  EMAIL_FROM?: string;
  CAMPAIGN_TAG?: string;
  /** Set to "log" locally to print emails to the console instead of sending them. */
  EMAIL_MODE?: string;
  LEGISLATOR_DATA_BASE?: string;
  /** Comma-separated emails that can use /admin pages and get the weekly digest. */
  ADMIN_EMAIL?: string;
  /** Fine-grained token with Issues read/write on TRIAGE_REPO only. */
  TRIAGE_GITHUB_TOKEN?: string;
  /** "owner/name" of the private repo that feedback, errors and broken forms are filed in. */
  TRIAGE_REPO?: string;
  /** Sentry project DSN (public, wrangler.jsonc vars). Unset: errors go only to our own error_groups. */
  SENTRY_DSN?: string;
  /** "production" or "staging", for Sentry. */
  SENTRY_ENVIRONMENT?: string;
  /** "1" to report to Sentry from `npm run dev` too. */
  SENTRY_DEV?: string;
}

export const env = rawEnv as unknown as AppEnv;

export function siteUrl(): string {
  return (env.SITE_URL ?? "https://democracy.io").replace(/\/$/, "");
}

export function required(name: keyof AppEnv): string {
  const v = env[name];
  if (typeof v !== "string" || !v) throw new Error(`Missing configuration: ${name}`);
  return v;
}
