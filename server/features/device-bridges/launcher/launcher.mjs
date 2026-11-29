import { spawnSync } from "node:child_process";
import path from "node:path";

const bundle = path.join(import.meta.dirname, "agentpier-device-bridge.mjs");
const result = spawnSync(process.execPath, [bundle, ...process.argv.slice(2)], {
  stdio: "inherit",
});
process.exitCode = result.status ?? 1;
