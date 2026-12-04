import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const root = path.resolve(import.meta.dirname, "../..");
let built = null;

/**
 * Builds the device bridge client once per test process into a temp folder
 * (`vite build -c vite.bridge.config.js --outDir <dir>`) and resolves that folder,
 * which holds the bundle, the launcher and the install script template.
 *
 * Test files build in parallel, each into its own folder. Since Vite 8.4 a build
 * refuses to start while another one of the same config runs ("Found another Vite
 * build process for this project"); `--bypass-lock` turns that check off, as
 * the builds share no output.
 */
export function buildDeviceBridge() {
  built ??= (async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "device-bridge-dist-"));
    process.once("exit", () => fs.rmSync(outDir, { recursive: true, force: true }));
    await promisify(execFile)(
      process.execPath,
      [
        path.join(root, "node_modules/vite/bin/vite.js"),
        "build",
        "-c",
        "vite.bridge.config.js",
        "--outDir",
        outDir,
        "--bypass-lock",
      ],
      { cwd: root, timeout: 120_000 },
    );
    return outDir;
  })();
  return built;
}
