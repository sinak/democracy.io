import { execSync } from "node:child_process";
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

export default defineConfig({
  plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      // Workers AI (voice notes) only runs on Cloudflare, so locally it would need a login.
      // Off by default: dev uses TRANSCRIBE_DEV_URL. Set REMOTE_BINDINGS=1 to try the real one.
      remoteBindings: process.env.REMOTE_BINDINGS === "1",
    }),
    tailwindcss(),
    reactRouter(),
  ],
  define: {
    __BUILD_COMMITS__: JSON.stringify(recentCommits().join(" ")),
  },
  resolve: {
    tsconfigPaths: true,
  },
});
