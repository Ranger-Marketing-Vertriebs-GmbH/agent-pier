import { serverMessages } from "../../lib/i18n/de.js";
import {
  callMod,
  checkedResult,
  grantedRecord,
  ROUTE_TIMEOUT_MS,
} from "./mod-routes-proxy.js";

// Live topics of mods: a topic is named `mod.<id>.<name>` on the live channel; the
// mod declares its names in mod.json (`live`), answers reads of them (`connect({ live })`)
// and signals a change with `host.live.signal(name)`.
const messages = () => serverMessages.mods;

export const liveTopicName = (modId, name) => `mod.${modId}.${name}`;

/** The host side of `host.live.signal(name)`: `signal(topic)` invalidates the topic. */
export function signalLive(signal, modId, record, name) {
  if (!record.manifest?.live?.includes(name))
    throw Object.assign(new Error(`The manifest lists no live topic ${name}.`), {
      code: "MOD_LIVE_UNKNOWN",
      status: 400,
    });
  signal?.(liveTopicName(modId, name));
  return { ok: true };
}

export function createModLive({ store, supervisor, timeoutMs = ROUTE_TIMEOUT_MS }) {
  return {
    /** The current value of a declared topic, read from the running mod. */
    async readLive(id, name) {
      const record = grantedRecord(store, id, "live");
      if (!record.manifest.live.includes(name))
        throw Object.assign(new Error(messages().liveUnknown), {
          code: "MOD_LIVE_UNKNOWN",
          status: 404,
        });
      const result = await callMod(supervisor, id, "live.read", { name }, timeoutMs);
      return checkedResult(result?.value ?? null);
    },
  };
}
