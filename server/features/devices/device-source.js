/*
 * A device source is the only code that knows how a device comes to exist and run:
 * the emulator source (emulator-source.js), the phones of a device bridge
 * (bridge-source.js, AGENTPIER-511) or another backend later (the iOS Simulator is
 * AGENTPIER-512). Cuttlefish and redroid
 * were considered beside Google's emulator: they might be lighter or bring a live
 * view on Linux, but are Linux-only and were not measured, so they would be further
 * sources whose devices also end up as adb serials. Everything else talks to a device
 * through the source, and to a running device through adb only. `record` is a device record of device-store.js.
 *
 *   counted                    -> boolean                  whether its devices take part
 *                                 in the limits, the admission, the idle stop, the
 *                                 SDK's in-use checks (`inUse`, `imagesInUse`) and
 *                                 the removal of every device: true for AgentPier's
 *                                 own emulators, false for phones
 *   availability(record?)      -> null | reason code       why no device (or not the
 *                                 device of `record`) can run now
 *   create(record)             -> Promise<void>            files exist afterwards; nothing boots
 *   start(record, { signal })  -> Promise<{ serial, provisioned? }>
 *                                 resolves when booted; `provisioned: true` says
 *                                 that the first-boot steps of a record with
 *                                 `provisioned: false` ran
 *   stop(record)               -> Promise<void>            saves the quick-boot snapshot
 *   reset(record)              -> Promise<{ image }>       factory state on the pinned image
 *   remove(record)             -> Promise<void>
 *   state(record)              -> { state, serial | null } "stopped" | "starting" |
 *                                                          "running" | "stopping"
 *   exec(record, args, options)-> Promise<{ stdout, stderr, code, truncated }>
 *                                 an adb command on the running device (the options
 *                                 of AdbClient#exec); DEVICE_NOT_RUNNING otherwise
 *   spawnOn(record, args)      -> Promise<ChildProcess>    optional: an adb command that runs
 *                                 until it is ended (stdout and stderr are pipes)
 *   connect(record, service)   -> Promise<net.Socket>      optional: a stream to a socket
 *                                 a program on the device listens on
 *                                 (`localabstract:<name>`)
 *   ports(record)              -> number[]                 loopback ports of the running device
 *   diskBytes(record)          -> Promise<number>
 *   reclaim(records)           -> Promise<string[]>        ids whose leftover process was stopped
 *   close({ graceMs })         -> Promise<void>            stops every device; bounded
 *   scrcpyServer()             -> { file, version } | null optional: the scrcpy server
 *                                 file for its devices, instead of the SDK's
 *   placeName(record)          -> string | null            optional: the name of the
 *                                 place the device is at (a phone's computer)
 *   ios(record, op, args, options)
 *                              -> Promise<object>          optional: a typed operation
 *                                 on an iOS device (a simulator's bridge), with
 *                                 `options.signal`; never a free command line
 *   iosStream(record, op, args, options)
 *                              -> Promise<stream>          optional: the same for an
 *                                 operation that answers bytes
 *
 * The helper on a device (scrcpy-session.js: the owner's video, typing through the
 * clipboard) needs `spawnOn` and `connect`. A source without them has devices whose
 * view shows pictures and whose typing takes printable ASCII only.
 *
 * A source reports a device that ended by itself while it was running through
 * `source.onExit = (id, { code, signal }) => {}`. An exit that answers a `start`
 * (rejected with DEVICE_EXITED) or a `stop` is not reported there.
 *
 * A source whose devices are not managed (phones) does not boot them: a device is
 * there or not, and the source reports each change through `source.onPresence =
 * (id, { online, reason, state? }) => {}`. Such a device runs while it is there and is
 * stopped otherwise; `availability(record)` then answers `reason`, `start` resolves
 * at once while it is there, and `stop` is never asked. Its records are added and
 * forgotten by the owner, never created, reset or removed through the source.
 *
 * A managed source whose devices are not counted (the simulators of a Mac) reports
 * presence too, with `state` ("running" or "stopped": booted or not, whoever did
 * it), and starts and stops its devices on request. Its devices take no host slot
 * and count toward no host limit (`admit` has the source's own). A device that
 * shuts down outside AgentPier ends the call that runs on it with
 * DEVICE_NOT_RUNNING.
 *
 * Refusals are errors with a stable `code` and an HTTP `status` (409):
 * DEVICE_UNAVAILABLE (with `reason`: a host code, DEVICES_NOT_INSTALLED,
 * DEVICES_OPERATION_RUNNING while the SDK is installed, updated or removed, or
 * DEVICES_SHUTTING_DOWN), DEVICE_IMAGE_MISSING (with `image`: the system image a
 * device needs is not installed), DEVICE_PORTS_BUSY, DEVICE_ADB_FAILED (with
 * `reason` DEVICE_ADB_PORT_IN_USE when the adb port is another program's),
 * DEVICE_ADB_TIMEOUT, DEVICE_ADB_CANCELLED, DEVICE_BOOT_TIMEOUT, DEVICE_EXITED (with
 * `exitCode`), DEVICE_START_CANCELLED, DEVICE_STOP_FAILED, DEVICE_BUSY (a start
 * while the device stops), DEVICE_NOT_RUNNING and DEVICE_DISK_SPACE. A phone that is
 * not there is DEVICE_UNAVAILABLE with a `reason` of its source
 * (DEVICE_BRIDGE_OFFLINE, DEVICE_PHONE_DISCONNECTED, ...).
 */
export const SOURCE_METHODS = Object.freeze([
  "availability",
  "create",
  "start",
  "stop",
  "reset",
  "remove",
  "state",
  "exec",
  "ports",
  "diskBytes",
  "reclaim",
  "close",
]);

/** A refusal with a stable `code`, an HTTP `status` (409) and further fields. */
export function deviceError(code, extra = {}) {
  return Object.assign(Error(code), { code, status: 409, ...extra });
}

/**
 * Throws unless `source` has every method, `counted` and `managed` of the
 * contract. Returns it.
 */
export function assertSource(source) {
  const missing = SOURCE_METHODS.filter((name) => typeof source?.[name] !== "function");
  if (typeof source?.counted !== "boolean") missing.push("counted");
  if (typeof source?.managed !== "boolean") missing.push("managed");
  if (missing.length)
    throw TypeError(`A device source lacks: ${missing.join(", ") || "everything"}.`);
  return source;
}
