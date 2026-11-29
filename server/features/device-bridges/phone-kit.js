import fs from "node:fs";
import path from "node:path";
import { readJSON, writePrivate } from "../../lib/storage.js";
import { androidManifest } from "../devices/android-manifest.js";
import { downloadResumed } from "../tools/pinned-download.js";

/*
 * The phone kit: scrcpy's server for the phones of device bridges, without the
 * emulator SDK. The owner's video of a phone and typing beyond ASCII run scrcpy's
 * server on the phone (scrcpy-session.js), and the SDK's copy exists only where
 * emulators are installed (a Linux host without KVM never has one). So AgentPier
 * fetches the pinned file alone (android-manifest.js `scrcpy`: URL, size, SHA-256
 * and its two hosts; Apache-2.0, no Google terms) into
 * `<data>/devices/bridges/scrcpy-server`, with `scrcpy-server.json` `{ version,
 * sha256 }` beside it.
 *
 * `ensure()` is called at the first pairing and at server start while a bridge is
 * paired; it never throws. `status()` is `{ state: "absent" | "downloading" |
 * "ready" | "failed", failure? }`, `failure` `{ code: "DEVICE_BRIDGE_KIT_FAILED",
 * at }`, shown in the topic `devices.bridges`; the next `ensure()` tries again.
 */
export class PhoneKit {
  constructor({
    dataDir,
    manifest = androidManifest,
    fetchImpl = fetch,
    changed = () => {},
    now = Date.now,
    log = (line) => console.error(line),
  }) {
    Object.assign(this, { manifest, fetchImpl, changed, now, log });
    this.folder = path.join(dataDir, "devices", "bridges");
    this.file = path.join(this.folder, "scrcpy-server");
    this.receiptFile = path.join(this.folder, "scrcpy-server.json");
    this.running = null;
    this.failure = null;
  }

  // The pinned file of the manifest: the same on every host.
  #pinned() {
    const { scrcpy } = this.manifest;
    const archive = scrcpy && Object.values(scrcpy.archives ?? {})[0];
    return archive ? { ...archive, version: scrcpy.version, hosts: scrcpy.hosts } : null;
  }

  #ready() {
    const pinned = this.#pinned();
    if (!pinned) return false;
    let receipt = null;
    try {
      receipt = readJSON(this.receiptFile, null);
    } catch {}
    return (
      receipt?.version === pinned.version &&
      receipt.sha256 === pinned.sha256 &&
      fs.existsSync(this.file)
    );
  }

  /** `{ file, version }` of the pinned server once it is here, else null. */
  scrcpyServer() {
    return this.#ready() ? { file: this.file, version: this.#pinned().version } : null;
  }

  status() {
    if (this.running) return { state: "downloading" };
    if (this.#ready()) return { state: "ready" };
    if (this.failure) return { state: "failed", failure: { ...this.failure } };
    return { state: "absent" };
  }

  /** Fetches the pinned server unless it is here; resolves when done. Never rejects. */
  ensure() {
    if (this.running) return this.running;
    const pinned = this.#pinned();
    if (!pinned || this.#ready()) return Promise.resolve();
    this.running = (async () => {
      this.changed();
      try {
        fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 });
        await downloadResumed({
          url: pinned.url,
          file: this.file,
          size: pinned.size,
          sha256: pinned.sha256,
          fetchImpl: this.fetchImpl,
          prefix: "DEVICE_BRIDGE_KIT",
          hosts: pinned.hosts,
        });
        fs.chmodSync(this.file, 0o600);
        writePrivate(this.receiptFile, {
          version: pinned.version,
          sha256: pinned.sha256,
        });
        this.failure = null;
      } catch (error) {
        this.log(
          `AgentPier could not fetch scrcpy's server for phones: ${error?.code || "error"}`,
        );
        this.failure = { code: "DEVICE_BRIDGE_KIT_FAILED", at: this.now() };
      } finally {
        this.running = null;
        this.changed();
      }
    })();
    return this.running;
  }
}
