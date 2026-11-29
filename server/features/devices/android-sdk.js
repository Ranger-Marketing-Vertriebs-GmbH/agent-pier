import fs from "node:fs";
import { run as runTool } from "../tools/tool-run.js";
import {
  androidManifest,
  androidPlatform,
  diskBytes,
  downloadBytes,
  downloadSources,
  licencesFor,
} from "./android-manifest.js";
import {
  ensureSdk,
  installedSdk,
  outdatedSdk,
  pruneImages,
  removeSdk,
  sweepSdk,
} from "./android-sdk-install.js";
import { hostProblem } from "./device-availability.js";
import { devicePaths } from "./device-paths.js";
import { readDeviceSettings, writeDeviceSettings } from "./device-settings.js";

/*
 * The installation of the Android SDK components as the owner sees it: one job at a
 * time (install, update or remove) with its own state and failure codes, in the
 * style of the semantic memory switch rather than the shared tool installer, because
 * the download is large, resumable and shows its progress.
 *
 * What is installed is read from the receipts on disk (android-sdk-install.js); the
 * request, the accepted terms, the last failure and a marker for the running
 * operation live in `devices/settings.json` (device-settings.js). A marker left by a
 * process that ended is an interrupted installation (`recover`).
 *
 * The owner accepts the components' terms once, with the pinned versions recorded
 * per component. A later release that pins other versions of those components
 * updates without asking again (`resume`, at server start): emulator and platform
 * tools in place, a new image beside the old one, which stays while a device record
 * names it (`imagesInUse`). Such an update runs only while no device runs (`inUse`).
 *
 * A component the recorded acceptance does not name is never fetched by a start:
 * scrcpy's server, added to the pin later, is another party's file from another
 * host under another licence. An existing installation gets it when the owner
 * updates (`install`, whose dialog lists the licences) or runs the installer option
 * again (device-provisioning.js prints them); until then devices work without it.
 * An update that only brings scrcpy's server replaces neither the emulator nor adb
 * and runs beside running devices, which use the new file from their next helper
 * start (device-scrcpy.js pushes it again).
 */
// Replaced under a running device without harm: one file that is copied to a device.
const beside = ["scrcpy"];
const failure = (code, status = 409, detail) =>
  Object.assign(Error(code), { code, status, ...(detail && { detail }) });
const diskFull = (error) => ["ENOSPC", "EDQUOT"].includes(error?.code);

export class AndroidSdk {
  /**
   * - `changed()`: the status changed (the live topic is signalled).
   * - `inUse()`: a device runs, starts or stops; `imagesInUse()`: the image ids the
   *   device records name.
   * - `problem()`: why this host cannot run devices (hostProblem), `fetchImpl`, `run`
   *   and `now`; tests replace them.
   */
  constructor({
    dataDir,
    manifest = androidManifest,
    host = { platform: process.platform, arch: process.arch },
    changed = () => {},
    inUse = () => false,
    imagesInUse = () => [],
    problem = () => hostProblem({ ...host, manifest }),
    fetchImpl = fetch,
    run = runTool,
    now = Date.now,
  }) {
    Object.assign(this, { dataDir, manifest, host, inUse, imagesInUse, problem });
    Object.assign(this, { fetchImpl, run, now, notify: changed });
    this.key = androidPlatform(host.platform, host.arch);
    this.paths = devicePaths(dataDir, manifest, host);
    // The running job: `{ kind, phase, progress, updating, controller, promise }`.
    this.operation = null;
    this.closed = false;
  }
  settings() {
    return readDeviceSettings(this.dataDir);
  }
  save(patch) {
    return writeDeviceSettings(this.dataDir, patch);
  }
  // Writes what a job begins with, before anything in memory says that it runs. A
  // write that fails (a full disk) begins nothing: it is the job's failure, recorded
  // when the disk takes that much, and the next attempt is free to run.
  #open(patch) {
    try {
      this.save(patch);
    } catch (error) {
      const code = diskFull(error) ? "DEVICES_DISK_SPACE" : "DEVICES_INSTALL_FAILED";
      try {
        this.save({ failure: { code, at: this.now() } });
      } catch {
        // Not even that fits; the refusal below still says it.
      }
      this.notify();
      throw failure(code);
    }
  }
  installed() {
    return installedSdk(this.paths, this.manifest, this.key);
  }
  // The components that are not the pinned ones, by name.
  outdated() {
    return outdatedSdk(this.paths, this.manifest, this.key);
  }
  /**
   * scrcpy's server as installed, `{ file, version }`, or null: not installed (an
   * installation of an earlier AgentPier version until its update), or another
   * version than the pinned one, whose protocol this AgentPier does not speak. Then
   * a device's view shows pictures and typing takes ASCII only.
   */
  scrcpyServer() {
    const pinned = this.manifest.scrcpy?.version;
    if (!pinned || this.operation?.kind === "remove") return null;
    return this.installed().scrcpy === pinned
      ? { file: this.paths.scrcpyServer, version: pinned }
      : null;
  }
  // Emulator, platform tools and an image are there, whatever their versions.
  usable(installed = this.installed()) {
    return !!(installed.emulator && installed.platformTools && installed.images.length);
  }
  /**
   * What the previous AgentPier process did not finish: an installation becomes the
   * failure DEVICES_INTERRUPTED (its partial downloads stay, so the owner's next
   * attempt continues them), a removal is completed.
   */
  recover() {
    const { operation } = this.settings();
    if (this.operation || !operation) return;
    sweepSdk(this.paths);
    if (operation.kind === "remove") {
      for (const directory of [this.paths.sdk, this.paths.downloads, this.paths.home])
        fs.rmSync(directory, { recursive: true, force: true });
      this.save({ operation: null, requested: false, terms: null, failure: null });
    } else
      this.save({
        operation: null,
        failure: { code: "DEVICES_INTERRUPTED", at: this.now() },
      });
    this.notify();
  }
  /** Null, a host code, or DEVICES_NOT_INSTALLED: why no device can run now. */
  available() {
    const reason = this.problem();
    if (reason) return reason;
    return this.operation?.kind !== "remove" && this.usable()
      ? null
      : "DEVICES_NOT_INSTALLED";
  }
  status() {
    const { manifest, key, operation } = this;
    const settings = this.settings();
    const installed = this.installed();
    const reason = this.problem();
    const any = !!(
      installed.emulator ||
      installed.platformTools ||
      installed.images.length
    );
    const state = operation
      ? operation.phase
      : this.usable(installed)
        ? "installed"
        : settings.failure
          ? "failed"
          : "absent";
    return {
      available: !reason,
      reason,
      state,
      updating: !!operation?.updating,
      progress: operation?.progress ?? null,
      failure: settings.failure,
      requested: settings.requested,
      terms: {
        accepted: !!settings.terms,
        acceptedAt: settings.terms?.acceptedAt ?? null,
        by: settings.terms?.by ?? null,
      },
      pinned: {
        emulator: manifest.emulator.version,
        platformTools: manifest.platformTools.version,
        scrcpy: manifest.scrcpy?.version ?? null,
        image: {
          id: manifest.image.id,
          api: manifest.image.api,
          tag: manifest.image.tag,
          abi: manifest.image.archives[key]?.abi ?? null,
        },
        downloadBytes: downloadBytes(manifest, key),
        diskBytes: diskBytes(manifest, key),
      },
      installed: any
        ? {
            emulator: installed.emulator,
            platformTools: installed.platformTools,
            scrcpy: installed.scrcpy,
            images: installed.images,
          }
        : null,
      sources: downloadSources(manifest),
      licences: licencesFor(manifest, key),
    };
  }
  /**
   * Starts installing the pinned components (or updating installed ones) and answers
   * status() at once; the work continues in the background and reports through
   * `changed()`. Throws a host code, DEVICES_TERMS_REQUIRED (400) unless
   * `acceptTerms` is true, DEVICES_OPERATION_RUNNING, DEVICES_IN_USE when an update
   * would replace the emulator, adb or the image while a device runs, or DEVICES_DISK_SPACE or
   * DEVICES_INSTALL_FAILED when the settings cannot be written (no job runs then).
   */
  install({ acceptTerms, by = "owner" } = {}) {
    const reason = this.problem();
    if (reason) throw failure(reason);
    if (acceptTerms !== true) throw failure("DEVICES_TERMS_REQUIRED", 400);
    if (this.operation || this.closed) throw failure("DEVICES_OPERATION_RUNNING");
    const terms = {
      acceptedAt: this.now(),
      by,
      versions: {
        emulator: this.manifest.emulator.version,
        platformTools: this.manifest.platformTools.version,
        image: this.manifest.image.id,
        ...(this.manifest.scrcpy && { scrcpy: this.manifest.scrcpy.version }),
      },
    };
    const installed = this.installed();
    if (installed.current) {
      this.#open({ requested: true, terms, failure: null });
      this.notify();
      return this.status();
    }
    if (this.#blocked(this.outdated())) throw failure("DEVICES_IN_USE");
    this.#open({ requested: true, terms });
    return this.begin();
  }
  // A device runs, and installing `components` would replace what it runs on.
  #blocked(components) {
    return components.some((name) => !beside.includes(name)) && this.inUse();
  }
  // The background installation of every component but `without`; the caller made
  // sure nothing else runs.
  begin({ without = [] } = {}) {
    const controller = new AbortController();
    const operation = {
      kind: "install",
      phase: "downloading",
      progress: null,
      updating: this.usable(),
      controller,
      shutdown: false,
    };
    this.#open({ failure: null, operation: { kind: "install", startedAt: this.now() } });
    this.operation = operation;
    let step = "";
    const onProgress = ({ component, phase, received, total }) => {
      operation.phase = phase;
      operation.progress = { component, received, total };
      // The topic is signalled per component, phase and percent, not per chunk.
      const next = `${component} ${phase} ${Math.floor((received * 100) / (total || 1))}`;
      if (next === step) return;
      step = next;
      this.notify();
    };
    operation.promise = ensureSdk({
      paths: this.paths,
      manifest: this.manifest,
      key: this.key,
      fetchImpl: this.fetchImpl,
      run: this.run,
      signal: controller.signal,
      onProgress,
      keepImages: this.imagesInUse(),
      without,
    })
      .then(
        () => this.save({ operation: null, failure: null }),
        (error) => {
          // A shutdown leaves the request pending: the next start continues it.
          if (operation.shutdown) return this.save({ operation: null });
          // The owner's cancel: no failure, and no request left to resume.
          if (controller.signal.aborted)
            return this.save({ operation: null, requested: false });
          return this.save({
            operation: null,
            failure: {
              code: error.code,
              at: this.now(),
              ...(error.detail && { detail: error.detail }),
            },
          });
        },
      )
      .catch((error) => console.warn("Android SDK installation state:", error.message))
      .finally(() => {
        this.operation = null;
        this.notify();
      });
    this.notify();
    return this.status();
  }
  /** Stops a running installation; partial downloads stay for the next attempt. */
  cancel() {
    if (this.operation?.kind === "install") this.operation.controller.abort();
    return this.status();
  }
  /**
   * Removes the SDK in the background and answers status() at once. Throws
   * DEVICES_OPERATION_RUNNING, DEVICES_IN_USE while a device runs, or
   * DEVICES_DISK_SPACE or DEVICES_INSTALL_FAILED when the settings cannot be written
   * (nothing is removed then). The caller removes the devices first.
   */
  remove() {
    if (this.operation || this.closed) throw failure("DEVICES_OPERATION_RUNNING");
    if (this.inUse()) throw failure("DEVICES_IN_USE");
    const operation = {
      kind: "remove",
      phase: "removing",
      progress: null,
      updating: false,
    };
    this.#open({ operation: { kind: "remove", startedAt: this.now() } });
    this.operation = operation;
    operation.promise = removeSdk(this.paths)
      .then(
        () =>
          this.save({ operation: null, requested: false, terms: null, failure: null }),
        () =>
          this.save({
            operation: null,
            failure: { code: "DEVICES_INSTALL_FAILED", at: this.now() },
          }),
      )
      .catch((error) => console.warn("Android SDK removal state:", error.message))
      .finally(() => {
        this.operation = null;
        this.notify();
      });
    this.notify();
    return this.status();
  }
  /**
   * At server start, after recover(): continues a request that is still pending (the
   * installer option's, or one a shutdown interrupted) and brings an installed SDK
   * to a newer pin, without asking for the terms again. A component the accepted
   * terms do not name is left out (see above). Nothing happens on a host that
   * cannot run devices, without accepted terms, or while a device runs on what
   * would be replaced.
   */
  resume() {
    const settings = this.settings();
    if (this.operation || this.closed || this.problem() || !settings.terms)
      return this.status();
    const installed = this.installed();
    const outdated = this.outdated();
    const without = outdated.filter(
      (name) => !Object.hasOwn(settings.terms.versions, name),
    );
    const due = outdated.filter((name) => !without.includes(name));
    if (!due.length) {
      // An image no device names any more leaves with the next start.
      if (installed.images.includes(this.manifest.image.id))
        pruneImages(this.paths, [this.manifest.image.id, ...this.imagesInUse()]);
      return this.status();
    }
    const behind = this.usable(installed);
    const pending = settings.requested && !settings.failure;
    if ((!behind && !pending) || this.#blocked(due)) return this.status();
    return this.begin({ without });
  }
  /** Stops a running job for a shutdown; an installation continues at the next start. */
  async close() {
    this.closed = true;
    const { operation } = this;
    if (!operation) return;
    if (operation.kind === "install") {
      operation.shutdown = true;
      operation.controller.abort();
    }
    await operation.promise;
  }
}
