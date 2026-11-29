import { deviceError } from "./device-source.js";
import { pushServer, startScrcpy } from "./scrcpy-session.js";

/*
 * The scrcpy sessions of the devices (scrcpy-session.js), for the two things that
 * need the helper on a device:
 *
 * - the owner's video: at most one video session per device, opened and closed by
 *   the device's stream (device-live-view.js), beside the device's queue;
 * - typing through the clipboard (device-typing.js): one call borrows a control
 *   socket, the running video session's when there is one, else a control-only
 *   server that lives for that call.
 *
 * The server file is pushed to a device once per run of it and per installed
 * version (a reset wipes the device, a stop is a new run for this purpose, and an
 * update of the component under a running device brings another file); a start
 * that finds no file there pushes it and tries once more. Whoever needs the file
 * first pushes it, beside the device's queue and bound to no caller; everybody
 * else waits for that one push (a typing call and a video that start together on a
 * fresh device). With the push, Android's note about a pasted clipboard is turned
 * off, for an emulator that was created before its first boot did that
 * (emulator-source.js); a phone's settings are its owner's and stay as they are.
 * The file is the one the device's source brings (a phone's, device-source.js
 * `scrcpyServer`), else the SDK's.
 *
 * Every session ends when its device no longer runs or is being reset or deleted
 * (the service's change is heard here, beside the session's own end when the
 * device's adb connection goes), when the device is removed, and at close(). A
 * start that is under way is ended the same way: by its device, by closeVideo() for
 * a video session, and by close(), which waits for it.
 *
 * Whose the video session is: a device has one view of its video here (the
 * device's stream), which opens and closes it in any order and at any pace.
 * closeVideo() therefore ends whatever was asked for before it: the session that is
 * up, the one that still starts (its start is aborted), and every openVideo() that
 * still waits for an earlier session to leave (`turns` counts the closes of a
 * device; an open that sees another number after waiting was taken back). Such an
 * open rejects with DEVICE_HELPER_FAILED and `cancelled: true`; nothing of it runs.
 */
// As a device's first boot sets it (emulator-source.js).
const quietPaste = "settings put secure clipboard_show_access_notifications 0";

export class DeviceScrcpy {
  /**
   * `devices` is the DeviceService; `sdk` its AndroidSdk (`scrcpyServer()`); `start`
   * is startScrcpy, `push` pushServer and `options` what a start takes besides
   * (`timeoutMs`, `retryMs`, `killMs`), replaced in tests.
   */
  constructor({
    devices,
    sdk = devices.sdk,
    start = startScrcpy,
    push = pushServer,
    options = {},
  }) {
    Object.assign(this, { devices, sdk, start, push, options });
    // Device id -> `{ session, wanted, borrowed, stop }` of its video session.
    this.videos = new Map();
    // Device id -> how often its video was closed (see above).
    this.turns = new Map();
    // Every session that is up, to end them with their device.
    this.sessions = new Set();
    // Every start under way, `{ id, stop, done }`, and every session whose child
    // still runs, up or not: close() ends and awaits them all.
    this.starts = new Set();
    this.children = new Set();
    // Device id -> `{ key, done }`: the push of the server file to its current
    // run, under way or through; `key` names the file that was pushed.
    this.pushes = new Map();
    this.closed = false;
    this.unwatch = devices.onChanged(() => this.#follow());
    this.unremoved = devices.onRemoved((id) => this.#drop(id));
  }
  /**
   * The server file for device `id`, `{ file, version }`, or null: its source's
   * when the source brings one, else the installed one (AndroidSdk#scrcpyServer).
   */
  server(id) {
    let record = null;
    try {
      record = id ? this.devices.store.get(id) : null;
    } catch {
      // An unknown device has the installed file, if any; nothing runs on it.
    }
    const source = record && this.devices.sources[record.source];
    if (typeof source?.scrcpyServer === "function") return source.scrcpyServer() ?? null;
    return this.sdk?.scrcpyServer?.() ?? null;
  }
  /** Whether device `id` can have a video session now: the file is there and it runs. */
  available(id) {
    return !this.closed && !!this.server(id) && !!this.devices.transport(id);
  }
  /** Whether device `id` has a session that is up or starting (a video or typing). */
  active(id) {
    if (this.videos.has(id)) return true;
    for (const starting of this.starts) if (starting.id === id) return true;
    for (const session of this.sessions) if (session.deviceId === id) return true;
    return false;
  }
  #runs(id) {
    const status = this.devices.status(id);
    return status?.state === "running" && !status.operation;
  }
  #drop(id) {
    this.pushes.delete(id);
    for (const starting of this.starts) if (starting.id === id) starting.stop.abort();
    this.videos.get(id)?.session?.end("device");
    for (const session of this.sessions)
      if (session.deviceId === id) session.end("device");
  }
  // The devices changed: what no longer runs has no session and no file.
  #follow() {
    const ids = [...this.pushes.keys(), ...this.videos.keys()];
    for (const starting of this.starts) ids.push(starting.id);
    for (const id of new Set(ids)) if (!this.#runs(id)) this.#drop(id);
    for (const session of this.sessions)
      if (session.deviceId && !this.#runs(session.deviceId)) session.end("device");
  }
  #track(session, id) {
    session.deviceId = id;
    if (this.children.has(session)) return;
    this.children.add(session);
    Promise.resolve(session.exited).then(() => this.children.delete(session));
  }
  // One start, which the device's end and close() abort; `options.signal` is the
  // caller's own way to abort it.
  async #start(id, transport, options) {
    if (this.closed || !this.server(id)) throw deviceError("DEVICE_HELPER_FAILED");
    const stop = new AbortController();
    const signal = options.signal
      ? AbortSignal.any([options.signal, stop.signal])
      : stop.signal;
    const work = this.#begin(id, transport, { ...options, signal }).catch((error) => {
      // Ended from here, not by the caller: the helper did not start.
      throw stop.signal.aborted && !options.signal?.aborted
        ? deviceError("DEVICE_HELPER_FAILED")
        : error;
    });
    const starting = { id, stop, done: work.catch(() => {}) };
    this.starts.add(starting);
    try {
      return await work;
    } finally {
      this.starts.delete(starting);
    }
  }
  // The server file is on device `id`: pushed now, by whoever asked first, or
  // before. A caller that gives up (`signal`) ends its own wait only.
  async #pushed(id, server, signal) {
    const key = `${server.version}\0${server.file}`;
    let push = this.pushes.get(id);
    if (push?.key !== key) {
      // Beside the queue and without a caller's signal: it is everybody's.
      const transport = this.devices.transport(id);
      if (!transport) throw deviceError("DEVICE_HELPER_FAILED");
      const phone = this.devices.isPhone(id);
      const done = (async () => {
        if (!phone)
          await transport
            .exec(["shell", quietPaste], { timeoutMs: 5000 })
            .catch(() => {});
        await this.push(transport, server.file, { timeoutMs: this.options.timeoutMs });
      })();
      push = { key, done };
      this.pushes.set(id, push);
      // A push that failed is the next caller's to try again.
      done.catch(() => this.pushes.get(id) === push && this.pushes.delete(id));
    }
    if (!signal) return push.done;
    let abort;
    const given = new Promise((_, reject) => {
      abort = () => reject(deviceError("DEVICE_ADB_CANCELLED"));
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    });
    try {
      return await Promise.race([push.done, given]);
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  async #begin(id, transport, options) {
    const server = this.server(id);
    const begin = async () => {
      await this.#pushed(id, server, options.signal);
      const session = await this.start({
        transport,
        file: server.file,
        ...this.options,
        ...options,
        pushed: true,
        // Known from its first moment, so that close() can end and await it.
        onSession: (made) => this.#track(made, id),
      });
      this.#track(session, id);
      return session;
    };
    let session;
    try {
      session = await begin();
    } catch (error) {
      // The file was believed to be there and is not: pushed, and once more.
      if (!error?.missing || !this.pushes.delete(id)) throw error;
      session = await begin();
    }
    // Stopped, reset or closed while it started.
    if (this.closed || options.signal.aborted || !this.#runs(id)) {
      session.end("device");
      // The caller's own abort keeps its name (#start tells the two apart).
      throw deviceError(
        options.signal.aborted ? "DEVICE_ADB_CANCELLED" : "DEVICE_HELPER_FAILED",
      );
    }
    this.sessions.add(session);
    session.over.then(() => this.sessions.delete(session));
    return session;
  }
  /**
   * Opens the video session of device `id`, beside its queue: `onVideo(event)` and
   * `onEnd(reason)` as startScrcpy takes them. `onUp(session)` hears of the
   * session once it is up and registered here (`video(id)` answers it), and only
   * then is its video told to `onVideo`, from the first event on: the server sends
   * video before the session is up, and nobody gets a packet of a session that
   * does not count yet. Resolves the session; rejects when
   * the device has one already, does not run, or the server does not come up
   * (DEVICE_HELPER_FAILED, DEVICE_HELPER_TIMEOUT), and with DEVICE_HELPER_FAILED
   * and `cancelled: true` when closeVideo() was called meanwhile.
   */
  async openVideo(id, { onVideo, onEnd, onUp } = {}) {
    const cancelled = () => deviceError("DEVICE_HELPER_FAILED", { cancelled: true });
    const turn = this.turns.get(id) ?? 0;
    // A session that was closed and is still on its way out (it was starting, or a
    // typing call uses its control socket) is waited for, unless this open is
    // taken back meanwhile.
    for (let earlier; (earlier = this.videos.get(id)) && !earlier.wanted;) {
      await earlier.gone;
      if (this.closed || (this.turns.get(id) ?? 0) !== turn) throw cancelled();
    }
    const transport = this.devices.transport(id);
    if (!transport || this.videos.has(id)) throw deviceError("DEVICE_HELPER_FAILED");
    const entry = {
      session: null,
      wanted: true,
      borrowed: 0,
      stop: new AbortController(),
    };
    entry.gone = new Promise((resolve) => (entry.left = resolve));
    const forget = () => {
      if (this.videos.get(id) === entry) this.videos.delete(id);
      entry.left();
    };
    this.videos.set(id, entry);
    let session;
    try {
      session = await this.#start(id, transport, {
        video: true,
        hold: true,
        signal: entry.stop.signal,
        onVideo,
        onEnd: (reason) => {
          forget();
          onEnd?.(reason);
        },
      });
    } catch (error) {
      forget();
      throw entry.wanted ? error : cancelled();
    }
    // Closed in the moment it came up.
    if (!entry.wanted) {
      session.end("closed");
      forget();
      throw cancelled();
    }
    entry.session = session;
    onUp?.(session);
    session.deliver?.();
    return session;
  }
  /** The video session of device `id` that is up, or null. */
  video(id) {
    const session = this.videos.get(id)?.session;
    return session && !session.ended ? session : null;
  }
  /**
   * Takes back every openVideo() of device `id` so far: the session that is up
   * ends once no typing call uses its control socket any more, a start under way is
   * aborted, and an open that waits for either rejects.
   */
  closeVideo(id) {
    this.turns.set(id, (this.turns.get(id) ?? 0) + 1);
    const entry = this.videos.get(id);
    if (!entry) return;
    entry.wanted = false;
    if (!entry.session) entry.stop.abort();
    else if (!entry.borrowed) entry.session.end("closed");
  }
  /**
   * A control socket to device `id` for one call on its queue (`transport` and
   * `signal` are that call's, DeviceService#call): `{ session, release() }`. The
   * running video session is used when there is one and kept until `release()`;
   * otherwise a control-only server is started, which `release()` ends.
   */
  async borrow(id, transport, signal) {
    const entry = this.videos.get(id);
    if (entry?.session && !entry.session.ended && entry.wanted) {
      entry.borrowed++;
      let held = true;
      return {
        session: entry.session,
        release: () => {
          if (!held) return;
          held = false;
          entry.borrowed--;
          if (!entry.wanted && !entry.borrowed) entry.session.end("closed");
        },
      };
    }
    const session = await this.#start(id, transport, { video: false, signal });
    return { session, release: () => session.end("closed") };
  }
  /**
   * Ends every session for a shutdown, those that still start as well, and
   * resolves when their children are gone.
   */
  async close() {
    this.closed = true;
    this.unwatch();
    this.unremoved();
    const starts = [...this.starts];
    for (const starting of starts) starting.stop.abort();
    for (const session of [...this.children]) session.end("shutdown");
    await Promise.all(starts.map((starting) => starting.done));
    const children = [...this.children];
    for (const session of children) session.end("shutdown");
    for (const entry of this.videos.values()) entry.left();
    this.videos.clear();
    this.turns.clear();
    this.pushes.clear();
    await Promise.all(children.map((session) => session.exited));
  }
}
