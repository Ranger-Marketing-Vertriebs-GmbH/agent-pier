import { bridgeError } from "../protocol/frames.js";
import { BLOB_MAX_BYTES } from "./blob-cache.js";

/*
 * The `upload` channels and `blob.has` requests of a device bridge: the files
 * AgentPier sends ahead of an operation (an APK, an app for a simulator, a file to
 * push) into the blob cache (blob-cache.js). They serve phones and simulators
 * alike, so a Mac without adb still receives apps for its simulators.
 *
 * - `upload { sha256, size }`: the bytes on stream 2, answered `exit { code: 0 }`
 *   once they match. At most two run at once (DEVICE_BRIDGE_BUSY), and never more
 *   bytes at once than the cache holds (DEVICE_BRIDGE_BLOB_TOO_LARGE). A blob that
 *   cannot be kept closes the channel with its code (DEVICE_BRIDGE_BLOB_INVALID,
 *   _DISK_FULL, _BLOB_WRITE_FAILED), which AgentPier names, and is logged with its
 *   cause.
 * - `blob.has { sha256 }` answers `{ has }`.
 */
// Uploads at once per bridge; AgentPier sends at most this many (bridge-adb.js).
export const MAX_UPLOADS = 2;

// Writes to a channel that closed meanwhile fail; nothing more is to be done then.
const quiet = (stream) => stream.on("error", () => {});

export function blobUploads({ cache, log = () => {} }) {
  // Uploads under way, and the bytes they announced.
  let uploads = 0;
  let inFlight = 0;
  return {
    /** Accepts an `upload` channel. */
    open(channel, message) {
      const { sha256, size } = message;
      if (
        typeof sha256 !== "string" ||
        !Number.isSafeInteger(size) ||
        size > BLOB_MAX_BYTES
      )
        throw bridgeError("DEVICE_BRIDGE_BLOB_INVALID");
      if (uploads >= MAX_UPLOADS) throw bridgeError("DEVICE_BRIDGE_BUSY");
      if (inFlight + size > cache.capBytes)
        throw bridgeError("DEVICE_BRIDGE_BLOB_TOO_LARGE");
      uploads++;
      inFlight += size;
      const input = channel.stream(2);
      quiet(input);
      cache
        .write(sha256, size, input)
        .then(
          () => channel.exitWith({ code: 0 }).catch(() => {}),
          (error) => {
            // The channel's own end (the link went) is no failure of the cache.
            if (channel.done) return;
            const code = error?.code?.startsWith?.("DEVICE_BRIDGE_")
              ? error.code
              : "DEVICE_BRIDGE_BLOB_WRITE_FAILED";
            log(
              `Could not keep an uploaded file (${code}${code === error?.code ? "" : `, ${error?.code || error?.name || "error"}`}).`,
            );
            channel.close(code);
          },
        )
        .finally(() => {
          uploads--;
          inFlight -= size;
        });
    },
    /** `blob.has { sha256 }` -> `{ has }`. */
    has: (message) => ({ has: cache.has(message.sha256) }),
  };
}
