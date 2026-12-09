import { reactRouter } from "@react-router/dev/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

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
  resolve: {
    tsconfigPaths: true,
  },
});
