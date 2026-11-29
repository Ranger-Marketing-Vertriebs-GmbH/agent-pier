/*
 * How a caller reaches the running device of a record through its source
 * (device-source.js): `{ exec, spawnOn, connect }`, each bound to the record. The
 * device service hands it to a call on the device's queue (DeviceService#call) and
 * to the owner's video beside the queue (DeviceRegistry#transport).
 */

/**
 * The transport to the device of `record` on `source`. `signal`, when given, ends
 * every `exec` beside the command's own signal; `spawnOn` and `connect` are null
 * for a source without them.
 */
export function deviceTransport(source, record, signal) {
  const bound = (name) =>
    typeof source[name] === "function"
      ? (...args) => source[name](record, ...args)
      : null;
  return {
    exec: (args, options = {}) =>
      source.exec(record, args, {
        ...options,
        signal:
          signal && options.signal
            ? AbortSignal.any([signal, options.signal])
            : (signal ?? options.signal),
      }),
    spawnOn: bound("spawnOn"),
    connect: bound("connect"),
  };
}
