import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

/**
 * Full hashes of the commits in this build from the last 120 days, so the
 * hourly job can tell whether the fix for someone's report is live before
 * emailing them (emailFixedReports in app/lib/triage.server.ts). Empty when git
 * isn't available; a shallow checkout lists too few, so build from full history.
 */
function recentCommits(): string[] {
  try {
    const out = execSync("git log --since=120.days --format=%H HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 4_000_000 });
    return out.split("\n").filter((l) => /^[0-9a-f]{40}$/.test(l)).slice(0, 3000);
  } catch {
    return [];
  }
}

/** The commit being built, as the Sentry release; empty without git. */
function headSha(): string {
  try {
    return execSync("git rev-parse HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/**
 * The Sentry token for source map uploads: from the environment (CI), else from
 * the gitignored .dev.vars (Sina's Mac). Without one, nothing is uploaded and the
 * build has no browser source maps.
 */
function sentryAuthToken(): string | undefined {
  if (process.env.SENTRY_AUTH_TOKEN) return process.env.SENTRY_AUTH_TOKEN;
  try {
    return /^SENTRY_AUTH_TOKEN=(.+)$/m.exec(readFileSync(new URL("./.dev.vars", import.meta.url), "utf8"))?.[1].trim() || undefined;
  } catch {
    return undefined;
  }
}

const SHA = headSha();
const SENTRY_AUTH_TOKEN = sentryAuthToken();
// The upload tool otherwise reports its own usage to Sentry.
process.env.SENTRY_CLI_NO_TELEMETRY ??= "1";

export default defineConfig(({ command }) => ({
  plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      // Workers AI (voice notes) only runs on Cloudflare, so locally it would need a login.
      // Off by default: dev uses TRANSCRIBE_DEV_URL. Set REMOTE_BINDINGS=1 to try the real one.
      remoteBindings: process.env.REMOTE_BINDINGS === "1",
    }),
    tailwindcss(),
    reactRouter(),
    // Uploads the browser's and the Worker's source maps to Sentry (docs/feedback-loop.md, "Sentry"),
    // matched to the code by debug IDs. The browser's maps are deleted after the upload, so they're
    // never served; the Worker's stay for Cloudflare (upload_source_maps in wrangler.jsonc).
    command === "build" && SENTRY_AUTH_TOKEN
      ? sentryVitePlugin({
          org: "taskforceis",
          project: "democracy-io",
          authToken: SENTRY_AUTH_TOKEN,
          telemetry: false,
          release: { name: SHA || undefined, inject: false, setCommits: false, deploy: false },
        })
      : [],
  ],
  define: {
    __BUILD_COMMITS__: JSON.stringify(recentCommits().join(" ")),
    __BUILD_SHA__: JSON.stringify(SHA),
  },
  resolve: {
    tsconfigPaths: true,
  },
}));
