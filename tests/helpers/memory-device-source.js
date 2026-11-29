import {
  assertSource,
  deviceError,
} from "../../server/features/devices/device-source.js";

/** A promise with its `resolve` and `reject`. */
export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/**
 * A device source that lives in memory and satisfies the contract of
 * device-source.js, for tests of what is built on a source:
 *
 * - `log`: every call, `[name, id, ...]`, in order
 * - `gates.start`, `gates.stop`, `gates.exec`: `(record) => promise` that the call
 *   awaits before it completes (a rejection fails the call; a device whose stop
 *   failed stays `stopping`, as one whose process survived). A start also ends,
 *   with DEVICE_START_CANCELLED, when its `signal` aborts while it waits
 * - `peak`: the most starts, adb calls and live devices (starting, running or
 *   stopping) seen at one moment
 * - `answer`: `(record, args, options) => result` for an adb call; without one, or
 *   when it answers nothing, the call echoes its arguments
 * - `image`: what `reset` answers; `unavailable`: what `availability()` answers
 *   (or else `sdk.available()`, as the emulator source does)
 * - `exit(id, result)`: the device ends by itself, as a crashed emulator does
 *
 * `counted` (default true) is the contract's flag. With `kind: "phone"` the source
 * stands for phones of a bridge: a device is there only after `present(id, { online,
 * reason })` said so (which `onPresence` hears), `availability(record)` answers its
 * absence's reason (DEVICE_BRIDGE_OFFLINE before anything was said), and `start`
 * resolves while it is there, after `gates.start`. `present(id, presence, { tell:
 * false })` changes what the source knows without reporting it, as a source that
 * has not got round to it yet. `scrcpy` is what `scrcpyServer()` answers; without
 * it the source has no such method.
 */
export function memoryDeviceSource({
  image = "android-36-google_apis-r7",
  counted = true,
  kind = "emulator",
  scrcpy = null,
  sdk = null,
} = {}) {
  const phones = kind === "phone";
  // id -> { online, reason } of a phone.
  const presence = new Map();
  const absence = (record) => {
    const known = presence.get(record?.id);
    if (known?.online) return null;
    return known?.reason ?? "DEVICE_BRIDGE_OFFLINE";
  };
  const states = new Map();
  const log = [];
  const active = { start: 0, exec: 0 };
  const peak = { start: 0, exec: 0, live: 0 };
  const set = (id, state) => {
    if (state) states.set(id, state);
    else states.delete(id);
    const live = [...states.values()].filter((value) => value !== "stopped").length;
    peak.live = Math.max(peak.live, live);
  };
  const during = async (name, work) => {
    peak[name] = Math.max(peak[name], ++active[name]);
    try {
      return await work();
    } finally {
      active[name]--;
    }
  };
  const source = {
    log,
    peak,
    gates: {},
    image,
    answer: null,
    unavailable: null,
    counted,
    onExit: null,
    onPresence: null,
    availability: (record) =>
      source.unavailable ??
      sdk?.available() ??
      (phones && record ? absence(record) : null),
    async create(record) {
      log.push(["create", record.id, record.image]);
      set(record.id, "stopped");
    },
    start(record, { signal } = {}) {
      log.push(["start", record.id]);
      return during("start", async () => {
        if (phones) {
          const reason = absence(record);
          if (reason) throw deviceError("DEVICE_UNAVAILABLE", { reason });
          await source.gates.start?.(record);
          set(record.id, "running");
          return { serial: `memory-${record.id}` };
        }
        set(record.id, "starting");
        let abort;
        const aborted = new Promise((_, reject) => {
          abort = () => reject(deviceError("DEVICE_START_CANCELLED"));
          if (signal?.aborted) abort();
          else signal?.addEventListener("abort", abort, { once: true });
        });
        aborted.catch(() => {});
        try {
          await Promise.race([source.gates.start?.(record), aborted]);
        } catch (error) {
          set(record.id, "stopped");
          throw error;
        } finally {
          signal?.removeEventListener("abort", abort);
        }
        set(record.id, "running");
        return {
          serial: `memory-${record.id}`,
          ...(record.provisioned === false && { provisioned: true }),
        };
      });
    },
    async stop(record) {
      if ((states.get(record.id) ?? "stopped") === "stopped") return;
      log.push(["stop", record.id]);
      set(record.id, "stopping");
      await source.gates.stop?.(record);
      set(record.id, "stopped");
    },
    async reset(record) {
      await source.stop(record);
      log.push(["reset", record.id]);
      return { image: source.image };
    },
    async remove(record) {
      await source.stop(record);
      log.push(["remove", record.id]);
      set(record.id, null);
    },
    state(record) {
      const state = states.get(record.id) ?? "stopped";
      return { state, serial: state === "running" ? `memory-${record.id}` : null };
    },
    exec(record, args, options = {}) {
      log.push(["exec", record.id, args.join(" ")]);
      return during("exec", async () => {
        await source.gates.exec?.(record, args, options);
        const answered = await source.answer?.(record, args, options);
        if (answered)
          return { stdout: "", stderr: "", code: 0, truncated: false, ...answered };
        return { stdout: `${args.join(" ")}\n`, stderr: "", code: 0, truncated: false };
      });
    },
    ports: (record) => (states.get(record.id) === "running" ? [1, 2] : []),
    async diskBytes(record) {
      return 1000 + record.name.length;
    },
    async reclaim(records) {
      log.push(["reclaim", records.map((record) => record.id)]);
      return [];
    },
    async close({ graceMs } = {}) {
      log.push(["close", graceMs]);
      await Promise.all(
        [...states].map(([id, state]) => state !== "stopped" && source.stop({ id })),
      );
    },
    present(id, { online, reason = null }, { tell = true } = {}) {
      log.push(["present", id, online, reason]);
      presence.set(id, { online, reason: online ? null : reason });
      set(id, online ? "running" : "stopped");
      if (tell) source.onPresence?.(id, { online, reason: online ? null : reason });
    },
    exit(id, result = { code: 1, signal: null }) {
      set(id, "stopped");
      source.onExit?.(id, result);
    },
    calls: (name) => log.filter(([call]) => call === name).map(([, id]) => id),
  };
  if (scrcpy) source.scrcpyServer = () => scrcpy;
  return assertSource(source);
}
