import { defineConfig } from "vitest/config";

// Kept separate from vite.config.ts: the Cloudflare and React Router Vite plugins
// start a Worker runtime that unit tests don't need. Worker-level tests will use
// @cloudflare/vitest-pool-workers once there is Worker logic to test (M1).
export default defineConfig({
  resolve: { tsconfigPaths: true, alias: { "~": new URL("./app", import.meta.url).pathname } },
  test: { include: ["app/**/*.test.{ts,tsx}", "test/**/*.test.{ts,tsx}"] },
});
