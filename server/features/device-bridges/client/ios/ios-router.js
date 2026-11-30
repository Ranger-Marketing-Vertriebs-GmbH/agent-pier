import { bridgeError } from "../../protocol/frames.js";
import { isIphoneUdid } from "./devicectl.js";
import { REQUESTS } from "./ios-channels.js";

/*
 * One table for the `ios.*` requests and the `ios` channel of a bridge on a Mac,
 * which serves simulators (ios.js) and real iPhones (iphones.js) under the same
 * names.
 *
 * - A message's `udid` picks the side by its form: an iPhone's hardware UDID
 *   (devicectl.js IPHONE_UDID) goes to the iPhones, anything else to the
 *   simulators, which check their own UUID form. The two forms never overlap.
 * - `ios.create` has no udid and is the simulators'. `ios.prepare { target }`
 *   goes to "simulator" (the default) or "iphone".
 * - What an iPhone cannot do (boot, shut down, erase, delete: a real phone has no
 *   lifecycle AgentPier drives) answers DEVICE_NOT_SUPPORTED and runs nothing;
 *   so does an operation the iPhones' side does not serve.
 * - `ios.settings { apps?, team? }`: `team` (an id, or null for none) goes to the
 *   iPhones first, which check it against Xcode's paid teams
 *   (DEVICE_BRIDGE_TEAM_UNKNOWN); `apps` then to the simulators. The answer has
 *   the fields asked for. A message with neither is refused.
 */
const LIFECYCLE = new Set(["ios.boot", "ios.shutdown", "ios.erase", "ios.delete"]);
const TARGETS = new Set(["simulator", "iphone"]);

export function iosRouter({ simulators, iphones }) {
  const iphone = (type, message) => {
    if (LIFECYCLE.has(type)) throw bridgeError("DEVICE_NOT_SUPPORTED");
    const handler = iphones.messages[type];
    if (typeof handler !== "function") throw bridgeError("DEVICE_NOT_SUPPORTED");
    return handler(message);
  };
  const messages = Object.fromEntries(
    REQUESTS.map((type) => [
      type,
      async (message) => {
        if (type === "ios.prepare") {
          const target = message.target ?? "simulator";
          if (!TARGETS.has(target)) throw bridgeError("DEVICE_BRIDGE_VERB_REFUSED");
          return target === "iphone"
            ? iphone(type, message)
            : simulators.messages[type](message);
        }
        if (isIphoneUdid(message.udid)) return iphone(type, message);
        return simulators.messages[type](message);
      },
    ]),
  );
  messages["ios.settings"] = async (message) => {
    const asked = { apps: message.apps !== undefined, team: message.team !== undefined };
    if (!asked.apps && !asked.team) throw bridgeError("DEVICE_BRIDGE_VERB_REFUSED");
    const answer = {};
    if (asked.team) Object.assign(answer, await iphones.setTeam(message.team));
    if (asked.apps)
      Object.assign(
        answer,
        await simulators.messages["ios.settings"]({ apps: message.apps }),
      );
    return answer;
  };
  return {
    messages,
    /** Accepts an `ios` channel for the side its udid names. */
    open(channel, message) {
      if (isIphoneUdid(message?.udid)) return iphones.open(channel, message);
      return simulators.open(channel, message);
    },
  };
}
