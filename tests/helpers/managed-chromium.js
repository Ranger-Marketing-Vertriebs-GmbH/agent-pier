import fs from "node:fs";
import path from "node:path";
import { chromiumManifest } from "../../server/features/tools/chromium-manifest.js";

/**
 * Lays out a managed Chrome for Testing below `root` (<dataDir>/clis) the way
 * installChromium publishes it, at the pinned version (no update starts). Its
 * executable answers the Linux launch check's `--dump-dom` with a page and does
 * nothing else; returns its real path.
 */
export function fakeManagedChromium(root) {
  const name = "chromium-fixture";
  const directory = path.join(root, ".packages", name);
  fs.mkdirSync(path.join(directory, "chrome"), { recursive: true, mode: 0o700 });
  const executable = path.join(directory, "chrome", "chrome");
  fs.writeFileSync(executable, "#!/bin/sh\necho '<html><body></body></html>'\n", {
    mode: 0o755,
  });
  fs.writeFileSync(
    path.join(directory, "agentpier-chromium.json"),
    JSON.stringify({
      version: chromiumManifest.version,
      platform: "fixture",
      executable: "chrome/chrome",
    }),
  );
  fs.symlinkSync(path.join(".packages", name), path.join(root, "chromium"));
  return fs.realpathSync(executable);
}
