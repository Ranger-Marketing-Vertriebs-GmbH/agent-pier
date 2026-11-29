import { deviceError } from "./device-source.js";
import { startScrcpy } from "./scrcpy-session.js";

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
 * The server file is pushed to a device once per run of it (a reset wipes the
 * device, and a stop is a new run for this purpose); a start that finds no file
 * there pushes it and tries once more. With the push, Android's note about a pasted
 * clipboard is turned off, for a device that was created before its first boot did
 * that (emulator-source.js).
 *
 * Every session ends when its device no longer runs or is being reset or deleted
 * (the service's change is heard here, beside the session's own end when the
 * device's adb connection goes), when the device is removed, and at close().
 */
// As a device's first boot sets it (emulator-source.js).
const quietPaste = "settings put secure clipboard_show_access_notifications 0";

export class DeviceScrcpy {
  /**
   * `devices` is the DeviceService; `sdk` its AndroidSdk (`scrcpyServer()`); `start`
   * is startScrcpy and `options` what it takes besides (`timeoutMs`, `retryMs`,
   * `killMs`), replaced in tests.
   */
  constructor({ devices, sdk = devices.sdk, start = startScrcpy, options = {} }) {
    Object.assign(this, { devices, sdk, start, options });
    // Device id -> `{ session, wanted, borrowed }` of its video session.
    this.videos = new Map();
    // Every session that is up or starting, to end them all at close().
    this.sessions = new Set();
    // The devices whose current run has the server file.
    this.pushed = new Set();
    this.closed = false;
    this.unwatch = devices.onChanged(() => this.#follow());
    this.unremoved = devices.onRemoved((id) => this.#drop(id));
  }
  /** The installed server file, `{ file, version }`, or null (AndroidSdk#scrcpyServer). */
  server() {
    return this.sdk?.scrcpyServer?.() ?? null;
  }
  /** Whether device `id` can have a video session now: the file is installed and it runs. */
  available(id) {
    return !this.closed && !!this.server() && !!this.devices.transport(id);
  }
  #runs(id) {
    const status = this.devices.status(id);
    return status?.state === "running" && !status.operation;
  }
  #drop(id) {
    this.pushed.delete(id);
    this.videos.get(id)?.session?.end("device");
    for (const session of this.sessions)
      if (session.deviceId === id) session.end("device");
  }
  // The devices changed: what no longer runs has no session and no file.
  #follow() {
    for (const id of new Set([...this.pushed, ...this.videos.keys()]))
      if (!this.#runs(id)) this.#drop(id);
    for (const session of this.sessions)
      if (session.deviceId && !this.#runs(session.deviceId)) session.end("device");
  }
  async #start(id, transport, options) {
    const server = this.server();
    if (this.closed || !server) throw deviceError("DEVICE_HELPER_FAILED");
    const begin = async () => {
      const pushed = this.pushed.has(id);
      if (!pushed)
        await transport
          .exec(["shell", quietPaste], { timeoutMs: 5000, signal: options.signal })
          .catch(() => {});
      const session = await this.start({
        transport,
        file: server.file,
        pushed,
        ...this.options,
        ...options,
      });
      session.deviceId = id;
      return session;
    };
    let session;
    try {
      session = await begin();
    } catch (error) {
      // The file was believed to be there and is not: pushed, and once more.
      if (!error?.missing || !this.pushed.delete(id)) throw error;
      session = await begin();
    }
    // Stopped, reset or closed while it started.
    if (this.closed || !this.#runs(id)) {
      session.end("device");
      throw deviceError("DEVICE_HELPER_FAILED");
    }
    this.pushed.add(id);
    this.sessions.add(session);
    session.over.then(() => this.sessions.delete(session));
    return session;
  }
  /**
   * Opens the video session of device `id`, beside its queue: `onVideo(event)` and
   * `onEnd(reason)` as startScrcpy takes them. Resolves the session; rejects when
   * the device has one already, does not run, or the server does not come up
   * (DEVICE_HELPER_FAILED, DEVICE_HELPER_TIMEOUT).
   */
  async openVideo(id, { onVideo, onEnd } = {}) {
    // A session that was closed and is still on its way out (it was starting, or a
    // typing call uses its control socket) is waited for.
    const earlier = this.videos.get(id);
    if (earlier && !earlier.wanted) await earlier.gone;
    const transport = this.devices.transport(id);
    if (!transport || this.videos.has(id)) throw deviceError("DEVICE_HELPER_FAILED");
    const entry = { session: null, wanted: true, borrowed: 0 };
    entry.gone = new Promise((resolve) => (entry.left = resolve));
    const forget = () => {
      if (this.videos.get(id) === entry) this.videos.delete(id);
      entry.left();
    };
    this.videos.set(id, entry);
    try {
      entry.session = await this.#start(id, transport, {
        video: true,
        onVideo,
        onEnd: (reason) => {
          forget();
          onEnd?.(reason);
        },
      });
    } catch (error) {
      forget();
      throw error;
    }
    // Closed while it started.
    if (!entry.wanted) entry.session.end("closed");
    return entry.session;
  }
  /** The video session of device `id` that is up, or null. */
  video(id) {
    const session = this.videos.get(id)?.session;
    return session && !session.ended ? session : null;
  }
  /**
   * Ends the video session of device `id`, once no typing call uses its control
   * socket any more.
   */
  closeVideo(id) {
    const entry = this.videos.get(id);
    if (!entry) return;
    entry.wanted = false;
    if (!entry.borrowed) entry.session?.end("closed");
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
  /** Ends every session for a shutdown and resolves when their children are gone. */
  async close() {
    this.closed = true;
    this.unwatch();
    this.unremoved();
    const sessions = [...this.sessions];
    for (const session of sessions) session.end("shutdown");
    for (const entry of this.videos.values()) entry.left();
    this.videos.clear();
    this.pushed.clear();
    await Promise.all(sessions.map((session) => session.exited));
  }
}
