/*
 * How a caller reaches the running device of a record through its source
 * (device-source.js): `{ exec, spawnOn, connect, ios, iosStream }`, each bound to
 * the record. `ios(op, args, options)` and `iosStream(op, args, options)` are the
 * typed operations of a simulator's source; null for a source without them. The
 * device service hands it to a call on the device's queue (DeviceService#call) and
 * to the owner's video beside the queue (DeviceRegistry#transport).
 */

/**
 * The transport to the device of `record` on `source`. `signal`, when given, ends
 * every `exec`, `ios` and `iosStream` beside the call's own signal; `spawnOn`,
 * `connect`, `ios` and `iosStream` are null for a source without them.
 */
export function deviceTransport(source, record, signal) {
  const bound = (name) =>
    typeof source[name] === "function"
      ? (...args) => source[name](record, ...args)
      : null;
  const ended = (options) => ({
    ...options,
    signal:
      signal && options.signal
        ? AbortSignal.any([signal, options.signal])
        : (signal ?? options.signal),
  });
  const operation = (name) =>
    typeof source[name] === "function"
      ? (op, args = {}, options = {}) => source[name](record, op, args, ended(options))
      : null;
  return {
    exec: (args, options = {}) => source.exec(record, args, ended(options)),
    spawnOn: bound("spawnOn"),
    connect: bound("connect"),
    ios: operation("ios"),
    iosStream: operation("iosStream"),
  };
}
