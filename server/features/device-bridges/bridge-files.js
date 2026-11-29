import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NODE_PLATFORMS, bridgeNodePin } from "./bridge-node.js";

/*
 * The files a device bridge computer downloads from AgentPier (vite.bridge.config.js
 * builds them into dist/bridge/):
 *
 * - the client bundle, with `__AGENTPIER_BRIDGE_URL__` replaced by the origin it was
 *   fetched from, so the client knows where to pair and connect;
 * - the launcher, as written (it never updates itself and names no URL);
 * - the install script, from install.sh.in with the same placeholder filled in, and
 *   the Node pin (bridge-node.js): `__AGENTPIER_BRIDGE_NODE_VERSION__`,
 *   `__AGENTPIER_BRIDGE_NODE_BASE__` and `__AGENTPIER_BRIDGE_NODE_SHA256_<PLATFORM>__`;
 * - the Node pin as JSON (`nodeManifest()`, `GET /bridge/node.json`), which the
 *   `update` command reads.
 *
 * `node` is the pin's options, or a function answering them (tests change the pin
 * while AgentPier runs); `node()` answers the checked pin.
 *
 * A client's version is the SHA-256 of the exact bundle text it was served, so each
 * origin (loopback, Tailscale Serve, a network host) has its own hash. Hashes are
 * cached per origin and recomputed whenever the bundle's mtime changes, so a rebuild
 * while AgentPier runs is noticed at once.
 */
export const BRIDGE_BUNDLE = "agentpier-device-bridge.mjs";
export const BRIDGE_PLACEHOLDER = "__AGENTPIER_BRIDGE_URL__";

// What bridgeOrigin (bridge-endpoint.js) produces: a scheme and a host with an
// optional port. Anything else (a quote, a space, a path) is never filled into a
// script, whatever a Host header said.
const ORIGIN =
  /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$|^https?:\/\/\[[0-9A-Fa-f:.]+\](?::\d{1,5})?$/;

function checked(origin) {
  if (typeof origin !== "string" || !ORIGIN.test(origin))
    throw Object.assign(
      new Error("A device bridge origin must be scheme://host[:port]"),
      {
        code: "DEVICE_BRIDGE_ORIGIN_INVALID",
      },
    );
  return origin;
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/**
 * `{ bundle(origin) -> { text, hash } | null, launcher() -> text | null,
 * installScript(origin) -> text | null }` over the build in `distDir`; null while it
 * is missing (no `npm run build` yet).
 */
export function bridgeFiles({ distDir, node: nodeOptions = {} }) {
  let pinned = null;
  const node = () => {
    const options = typeof nodeOptions === "function" ? nodeOptions() : nodeOptions;
    if (pinned?.options !== options) pinned = { options, pin: bridgeNodePin(options) };
    return pinned.pin;
  };
  const file = (name) => path.join(distDir, name);
  const read = (name) => {
    try {
      return fs.readFileSync(file(name), "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw error;
    }
  };
  const cache = new Map();
  return {
    bundle(origin) {
      checked(origin);
      let mtimeMs;
      try {
        mtimeMs = fs.statSync(file(BRIDGE_BUNDLE)).mtimeMs;
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
      const known = cache.get(origin);
      if (known?.mtimeMs === mtimeMs) return known.value;
      const source = read(BRIDGE_BUNDLE);
      if (source === null) return null;
      const text = source.replaceAll(BRIDGE_PLACEHOLDER, origin);
      const value = { text, hash: sha256(text) };
      cache.set(origin, { mtimeMs, value });
      return value;
    },
    launcher: () => read("launcher.mjs"),
    installScript(origin) {
      checked(origin);
      const template = read("install.sh.in");
      if (template === null) return null;
      const pin = node();
      let text = template
        .replaceAll(BRIDGE_PLACEHOLDER, origin)
        .replaceAll("__AGENTPIER_BRIDGE_NODE_VERSION__", pin.version)
        .replaceAll("__AGENTPIER_BRIDGE_NODE_BASE__", pin.baseUrl);
      for (const platform of NODE_PLATFORMS)
        text = text.replaceAll(
          `__AGENTPIER_BRIDGE_NODE_SHA256_${platform.toUpperCase().replace("-", "_")}__`,
          pin.checksums[platform],
        );
      return text;
    },
    node,
    nodeManifest: () => `${JSON.stringify(node().manifest())}\n`,
  };
}
