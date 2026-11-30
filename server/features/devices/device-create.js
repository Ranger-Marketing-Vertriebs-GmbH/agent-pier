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
 *
 * The admission queue holds the decision and the record. An emulator is also
 * created on it (an uninstall that removes every device runs there); a device of
 * a source that is not counted (a simulator, created on its Mac over the
 * network, for up to a minute and more) is created after the queue moved on: its
 * record counts toward its source's limit already, and `service.creating` names
 * it meanwhile. When the source cannot tell whether its create happened (a
 * simulator's Mac that did not answer, `source.keepsDraft(record, error)`), the
 * record stays without its identity, for the source to adopt or drop
 * (`settleDraft`); otherwise a failed create removes it.
 */
export async function createDevice(
  service,
  { name, creator, source = "emulator", options = {}, admit = null },
  hooks,
) {
  if (service.sources[source]?.managed === false)
    throw refusal("DEVICE_NOT_SUPPORTED", 409, { action: "create" });
  hooks.open({ source });
  let counted = true;
  const made = await service.admission.run(async () => {
    await service.ready;
    const { draft, add } = planned(service, { name, creator, source, options });
    hooks.usable(draft);
    admit?.();
    counted = service.counted(draft);
    if (counted) {
      const devices = service.store.list().filter((record) => service.counted(record));
      if (devices.length >= service.limits.maxDevices)
        throw refusal("DEVICE_LIMIT_TOTAL");
    } else {
      service.sources[source].admit?.(draft, "create", {
        devices: sourceDevices(service, source),
      });
    }
    const record = add();
    if (counted) return finish(service, record);
    service.creating.add(record.id);
    return record;
  });
  if (counted) return made;
  try {
    return await finish(service, made);
  } finally {
    service.creating.delete(made.id);
  }
}

// Creates the device of the stored `record` on its source and resolves its view.
async function finish(service, stored) {
  let record = stored;
  const target = service.sourceOf(record);
  let patch;
  try {
    patch = await target.create(record);
  } catch (error) {
    if (!target.keepsDraft?.(record, error)) service.store.remove(record.id);
    else service.signal();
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
  created(service, record, target);
  await service.measure(record);
  return service.device(record.id);
}

function created(service, record, target) {
  service.runtimeOf(record);
  // A source that reports presence (a simulator) says now whether it is there.
  target.announce?.(record);
  service.audited("device.created", record, record.creator);
  service.signal();
}

/**
 * DeviceService#settleDraft: the source resolved the simulator record `id` whose
 * create left no identity (its Mac did not answer, or AgentPier ended meanwhile):
 * `identity` is the udid its Mac lists for it, which the record takes, or null
 * when the Mac made none, and the record goes. A record that is being created
 * now, or has its identity, is left alone. Never throws.
 */
export function settleDraft(service, id, identity) {
  try {
    const record = service.store.get(id);
    if (record.bridge?.identity !== null || service.creating.has(id)) return;
    if (identity === null) {
      service.forget(record);
      service.signal();
      return;
    }
    const patched = service.store.patch(id, {
      bridge: { id: record.bridge.id, identity },
    });
    created(service, patched, service.sourceOf(patched));
  } catch {
    // A record that is gone, or a udid another record holds, stays as it is.
  }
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
 * `bridgeId` lists now (`source.found(bridgeId, udid) -> { name, model, runtime,
 * created } | null`, the "simulator" source's) as a device named `name` (its name
 * on the Mac by default). One the bridge did not create is for use only (`owned:
 * false`): AgentPier never erases or deletes it. One the bridge's own list says it
 * created (for an earlier pairing, or a record forgotten since) is AgentPier's
 * again (`owned: true`): it may be erased and deleted and counts toward the Mac's
 * limit.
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
      owned: found.created === true,
    });
    return added(service, record, source);
  });
}
