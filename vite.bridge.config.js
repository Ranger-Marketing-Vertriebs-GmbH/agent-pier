import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import { BRIDGE_BUNDLE } from "./server/features/device-bridges/bridge-files.js";

// The device bridge client (server/features/device-bridges/client/) as one file
// for Node: an SSR build that bundles every import, so a bridge computer needs Node
// and nothing else. It is not minified, so the owner can read what runs on their
// computer. The launcher and the install script are copied as written; AgentPier
// fills in its URL when it serves them (bridge-files.js). `npm run build` runs this
// after the web build, which empties dist/ first.
const launcherDir = "server/features/device-bridges/launcher";
const copied = { "launcher.mjs": "launcher.mjs", "install.sh.in": "install.sh.in" };

function copyLauncher() {
  return {
    name: "agentpier-device-bridge-launcher",
    generateBundle() {
      for (const [source, fileName] of Object.entries(copied))
        this.emitFile({
          type: "asset",
          fileName,
          source: readFileSync(`${launcherDir}/${source}`, "utf8"),
        });
    },
  };
}

export default defineConfig({
  plugins: [copyLauncher()],
  publicDir: false,
  logLevel: "warn",
  ssr: { noExternal: true, target: "node" },
  build: {
    ssr: "server/features/device-bridges/client/cli.js",
    outDir: "dist/bridge",
    emptyOutDir: false,
    copyPublicDir: false,
    minify: false,
    sourcemap: false,
    target: "node24",
    rolldownOptions: {
      output: { entryFileNames: BRIDGE_BUNDLE, format: "es" },
    },
  },
});
