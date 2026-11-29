import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { NODE_PLATFORMS } from "../../server/features/device-bridges/bridge-node.js";

// Stand-ins for nodejs.org's Node archives (bridge-node.js), so no test downloads
// Node. Each archive holds `node-v<version>-<platform>/bin/node`, a shell script that
// runs the test's own Node with `process.versions.node` set to `<version>`, so a
// bridge on it reports that version. `crash: true` makes a Node that still answers
// `-p` and `--check` but exits 3 when it runs the bridge bundle: one that passes the
// install's checks and fails in probation; `reports` another version than the
// archive's names a build that is not what it says.
const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** Writes the four archives of `version` below `dir/v<version>/`; answers their sums. */
export function fakeNodeArchives(
  dir,
  version,
  { crash = false, reports = version } = {},
) {
  const checksums = {};
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "fake-node-stage-"));
  try {
    fs.mkdirSync(path.join(dir, `v${version}`), { recursive: true });
    for (const platform of NODE_PLATFORMS) {
      const name = `node-v${version}-${platform}`;
      fs.mkdirSync(path.join(stage, name, "bin"), { recursive: true });
      const preload = `data:text/javascript,Object.defineProperty(process.versions,"node",{value:"${reports}"})`;
      fs.writeFileSync(
        path.join(stage, name, "bin", "node"),
        [
          "#!/bin/sh",
          ...(crash
            ? [
                'for arg in "$@"; do',
                '  case "$arg" in *agentpier-device-bridge.mjs) echo "fake Node crashes" >&2; exit 3 ;; esac',
                "done",
              ]
            : []),
          `exec '${process.execPath}' --import '${preload}' "$@"`,
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      const archive = path.join(dir, `v${version}`, `${name}.tar.gz`);
      execFileSync("tar", ["-czf", archive, "-C", stage, name]);
      checksums[platform] = sha(archive);
    }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  return checksums;
}

/**
 * A local nodejs.org: `add(version, options)` makes that version's archives and
 * answers its pin (`{ version, baseUrl, checksums }`, the `deviceBridges.node` option
 * of the application); `requests` lists the paths fetched.
 */
export async function fakeNodeDist(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-node-dist-"));
  const requests = [];
  const server = http.createServer((req, res) => {
    const route = decodeURIComponent(new URL(req.url, "http://x").pathname);
    requests.push(route);
    const file = path.join(dir, path.normalize(route));
    if (!file.startsWith(dir + path.sep) || !fs.existsSync(file))
      return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/gzip" });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/dist`;
  return {
    baseUrl,
    requests,
    add(version, options) {
      const checksums = fakeNodeArchives(path.join(dir, "dist"), version, options);
      return { version, baseUrl, checksums };
    },
  };
}
