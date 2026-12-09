import { execSync } from "node:child_process";
import { reactRouter } from "@react-router/dev/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

/**
 * Short hashes of the commits in this build from the last 120 days, so the
 * hourly job can tell whether the fix for someone's report is live before
 * emailing them (emailFixedReports in app/lib/triage.server.ts). Empty when git
 * isn't available or the checkout is shallow: then nobody is emailed yet.
 */
function recentCommits(): string[] {
  try {
    const out = execSync("git log --since=120.days --format=%h --abbrev=12 HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 4_000_000 });
    return out.split("\n").filter((l) => /^[0-9a-f]{12}$/.test(l)).slice(0, 5000);
  } catch {
    return [];
  }
}

export default defineConfig({
  plugins: [
    cloudflare({ viteEnvironment: { name: "ssr" } }),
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
