/**
 * Dev: Vite on 127.0.0.1:5173 proxies /api (REST and the /api/ws WebSocket) to
 * the agent, so the page is same-origin with the API and no CORS is involved.
 * The agent still checks Origin: `pnpm dev` adds the Vite origins to
 * NEXUS_MOBILE_ALLOWED_ORIGINS. The token is read from the agent's token file on each
 * page load and placed in index.html, exactly as the agent does for the built UI.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { locateDataDir } from "@nexus-mobile/event-engine/data-dir";
import { envValue, legacyEnvNotice, legacyEnvUses } from "@nexus-mobile/event-engine/env";
import { injectTokenMeta } from "@nexus-mobile/event-engine/token-meta";

const agentPort = Number(envValue(process.env, "PORT") ?? 4173);
const notice = legacyEnvNotice(legacyEnvUses(process.env));
if (notice) console.warn(notice);

function agentToken(): Plugin {
  return {
    name: "nexus-mobile-agent-token",
    apply: "serve",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        let token = "";
        try {
          // Located on every page load: the agent may have just moved the Milestone 7 directory.
          token = readFileSync(join(locateDataDir(process.env).dir, "agent-token"), "utf8").trim();
        } catch {
          // Agent not started yet: the UI says so and a reload picks the token up.
        }
        return injectTokenMeta(html, token);
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), agentToken()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // No CORS headers at all: other local origins must not be able to read index.html (it carries the token).
    cors: false,
    proxy: {
      "/api": { target: `http://127.0.0.1:${agentPort}`, changeOrigin: true, ws: true },
    },
  },
  preview: { host: "127.0.0.1", cors: false },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    // React and zod in their own chunks (cached across UI changes); keeps every chunk under Vite's 500 kB warning.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: "zod", test: /node_modules[\\/]zod[\\/]/ },
          ],
        },
      },
    },
  },
});
