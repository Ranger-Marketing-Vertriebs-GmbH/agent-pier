import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { open as openZip } from "yauzl";

/*
 * Unpacks a pinned zip archive (Google's platform-tools) on a device bridge
 * computer. The archive was checked against its SHA-256 before, so this only keeps
 * a damaged or unexpected one from writing outside `dest`: every entry lies below
 * `top/`, no name has `..` or is absolute, a link points inside `top`, and the
 * archive has at most `maxFiles` entries and `maxBytes` expanded. Executable bits
 * are kept (0755), everything else is 0644. Rejects with `{ code:
 * "ARCHIVE_INVALID" }`.
 */
const invalid = () =>
  Object.assign(new Error("The archive is not as expected."), {
    code: "ARCHIVE_INVALID",
  });

// `relative` and every folder above it, shortest first.
const prefixes = (relative) =>
  relative.split("/").map((_, index, parts) => parts.slice(0, index + 1).join("/"));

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
        // The links unpacked so far, by their path below `dest`.
        const links = new Set();
        let real;
        try {
          fs.mkdirSync(dest, { recursive: true, mode: 0o755 });
          real = fs.realpathSync(dest);
        } catch {
          return reject(invalid());
        }
        const inside = (folder) => {
          const resolved = fs.realpathSync(folder);
          return resolved === real || resolved.startsWith(`${real}${path.sep}`);
        };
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
          const kind = mode & 0o170000;
          bytes += entry.uncompressedSize;
          if (!relative || ++count > maxFiles || bytes > maxBytes) return fail();
          if (prefixes(relative).some((prefix) => links.has(prefix))) return fail();
          const target = path.join(dest, relative);
          if (entry.fileName.endsWith("/")) {
            fs.mkdirSync(target, { recursive: true, mode: 0o755 });
            return zip.readEntry();
          }
          fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
          if (!inside(path.dirname(target))) return fail();
          zip.openReadStream(entry, async (streamError, stream) => {
            if (streamError) return fail(streamError);
            try {
              if (kind === 0o120000) {
                const chunks = [];
                for await (const chunk of stream) chunks.push(chunk);
                const link = Buffer.concat(chunks).toString();
                const resolved = path.posix.normalize(
                  path.posix.join(path.posix.dirname(relative), link),
                );
                if (
                  link.startsWith("/") ||
                  !(resolved === top || resolved.startsWith(`${top}/`)) ||
                  // Lexically inside, but through a link it may lead anywhere.
                  link
                    .split("/")
                    .reduce(
                      (walked, part) => [
                        ...walked,
                        path.posix.normalize(path.posix.join(walked.at(-1), part)),
                      ],
                      [path.posix.dirname(relative)],
                    )
                    .some((step) => links.has(step))
                )
                  return fail();
                fs.symlinkSync(link, target);
                links.add(relative);
              } else {
                await pipeline(
                  stream,
                  fs.createWriteStream(target, {
                    flags: "wx",
                    mode: mode & 0o111 ? 0o755 : 0o644,
                  }),
                );
              }
              zip.readEntry();
            } catch (cause) {
              fail(cause);
            }
          });
        });
        zip.readEntry();
      },
    );
  });
}
