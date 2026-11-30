import { refusal } from "./device-registry.js";

/*
 * How a device comes to exist, for the device service (device-service.js): created
 * on a source that manages its devices (an emulator on the host, a simulator on a
 * paired Mac), or added by the owner from what a bridge found there (a phone, a
 * simulator of the owner's own). Nothing boots here.
 *
 * A create is decided on the service's admission queue, one at a time: whether the
 * source can run a device now, the caller's own `admit()`, and the limits. Devices
 * of a counted source (emulators) take the host's `maxDevices`; any other managed
 * source answers for its own limits (`source.admit`, device-source.js), such as the
 * simulators per Mac. The record is written before the source creates the device,
 * so two creates never take one name, and is removed again when the source fails.
 */

/** The devices of source `name` as the service knows them, for `source.admit`. */
export function sourceDevices(service, name) {
  return service.store
    .list()
    .filter((record) => record.source === name)
    .map((record) => ({ record, state: service.runtimeOf(record).state }));
}

// What a create on `source` adds to the store, and the record it will be before it
// has an id (for the source's availability and admission).
function planned(service, { name, creator, source, options }) {
  if (source === "simulator") {
    const bridgeId = options?.bridgeId;
    const model = typeof options?.deviceType === "string" ? options.deviceType : "";
    const runtime = typeof options?.runtime === "string" ? options.runtime : "";
    if (typeof bridgeId !== "string")
      throw TypeError("A simulator is created on a bridge (options.bridgeId).");
    return {
      draft: {
        source,
        kind: "simulator",
        platform: "ios",
        bridge: { id: bridgeId, identity: null },
        owned: true,
        model,
        runtime,
      },
      add: () =>
        service.store.addSimulator({
          name,
          creator,
          bridgeId,
          udid: null,
          model,
          runtime,
          owned: true,
        }),
    };
  }
  return {
    draft: { source },
    add: () =>
      service.store.add({ name, creator, source, image: service.sdk.manifest.image.id }),
  };
}

/**
 * DeviceService#create: creates a device for `creator` on `source` and resolves its
 * view. `options` are the source's (`{ bridgeId, deviceType, runtime }` for
 * "simulator"). `hooks` are the service's own checks: `open(record)` (no removal
 * of every device runs) and `usable(record)` (the source can run it now).
 */
export async function createDevice(
  service,
  { name, creator, source = "emulator", options = {}, admit = null },
  hooks,
) {
  if (service.sources[source]?.managed === false)
    throw refusal("DEVICE_NOT_SUPPORTED", 409, { action: "create" });
  hooks.open({ source });
  return service.admission.run(async () => {
    await service.ready;
    const { draft, add } = planned(service, { name, creator, source, options });
    hooks.usable(draft);
    admit?.();
    if (service.counted(draft)) {
      const counted = service.store.list().filter((record) => service.counted(record));
      if (counted.length >= service.limits.maxDevices)
        throw refusal("DEVICE_LIMIT_TOTAL");
    } else {
      service.sources[source].admit?.(draft, "create", {
        devices: sourceDevices(service, source),
      });
    }
    let record = add();
    const target = service.sourceOf(record);
    let patch;
    try {
      patch = await target.create(record);
    } catch (error) {
      service.store.remove(record.id);
      throw error;
    }
    try {
      if (patch && typeof patch === "object")
        record = service.store.patch(record.id, patch);
    } catch (error) {
      // What the source created is deleted again: no record would ever name it.
      await target.remove({ ...record, ...patch }).catch(() => {});
      service.store.remove(record.id);
      throw error;
    }
    service.runtimeOf(record);
    // A source that reports presence (a simulator) says now whether it is there.
    target.announce?.(record);
    await service.measure(record);
    service.audited("device.created", record, record.creator);
    service.signal();
    return service.device(record.id);
  });
}

/**
 * At the service's start: the simulator records whose create never finished (the
 * process ended between the record and the bridge's udid) are dropped; they name
 * no simulator and would count against the Mac's limit for good. Never throws.
 */
export function dropUnfinished(service) {
  const unfinished = service.store
    .list()
    .filter((record) => record.kind === "simulator" && record.bridge.identity === null);
  for (const record of unfinished)
    try {
      service.forget(record);
    } catch {
      // The next start tries again.
    }
  if (unfinished.length)
    console.warn(
      `Android devices: dropped ${unfinished.length} simulator record(s) whose create did not finish.`,
    );
}

// A device the owner added: it is offered to nobody until the owner grants it.
function added(service, record, source) {
  service.runtimeOf(record);
  source.announce?.(record);
  service.audited("device.added", record, { kind: "owner" });
  service.signal();
  return service.device(record.id);
}

/**
 * DeviceService#addPhone: the owner adds the phone `identity` that bridge
 * `bridgeId` found now as a device named `name` (its model by default), and
 * resolves its view; it is offered to nobody until the owner grants it. Throws
 * DEVICE_BRIDGE_PHONE_NOT_FOUND (404) while the bridge does not see it or it has
 * not allowed USB debugging there, DEVICE_BRIDGE_PHONE_UNIDENTIFIED for one
 * without a serial number of its own (or one another phone there shares),
 * DEVICE_BRIDGE_PHONE_ADDED, DEVICE_NAME_TAKEN or DEVICE_NAME_INVALID (400).
 */
export function addPhone(service, { bridgeId, identity, name }) {
  return service.admission.run(async () => {
    await service.ready;
    const source = service.sources.bridge;
    const phone =
      typeof identity === "string" ? source?.found?.(bridgeId, identity) : null;
    if (!phone || phone.state === "unauthorized" || phone.state === "offline")
      throw refusal("DEVICE_BRIDGE_PHONE_NOT_FOUND", 404);
    // A phone without a serial number of its own could not be found again.
    if (phone.state !== "device" || identity.startsWith("serial:"))
      throw refusal("DEVICE_BRIDGE_PHONE_UNIDENTIFIED");
    const record = service.store.addPhone({
      name: name ?? service.store.freeName(phone.model || "Phone"),
      bridgeId,
      identity,
      model: phone.model,
    });
    return added(service, record, source);
  });
}

/**
 * DeviceService#addSimulator: the owner adds the simulator `udid` that bridge
 * `bridgeId` lists now (`source.found(bridgeId, udid) -> { name, model, runtime }
 * | null`, the "simulator" source's) as a device named `name` (its name on the Mac
 * by default), for use only (`owned: false`): AgentPier never erases or deletes it.
 * Resolves its view. Throws DEVICE_BRIDGE_SIMULATOR_NOT_FOUND (404),
 * DEVICE_BRIDGE_SIMULATOR_ADDED, DEVICE_NAME_TAKEN or DEVICE_NAME_INVALID (400).
 */
export function addSimulator(service, { bridgeId, udid, name }) {
  return service.admission.run(async () => {
    await service.ready;
    const source = service.sources.simulator;
    const found = typeof udid === "string" ? source?.found?.(bridgeId, udid) : null;
    if (!found) throw refusal("DEVICE_BRIDGE_SIMULATOR_NOT_FOUND", 404);
    const record = service.store.addSimulator({
      name: name ?? service.store.freeName(found.name || "Simulator"),
      creator: { kind: "owner" },
      bridgeId,
      udid,
      model: found.model,
      runtime: found.runtime,
      owned: false,
    });
    return added(service, record, source);
  });
}
