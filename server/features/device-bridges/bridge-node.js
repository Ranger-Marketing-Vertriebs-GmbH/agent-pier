import { toolchainManifest } from "../mcp-packages/toolchain-manifest.js";

/*
 * The Node.js a device bridge runs on. A bridge computer needs no Node of its own:
 * install.sh downloads the official build for its system from nodejs.org into the
 * bridge's install folder, and the bridge updates it when AgentPier pins another one
 * (client/bridge-node.js). The pin is AgentPier's existing one for private Node
 * runtimes (toolchain-manifest.js, from the OpenClaw runtime manifest): one version
 * and the SHA-256 of each of the four `.tar.gz` archives, so a new Node for AgentPier's
 * own runtimes is a new Node for its bridges too.
 *
 * `bridgeNodePin(options)` checks a pin: `{ version, baseUrl, checksums }`. `baseUrl`
 * is https, or http on loopback (tests serve fake archives there). It answers
 * `{ version, baseUrl, checksums, archive(platform) -> { url, sha256, name } | null,
 * manifest() }`, `manifest()` being what `GET /bridge/node.json` serves.
 */
export const NODE_PLATFORMS = Object.freeze([
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
]);
export const NODE_DIST = "https://nodejs.org/dist";

const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const SHA = /^[0-9a-f]{64}$/;
// Nothing a shell or a URL would read differently: install.sh quotes it in '…'.
const BASE =
  /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$|^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/;

const invalid = (what) =>
  Object.assign(new Error(`The device bridge Node pin has an invalid ${what}`), {
    code: "DEVICE_BRIDGE_NODE_PIN_INVALID",
  });

/** The archive name of Node `version` for `platform` (`darwin-arm64`, ...). */
export const nodeArchiveName = (version, platform) =>
  `node-v${version}-${platform}.tar.gz`;

export function bridgeNodePin({
  version = toolchainManifest.node.version,
  baseUrl = NODE_DIST,
  checksums = toolchainManifest.node.checksums,
} = {}) {
  if (typeof version !== "string" || !VERSION.test(version)) throw invalid("version");
  if (typeof baseUrl !== "string" || !BASE.test(baseUrl)) throw invalid("base URL");
  const base = baseUrl.replace(/\/+$/, "");
  const sums = {};
  for (const platform of NODE_PLATFORMS) {
    const sum = checksums?.[platform];
    if (typeof sum !== "string" || !SHA.test(sum)) throw invalid(`${platform} checksum`);
    sums[platform] = sum;
  }
  const archive = (platform) => {
    if (!Object.hasOwn(sums, platform)) return null;
    const name = nodeArchiveName(version, platform);
    return { url: `${base}/v${version}/${name}`, sha256: sums[platform], name };
  };
  return Object.freeze({
    version,
    baseUrl: base,
    checksums: Object.freeze(sums),
    archive,
    manifest: () => ({
      version,
      archives: Object.fromEntries(
        NODE_PLATFORMS.map((platform) => {
          const { url, sha256 } = archive(platform);
          return [platform, { url, sha256 }];
        }),
      ),
    }),
  });
}
