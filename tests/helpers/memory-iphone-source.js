import { memoryIosSource } from "./memory-ios-source.js";

/**
 * The iPhones of a Mac in memory: memoryIosSource as a source of phones (neither
 * managed nor counted, there only after `present(id, { online, reason })`), with
 * the typed iOS operations, `found(bridgeId, udid)` answering `found[udid]`,
 * `ready(bridgeId)` answering `notReady` (null: the Mac can sign), and
 * `forgotten(record)` logged as `["forgotten", id]`, as devices/iphone-source.js
 * does.
 */
export function memoryIphoneSource({ answers = {}, found = {}, notReady = null } = {}) {
  const source = memoryIosSource({ answers, kind: "phone" });
  Object.assign(source, { foundEntries: { ...found }, notReady });
  source.found = (_bridgeId, udid) => source.foundEntries[udid] ?? null;
  source.ready = () => source.notReady;
  source.forgotten = async (record) => {
    source.log.push(["forgotten", record.id]);
  };
  return source;
}
