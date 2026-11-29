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
 *
 * With `kind: "simulator"` it stands for the iOS Simulators of a bridge: not
 * counted but `managed` (the source creates, starts and stops them). A device is
 * there only after `present(id, { online, reason, state })` said so, as a phone,
 * and `state` ("running" or "stopped") says whether it is booted; `start` boots it
 * while it is there, `stop` shuts it down. `create` answers what `created(record)`
 * answers, by default the patch `{ bridge: { id, identity: "UDID-<n>" } }`.
 * `refuse(record, intent, context)`, when set, is what `admit` runs (its throw
 * refuses a create or a start); `admitted` lists `[intent, id, context]`.
 * `managed` defaults to false for phones and true otherwise.
 */
export function memoryDeviceSource({
  image = "android-36-google_apis-r7",
  counted = true,
  kind = "emulator",
  managed = kind !== "phone",
  scrcpy = null,
  sdk = null,
} = {}) {
  const simulators = kind === "simulator";
  const phones = kind === "phone" || simulators;
  let udids = 0;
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
    managed,
    created: (record) =>
      simulators
        ? { bridge: { id: record.bridge.id, identity: `UDID-${++udids}` } }
        : null,
    refuse: null,
    admitted: [],
    onExit: null,
    onPresence: null,
    availability: (record) =>
      source.unavailable ??
      sdk?.available() ??
      (phones && record?.id ? absence(record) : null),
    async create(record) {
      log.push(["create", record.id, record.image]);
      await source.gates.create?.(record);
      set(record.id, "stopped");
      return source.created(record) ?? undefined;
    },
    admit(record, intent, context) {
      source.admitted.push([intent, record.id ?? null, context]);
      source.refuse?.(record, intent, context);
    },
    start(record, { signal } = {}) {
      log.push(["start", record.id]);
      return during("start", async () => {
        if (phones) {
          const reason = absence(record);
          if (reason) throw deviceError("DEVICE_UNAVAILABLE", { reason });
          await source.gates.start?.(record);
          if (simulators) presence.get(record.id).state = "running";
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
      if (simulators && presence.has(record.id))
        presence.get(record.id).state = "stopped";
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
    present(id, { online, reason = null, state }, { tell = true } = {}) {
      log.push(["present", id, online, reason]);
      const told = {
        online,
        reason: online ? null : reason,
        ...(state && { state }),
      };
      presence.set(id, { ...told });
      set(id, online && (state ?? "running") === "running" ? "running" : "stopped");
      if (tell) source.onPresence?.(id, told);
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
