/*
 * What a device bridge updates to, and the update state the owner sees
 * (bridge-hub.js asks; client/bridge-updater.js applies).
 *
 * A bridge runs the version whose hash its hello names; AgentPier's is the
 * `target`, the hash of the bundle it serves at the origin the link came in on
 * (bridge-files.js), which is what the bridge downloads from its paired URL. A
 * bridge that runs its own Node (`privateNode` in its hello; client/bridge-node.js)
 * also runs the Node version AgentPier pins (`pinned`, bridge-node.js), whose
 * archive for its system the request names.
 *
 * The hub asks with `{ t: "update", hash, url, node? }` (`url` is the bundle's
 * path, `node` `{ version, url, sha256 }`) when
 * - its hash differs from the target, and it has one (a development build has none),
 *   or it has its own Node and that is not the pinned version,
 * - its hello says `autoUpdate`,
 * - what differs did not fail on it (`update.failedHash`, `update.failedNode`): a
 *   hash or Node version that was rolled back is not offered again, nor a Node the
 *   bridge could not prepare (`update.nodeRefused: { version, code }`, say a build
 *   too new for its system or nodejs.org blocked), until the pin changes, and
 * - that `key` (the target, plus the Node version when it differs) was not asked of
 *   this link before, and the bridge is idle (bridge-hub.js).
 * `hash` is always the target and `node` is sent only when the Node is due (or
 * differs, when the owner forces the update); the bridge swaps only what differs. The request goes to a bridge of any protocol
 * major, so an outdated one can catch up. The bridge answers `{}` once the new
 * version is in place and exits to be restarted on it, or refuses with a code
 * (DEVICE_BRIDGE_UPDATE_*).
 *
 * The view's `update` is `{ state, hash, target, failedHash, problem, probation,
 * node, nodeTarget, failedNode, nodeRefused }` (`nodeTarget` is null for a bridge without its own
 * Node), `state` one of
 * - `current`: the bridge runs the target, and the pinned Node if it has its own
 *   (`probation`: its first minute);
 * - `updating`: asked to update, until its next hello (or until the link ends
 *   before the bridge confirmed the new version is in place);
 * - `outdated`: something differs, and it waits to be idle, or refused the update
 *   for a reason that may pass (`problem`, say a failed download; a phone in use or
 *   a version still on probation is offered again after `recheckMs`);
 * - `failed`: what differs (the target, the pinned Node, or both) failed on it and
 *   was rolled back, or the pinned Node could not be prepared there;
 * - `manual`: auto-update is off on that computer;
 * or null when nothing can be compared (no build, or a development build).
 */

// Refusals that pass by themselves: the offer is made again after `recheckMs`.
export const PASSING = new Set([
  "DEVICE_BRIDGE_UPDATE_IN_USE",
  "DEVICE_BRIDGE_UPDATE_PROBATION",
]);
const REFUSED_STATES = {
  DEVICE_BRIDGE_UPDATE_OFF: "manual",
  DEVICE_BRIDGE_UPDATE_FAILED_BEFORE: "failed",
};

/**
 * The pinned Node archive (`pin`, bridge-node.js) for the bridge of `hello`, as
 * `{ version, url, sha256 }`, or null when it has no Node of its own or AgentPier
 * pins none for its system.
 */
export function pinnedNode(pin, hello) {
  if (!hello.privateNode || !pin) return null;
  const archive = pin.archive(`${hello.os}-${hello.arch}`);
  return archive
    ? { version: pin.version, url: archive.url, sha256: archive.sha256 }
    : null;
}

/**
 * The update of the bridge whose last hello is `hello`: `{ view, key, node,
 * forcedNode }`, `view` being the view's `update`, `node` the archive to send when
 * its Node is due, `forcedNode` the one a forced request sends. `offer` is what it was
 * asked since that hello (`{ key, problem }`), if anything.
 */
export function updateState({ hello, target, pinned, offer }) {
  const nodeDiffers = !!pinned && hello.node !== pinned.version;
  const bundleDue = hello.hash !== target && hello.update.failedHash !== target;
  const nodeDue =
    nodeDiffers &&
    hello.update.failedNode !== pinned.version &&
    hello.update.nodeRefused?.version !== pinned.version;
  const key = nodeDiffers ? `${target}+node-${pinned.version}` : target;
  let state;
  if (!hello.hash || !target) state = null;
  else if (hello.hash === target && !nodeDiffers) state = "current";
  else if (offer?.key === key && !offer.problem) state = "updating";
  else if (!bundleDue && !nodeDue) state = "failed";
  else if (hello.autoUpdate === false) state = "manual";
  else if (offer?.key === key) state = REFUSED_STATES[offer.problem] ?? "outdated";
  else state = "outdated";
  return {
    key,
    // Sent only when due; the owner's forced request sends it whenever it differs.
    node: nodeDue ? pinned : null,
    forcedNode: nodeDiffers ? pinned : null,
    view: {
      state,
      hash: hello.hash,
      target,
      failedHash: hello.update.failedHash,
      problem: offer?.key === key ? offer.problem : null,
      probation: hello.update.state === "probation",
      node: hello.node,
      nodeTarget: pinned?.version ?? null,
      failedNode: hello.update.failedNode,
      nodeRefused: hello.update.nodeRefused,
    },
  };
}
