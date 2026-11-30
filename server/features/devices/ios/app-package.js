import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import yauzl from "yauzl";
import yazl from "yazl";
import { refusal } from "../device-registry.js";

/*
 * An iOS app as the bridge installs it (client/ios/simulator-ops.js `install`): one
 * zip whose single top folder is `<Name>.app`. It is made, in the action's own
 * private folder, from what a caller names in its area (host-area.js copyTreeIn
 * copied it there first, without links):
 *
 * - an `.app` folder, zipped as `<Name>.app/…`;
 * - a `.zip` with exactly one `.app` folder at its top (a Finder zip's `__MACOSX/`
 *   and `.DS_Store` beside it are left out);
 * - an `.ipa`, whose `Payload/<Name>.app` is taken (its other folders are not).
 *
 * Anything else is DEVICE_APP_INVALID, and so is an archive with a link, an absolute
 * name or `..`, more than APP_LIMITS.entries entries or more than
 * APP_LIMITS.expandedBytes unpacked. Whether the app was built for the simulator is
 * the bridge's question (DEVICE_APP_WRONG_PLATFORM): it reads its Info.plist.
 */
export const APP_LIMITS = Object.freeze({
  entries: 50000,
  expandedBytes: 2 ** 31,
});

const invalid = (detail) => refusal("DEVICE_APP_INVALID", 409, detail ? { detail } : {});
const appName = (name) =>
  typeof name === "string" &&
  /\.app$/i.test(name) &&
  name.length > 4 &&
  !name.includes("/") &&
  name !== "." &&
  name !== "..";

// Writes the zip that `fill(zip)` adds entries to into `file`; resolves its size.
// A fill that fails (a corrupt entry, a name yazl refuses) ends both streams at
// once: yazl would wait for the entry that never ends, and its own error has to be
// heard. The caller's staged folder is removed by its owner (DeviceActions#staged).
async function written(file, fill) {
  const zip = new yazl.ZipFile();
  const output = fs.createWriteStream(file, { mode: 0o600 });
  const closed = once(output, "close").catch(() => {});
  let failure = null;
  const fail = (error) => {
    failure ??= error;
    zip.outputStream.destroy();
    output.destroy();
  };
  zip.on("error", fail);
  output.on("error", fail);
  zip.outputStream.on("error", fail);
  zip.outputStream.pipe(output);
  try {
    await fill(zip);
  } catch (error) {
    fail(error);
  }
  if (!failure) zip.end();
  await closed;
  if (failure) {
    if (failure.code === "DEVICE_APP_INVALID") throw failure;
    // The disk of AgentPier's data folder, not the app.
    if (["ENOSPC", "EDQUOT"].includes(failure.code))
      throw refusal("DEVICE_TRANSFER_UNAVAILABLE", 409, { detail: failure.code });
    throw invalid();
  }
  return fs.statSync(file).size;
}

// Every file and folder below `root`, relative to it, in a stable order.
function* tree(root, relative = "") {
  const names = fs.readdirSync(path.join(root, relative)).sort();
  for (const name of names) {
    const inner = relative ? `${relative}/${name}` : name;
    const stat = fs.lstatSync(path.join(root, inner));
    if (stat.isDirectory()) {
      yield { name: inner, directory: true, stat };
      yield* tree(root, inner);
    } else if (stat.isFile()) yield { name: inner, directory: false, stat };
    // A private copy has nothing else (copyTreeIn refuses it).
    else throw invalid();
  }
}

function zipFolder(source, name, file) {
  return written(file, (zip) => {
    zip.addEmptyDirectory(name);
    let count = 1;
    for (const entry of tree(source)) {
      if (++count > APP_LIMITS.entries) throw invalid();
      const inner = `${name}/${entry.name}`;
      if (entry.directory) zip.addEmptyDirectory(inner);
      else
        zip.addFile(path.join(source, entry.name), inner, {
          mode: entry.stat.mode & 0o111 ? 0o100755 : 0o100644,
        });
    }
  });
}

const openZip = (file) =>
  new Promise((resolve, reject) =>
    yauzl.open(
      file,
      { lazyEntries: true, strictFileNames: true, validateEntrySizes: true },
      (error, zip) => (error ? reject(invalid()) : resolve(zip)),
    ),
  );

// The entries of `file`, one at a time: `each(entry, zip)` may read the entry.
async function entries(file, each) {
  const zip = await openZip(file);
  try {
    await new Promise((resolve, reject) => {
      zip.on("error", () => reject(invalid()));
      zip.on("end", resolve);
      zip.on("entry", (entry) =>
        Promise.resolve()
          .then(() => each(entry, zip))
          .then(() => zip.readEntry(), reject),
      );
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
}

const parts = (name) => {
  if (name.startsWith("/") || name.includes("\\") || name.includes("\0")) throw invalid();
  const list = name.split("/").filter(Boolean);
  if (!list.length || list.some((part) => part === "." || part === "..")) throw invalid();
  return list;
};
const isLink = (entry) => ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000;
const ignored = (list, ipa) =>
  ipa
    ? list[0] !== "Payload" || list.length < 2 || list[1] === ".DS_Store"
    : list[0] === "__MACOSX" || (list.length === 1 && list[0] === ".DS_Store");

// The `.app` an archive holds: the zip's own top folder, or an ipa's Payload/<Name>.app.
async function appIn(file, ipa) {
  const tops = new Set();
  let count = 0;
  let bytes = 0;
  await entries(file, (entry) => {
    const list = parts(entry.fileName);
    if (++count > APP_LIMITS.entries) throw invalid();
    bytes += entry.uncompressedSize;
    if (bytes > APP_LIMITS.expandedBytes) throw invalid();
    if (ignored(list, ipa)) return;
    if (isLink(entry)) throw invalid("a link");
    const inner = ipa ? list.slice(1) : list;
    // A file at the top is no app.
    if (inner.length === 1 && !entry.fileName.endsWith("/")) throw invalid();
    tops.add(inner[0]);
  });
  const [top] = tops;
  if (tops.size !== 1 || !appName(top))
    throw invalid(
      ipa ? "no single Payload/<Name>.app" : "no single <Name>.app at the top",
    );
  return top;
}

function repack(source, ipa, file) {
  return written(file, (zip) =>
    entries(source, async (entry, archive) => {
      const list = parts(entry.fileName);
      if (ignored(list, ipa)) return;
      const name = (ipa ? list.slice(1) : list).join("/");
      if (entry.fileName.endsWith("/")) {
        zip.addEmptyDirectory(name);
        return;
      }
      const mode = (entry.externalFileAttributes >>> 16) & 0o111 ? 0o100755 : 0o100644;
      const stream = await new Promise((resolve, reject) =>
        archive.openReadStream(entry, (error, opened) =>
          error ? reject(invalid()) : resolve(opened),
        ),
      );
      const ended = once(stream, "end");
      zip.addReadStream(stream, name, { mode });
      await ended.catch(() => {
        throw invalid();
      });
    }),
  );
}

/**
 * The zip the bridge installs, made from the private copy `source` (a file, or a
 * folder with `kind: "folder"`) named `name` in the caller's area, inside the
 * private folder `folder`. Resolves `{ zip, name, bytes }` (`name`: the app's
 * `<Name>.app`). Throws DEVICE_APP_INVALID, and DEVICE_FILE_TOO_LARGE (with `limit`)
 * when the zip is larger than `maxBytes`.
 */
export async function appPackage({ source, kind, name }, folder, { maxBytes }) {
  const zip = path.join(folder, "app.zip");
  let app;
  let bytes;
  if (kind === "folder") {
    if (!appName(name)) throw invalid("a folder whose name does not end in .app");
    app = name;
    bytes = await zipFolder(source, name, zip);
  } else if (/\.(zip|ipa)$/i.test(name)) {
    const ipa = /\.ipa$/i.test(name);
    app = await appIn(source, ipa);
    bytes = await repack(source, ipa, zip);
  } else throw invalid("not an .app folder, a .zip or an .ipa");
  if (bytes > maxBytes) throw refusal("DEVICE_FILE_TOO_LARGE", 400, { limit: maxBytes });
  return { zip, name: app, bytes };
}
