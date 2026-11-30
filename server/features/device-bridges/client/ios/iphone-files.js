import fs from "node:fs";
import path from "node:path";
import { bridgeError } from "../../protocol/frames.js";
import { missingPath } from "./devicectl.js";
import { openInContainer } from "./ios-guards.js";

/*
 * The files of an iPhone app's data container, for iphone-ops.js: `push` and
 * `pull` through `devicectl device copy to|from --domain-type appDataContainer`.
 *
 * - The phone opens the containers of development-signed apps only: a refusal for
 *   an installed App Store app is DEVICE_APP_CONTAINER_UNAVAILABLE, for an app it
 *   does not have DEVICE_APP_NOT_INSTALLED (devicectl's errors do not tell them
 *   apart; `device info apps` does). Only devicectl's own missing-path error
 *   (devicectl.js missingPath) is DEVICE_FILE_NOT_FOUND; a timeout or any other
 *   failure stays DEVICE_IPHONE_FAILED.
 * - A pull lists the file's folder first (`device info files --subdirectory`) and
 *   refuses a folder, a link, a file over maxBytes and one the disk has no room for
 *   before it copies; the copy arrives in a run folder of its own and is opened
 *   with O_NOFOLLOW (a link is refused) before it is sent, the folder removed.
 */
const COPY_TO_TIMEOUT_S = 150;
const COPY_FROM_TIMEOUT_S = 120;
// Room a copy onto the Mac (or an install) leaves on the disk.
export const INSTALL_RESERVE_BYTES = 1 << 30;
const quiet = (stream) => stream.on("error", () => {});

/**
 * `json` is devicectl.js's, `appOf(udid, bundleId)` the app as the phone lists it,
 * `lookAgain()` has the tracker read again, `folder()` makes a run folder of its
 * own, `freeBytes(dir)` the room on its disk.
 */
export function iphoneFiles({
  json,
  appOf,
  lookAgain,
  cache,
  runDir,
  folder,
  freeBytes,
}) {
  // What a failed container copy means, from what the phone has.
  async function containerFailure(error, udid, bundleId, { reading = false } = {}) {
    lookAgain();
    if (error?.code !== "DEVICE_IPHONE_FAILED") return error;
    let app;
    try {
      app = await appOf(udid, bundleId);
    } catch {
      return error;
    }
    if (!app) return bridgeError("DEVICE_APP_NOT_INSTALLED");
    if (app.builtByDeveloper !== true)
      return bridgeError("DEVICE_APP_CONTAINER_UNAVAILABLE");
    return reading && missingPath(error) ? bridgeError("DEVICE_FILE_NOT_FOUND") : error;
  }

  // The size of file `devicePath` in the data container of `bundleId`, from a
  // listing of its folder; DEVICE_FILE_NOT_FOUND for none or a folder,
  // DEVICE_CONTAINER_PATH_INVALID for a link.
  async function entrySize(udid, bundleId, devicePath) {
    const parent = path.posix.dirname(devicePath);
    const name = path.posix.basename(devicePath);
    let listed;
    try {
      listed = await json([
        "device",
        "info",
        "files",
        "-d",
        udid,
        "--domain-type",
        "appDataContainer",
        "--domain-identifier",
        bundleId,
        ...(parent === "." ? [] : ["--subdirectory", parent]),
      ]);
    } catch (error) {
      throw await containerFailure(error, udid, bundleId, { reading: true });
    }
    // Its path is the container's or the folder's, depending on devicectl.
    const entry = (Array.isArray(listed?.files) ? listed.files : []).find(
      (file) => file?.relativePath === devicePath || file?.relativePath === name,
    );
    if (!entry || entry.resources?.isDirectory !== false)
      throw bridgeError("DEVICE_FILE_NOT_FOUND");
    if (entry.resources?.isSymbolicLink !== false)
      throw bridgeError("DEVICE_CONTAINER_PATH_INVALID");
    const size = entry.metadata?.size;
    return Number.isSafeInteger(size) && size >= 0 ? size : 0;
  }

  return {
    async push({ udid, bundleId, path: devicePath, blob }) {
      if (!cache?.has(blob)) throw bridgeError("DEVICE_BRIDGE_BLOB_MISSING");
      const source = cache.path(blob);
      try {
        await json(
          [
            "device",
            "copy",
            "to",
            "-d",
            udid,
            "--domain-type",
            "appDataContainer",
            "--domain-identifier",
            bundleId,
            "--source",
            source,
            "--destination",
            devicePath,
          ],
          { timeoutS: COPY_TO_TIMEOUT_S },
        );
      } catch (error) {
        throw await containerFailure(error, udid, bundleId);
      }
      return { bytes: fs.statSync(source).size };
    },

    /** `pull { bundleId, path, maxBytes }`: the file's bytes on stream 0. */
    pull(channel, { udid, bundleId, path: devicePath, maxBytes }) {
      const out = channel.stream(0);
      quiet(out);
      (async () => {
        // Looked at in its folder first: a folder, a link or a file over maxBytes is
        // refused before anything is copied, and so is a copy the disk has no room for.
        const size = await entrySize(udid, bundleId, devicePath);
        if (size > maxBytes) throw bridgeError("DEVICE_FILE_TOO_LARGE");
        fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
        if (freeBytes(runDir) < INSTALL_RESERVE_BYTES + size)
          throw bridgeError("DEVICE_BRIDGE_DISK_FULL");
        const dir = folder();
        let opened;
        try {
          try {
            await json(
              [
                "device",
                "copy",
                "from",
                "-d",
                udid,
                "--domain-type",
                "appDataContainer",
                "--domain-identifier",
                bundleId,
                "--source",
                devicePath,
                "--destination",
                path.join(dir, "pulled"),
              ],
              { timeoutS: COPY_FROM_TIMEOUT_S },
            );
          } catch (error) {
            throw await containerFailure(error, udid, bundleId, { reading: true });
          }
          opened = openInContainer(dir, "pulled");
        } finally {
          // An open file stays readable.
          fs.rmSync(dir, { recursive: true, force: true });
        }
        if (opened.size > maxBytes) {
          fs.closeSync(opened.fd);
          throw bridgeError("DEVICE_FILE_TOO_LARGE");
        }
        return opened.fd;
      })().then(
        (fd) => {
          if (channel.done) return fs.closeSync(fd);
          const input = fs.createReadStream(null, { fd });
          let bytes = 0;
          input.on("data", (chunk) => {
            bytes += chunk.length;
            if (bytes > maxBytes) {
              input.destroy();
              channel.close("DEVICE_FILE_TOO_LARGE");
            }
          });
          channel.closed.then(() => input.destroy());
          input.pipe(out);
          input.once("error", () => channel.close("DEVICE_IPHONE_FAILED"));
          input.once("end", () => channel.exitWith({ code: 0 }).catch(() => {}));
        },
        (error) => {
          if (!channel.done) channel.close(error?.code ?? "DEVICE_IPHONE_FAILED");
        },
      );
    },
  };
}
