import { PassThrough } from "node:stream";
import { BridgeAdb } from "../bridge-adb.js";
import { deviceError } from "../device-source.js";

/*
 * The typed iOS calls of a device of a paired Mac, shared by its two sources: the
 * simulators (simulator-source.js) and the iPhones (iphone-source.js). Neither sends
 * a free command line: a request is `ios.<op>` with the device's udid, a stream an
 * `ios` channel with `op`.
 *
 * `iosBridgeCalls({ reach, link, offline, budgets, channelMs, failure })`:
 * - `reach(record)` is the mux of the record's bridge, or throws DEVICE_UNAVAILABLE
 *   with the source's reason while the device is not there;
 * - `link(bridgeId)` is the bridge's connection (BridgeHub#connection) or null, and
 *   `offline(bridgeId)` the refusal for an upload while there is none;
 * - `budgets[op]` is how long AgentPier waits for request `ios.<op>` (the bridge's
 *   budget and a margin), `channelMs[op]` how long for the `ios` channel `op` to
 *   open; an op without one is a programming error (TypeError);
 * - `failure(error, record)` is the refusal a failed request or channel stands for
 *   (iosFailure by default).
 *
 * It returns:
 * - `request(record, op, fields, { signal, timeoutMs, cancelled })`: request
 *   `ios.<op>` with `fields` (the type last, so nothing a caller passes picks
 *   another request);
 * - `ios(record, op, args, { signal, timeoutMs })`: the same with the udid, and
 *   `args.file` (a host file) uploaded once as a blob and sent as `blob`;
 * - `iosStream(record, op, args, { signal, timeoutMs })`: stream 0 of the channel as
 *   a Readable, ended when the bridge is done, errored with the refusal otherwise;
 *   destroying it closes the channel;
 * - `forget(bridgeId)` drops what was kept for an unpaired bridge, and `close()`
 *   closes every channel still open.
 *
 * `options.signal` rejects with DEVICE_ADB_CANCELLED (or `cancelled`) once it aborts;
 * what was asked goes on at the bridge and its late answer is dropped.
 */
const stable = (code) => typeof code === "string" && /^DEVICES?_[A-Z0-9_]+$/.test(code);
// The mux's own words for a link or channel that closed under a call; never shown.
const link = (code) => /^DEVICE_BRIDGE_(?:CHANNEL_)?CLOSED$/.test(code ?? "");

/**
 * The refusal a failed request or channel of the bridge stands for. A refusal of
 * the bridge keeps its code when it is a device code; a code in `gone` (the device
 * left between the list and the call) is DEVICE_UNAVAILABLE with it as the reason;
 * a link that ends is DEVICE_UNAVAILABLE (DEVICE_BRIDGE_OFFLINE), a bridge that does
 * not answer in time DEVICE_BRIDGE_TIMEOUT, anything else `fallback` with the
 * bridge's code as `detail`.
 */
export function iosFailure(
  error,
  { gone = ["DEVICE_SIMULATOR_MISSING"], fallback = "DEVICE_SIMULATOR_FAILED" } = {},
) {
  if (error?.code === "DEVICE_UNAVAILABLE") return error;
  const code = error?.code;
  const detail = typeof error?.detail === "string" ? error.detail : undefined;
  if (gone.includes(code)) return deviceError("DEVICE_UNAVAILABLE", { reason: code });
  if (link(code))
    return deviceError("DEVICE_UNAVAILABLE", { reason: "DEVICE_BRIDGE_OFFLINE" });
  if (typeof code === "string" && code.endsWith("_TIMEOUT"))
    return deviceError("DEVICE_BRIDGE_TIMEOUT");
  if (stable(code)) return deviceError(code, detail ? { detail } : {});
  const named = typeof code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(code);
  return deviceError(
    fallback,
    named ? { detail: [code, detail].filter(Boolean).join(": ") } : {},
  );
}

/** `promise`, or `code` once `signal` aborts. */
export function cancellable(promise, signal, code = "DEVICE_ADB_CANCELLED") {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(deviceError(code));
  let stop;
  const aborted = new Promise((_, reject) => {
    stop = () => reject(deviceError(code));
    signal.addEventListener("abort", stop, { once: true });
  });
  return Promise.race([promise, aborted]).finally(() =>
    signal.removeEventListener("abort", stop),
  );
}

export function iosBridgeCalls({
  reach,
  link: linkOf,
  offline,
  budgets,
  channelMs,
  failure = (error) => iosFailure(error),
}) {
  const uploads = new Map();
  const channels = new Set();

  // The uploads of the bridge of `record` (BridgeAdb's blobs).
  const uploadsOf = (record) => {
    const bridgeId = record.bridge.id;
    let kept = uploads.get(bridgeId);
    if (!kept) {
      kept = new BridgeAdb({
        link: () => linkOf(bridgeId),
        offline: () => offline(bridgeId),
      });
      uploads.set(bridgeId, kept);
    }
    return kept;
  };

  async function request(record, op, fields, { signal, timeoutMs, cancelled } = {}) {
    if (!Object.hasOwn(budgets, op)) throw TypeError(`No ios request ${op}.`);
    const mux = reach(record);
    try {
      return await cancellable(
        mux.request(
          { ...fields, t: `ios.${op}` },
          { timeoutMs: timeoutMs ?? budgets[op] },
        ),
        signal,
        cancelled,
      );
    } catch (error) {
      throw failure(error, record);
    }
  }

  async function ios(record, op, args = {}, { signal, timeoutMs } = {}) {
    const { file, ...fields } = args;
    if (file !== undefined) {
      const mux = reach(record);
      try {
        fields.blob = await cancellable(uploadsOf(record).upload(mux, file), signal);
      } catch (error) {
        throw failure(error, record);
      }
    }
    return request(
      record,
      op,
      { ...fields, udid: record.bridge.identity },
      { signal, timeoutMs },
    );
  }

  async function iosStream(record, op, args = {}, { signal, timeoutMs } = {}) {
    if (!Object.hasOwn(channelMs, op)) throw TypeError(`No ios channel ${op}.`);
    const mux = reach(record);
    let channel;
    const opening = mux.open(
      "ios",
      { ...args, op, udid: record.bridge.identity },
      { timeoutMs: timeoutMs ?? channelMs[op] },
    );
    try {
      channel = await cancellable(opening, signal);
    } catch (error) {
      // A channel that opens after the call ended is closed at once.
      opening.then(
        (late) => late.close(),
        () => {},
      );
      throw failure(error, record);
    }
    channels.add(channel);
    channel.closed.then(() => channels.delete(channel));
    const out = channel.stream(0);
    const result = new PassThrough();
    out.on("error", (error) => result.destroy(failure(error, record)));
    out.pipe(result);
    const abort = () => result.destroy(deviceError("DEVICE_ADB_CANCELLED"));
    signal?.addEventListener("abort", abort, { once: true });
    result.once("close", () => {
      signal?.removeEventListener("abort", abort);
      if (!channel.done) channel.close();
    });
    return result;
  }

  return {
    request,
    ios,
    iosStream,
    forget(bridgeId) {
      uploads.delete(bridgeId);
    },
    close() {
      for (const channel of [...channels]) channel.close();
      channels.clear();
    },
    /** The channels open now and the uploads per bridge (tests). */
    channels,
    uploads,
  };
}
