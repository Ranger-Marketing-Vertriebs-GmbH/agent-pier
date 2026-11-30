import { invalid } from "../device-input.js";
import { refusal } from "../device-registry.js";

/*
 * Where an agent's or a session's `device_create` with `platform: "ios"` puts its
 * simulator: on the paired Mac `computer` names (its name or id), or, without one,
 * on the only Mac that can run simulators now. `model` is a device type and
 * `runtime` an iOS runtime of that Mac, each by id or name (`iPhone 17 Pro`,
 * `iOS 26.5` or `26.5`); without them the Mac's newest runtime and first iPhone
 * (simulator-source.js placement). Everything a caller names is matched against
 * what the Mac reports; nothing it typed reaches the Mac as it is.
 */
const same = (a, b) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

// Whether the Mac `bridgeId` can create a simulator now.
function ready(source, bridgeId) {
  try {
    source.placement(bridgeId);
    return true;
  } catch {
    return false;
  }
}

/**
 * The create's options (`{ bridgeId, deviceType, runtime }`) for `input` (`{ computer,
 * model, runtime }`) on the "simulator" source `source`. Throws
 * DEVICE_COMPUTER_REQUIRED (with `computers`, `[{ id, name }]` of the Macs that can)
 * when no computer is named and not exactly one can, or the name matches none or
 * several (two Macs of one name are named by id),
 * DEVICE_INPUT_INVALID (model, runtime) for a type or runtime the Mac does not
 * list, and what `source.placement` throws (an offline Mac, one without Xcode).
 */
export function simulatorPlacement(source, { computer, model, runtime } = {}) {
  const bridges = source?.bridges?.list?.() ?? [];
  const able = bridges.filter((bridge) => ready(source, bridge.id));
  const required = () =>
    refusal("DEVICE_COMPUTER_REQUIRED", 409, {
      computers: able.map(({ id, name }) => ({ id, name })).slice(0, 20),
    });
  let bridge;
  if (computer === undefined) {
    if (able.length !== 1) throw required();
    [bridge] = able;
  } else {
    // An id names one Mac; a name only while no other Mac has it.
    const named = bridges.filter((entry) => same(entry.name, computer));
    bridge =
      bridges.find((entry) => entry.id === computer) ??
      (named.length === 1 ? named[0] : null);
    if (!bridge) throw required();
  }
  const ios = source.hub?.connection(bridge.id)?.hello?.capabilities?.["ios-simulator"];
  const pick = (list, wanted, name, keys) => {
    if (wanted === undefined) return undefined;
    const found = (Array.isArray(list) ? list : []).find((entry) =>
      keys.some((key) => same(entry?.[key], wanted)),
    );
    if (!found) throw invalid(name);
    return found.id;
  };
  return source.placement(bridge.id, {
    deviceType: ios ? pick(ios.deviceTypes, model, "model", ["id", "name"]) : undefined,
    runtime: ios
      ? pick(ios.runtimes, runtime, "runtime", ["id", "name", "version"])
      : undefined,
  });
}
