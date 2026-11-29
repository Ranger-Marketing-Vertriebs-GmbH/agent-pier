import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { open as openZip } from "yauzl";

/*
 * Unpacks a pinned zip archive (Google's platform-tools) on a device bridge
 * computer into `dest` (made when missing). The archive's SHA-256 was checked
 * before, so these checks are defence in depth only: every entry lies below
 * `top/`, no name is absolute or has `.` or `..`, there are no links (Google's
 * archives have none), and the archive has at most `maxFiles` entries and
 * `maxBytes` expanded. Executable bits are kept (0755), everything else is 0644.
 * Rejects with `{ code: "ARCHIVE_INVALID" }`.
 */
const invalid = () =>
  Object.assign(new Error("The archive is not as expected."), {
    code: "ARCHIVE_INVALID",
  });

function entryPath(name, top) {
  if (name.includes("\\") || name.startsWith("/") || name.includes("\0")) return null;
  const parts = name.split("/").filter(Boolean);
  if (parts[0] !== top || parts.includes("..") || parts.includes(".")) return null;
  return parts.join("/");
}

export function extractZip(file, dest, { top, maxFiles = 1000, maxBytes = 2 ** 30 }) {
  return new Promise((resolve, reject) => {
    openZip(
      file,
      { lazyEntries: true, strictFileNames: true, validateEntrySizes: true },
      (error, zip) => {
        if (error) return reject(invalid());
        let count = 0;
        let bytes = 0;
        let failed = false;
        const fail = (cause) => {
          if (failed) return;
          failed = true;
          zip.close();
          reject(["ENOSPC", "EDQUOT"].includes(cause?.code) ? cause : invalid());
        };
        zip.on("error", fail);
        zip.on("end", () => !failed && resolve());
        zip.on("entry", (entry) => {
          const relative = entryPath(entry.fileName, top);
          const mode = (entry.externalFileAttributes >>> 16) & 0o177777;
          bytes += entry.uncompressedSize;
          if (!relative || ++count > maxFiles || bytes > maxBytes) return fail();
          if ((mode & 0o170000) === 0o120000) return fail();
          const target = path.join(dest, relative);
          try {
            if (entry.fileName.endsWith("/")) {
              fs.mkdirSync(target, { recursive: true, mode: 0o755 });
              return zip.readEntry();
            }
            fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
          } catch (cause) {
            return fail(cause);
          }
          zip.openReadStream(entry, async (streamError, stream) => {
            if (streamError) return fail(streamError);
            try {
              await pipeline(
                stream,
                fs.createWriteStream(target, {
                  flags: "wx",
                  mode: mode & 0o111 ? 0o755 : 0o644,
                }),
              );
              zip.readEntry();
            } catch (cause) {
              fail(cause);
            }
          });
        });
        try {
          fs.mkdirSync(dest, { recursive: true, mode: 0o755 });
        } catch (cause) {
          return fail(cause);
        }
        zip.readEntry();
      },
    );
  });
}
