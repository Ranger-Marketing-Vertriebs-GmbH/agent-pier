import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yazl from "yazl";
import { extractZip } from "../../server/features/device-bridges/client/zip-extract.js";
import { androidManifest } from "../../server/features/devices/android-manifest.js";

// The bridge's unzip of Google's platform tools (client/zip-extract.js): nothing it
// writes lies outside its folder, links and chains of links included.
function archive(entries) {
  return new Promise((resolve) => {
    const zip = new yazl.ZipFile();
    for (const { name, content = "", link } of entries)
      zip.addBuffer(Buffer.from(link ?? content), name, {
        mode: link ? 0o120777 : 0o100644,
        mtime: new Date(Date.UTC(2026, 0, 1)),
      });
    const chunks = [];
    zip.outputStream.on("data", (chunk) => chunks.push(chunk));
    zip.outputStream.on("end", () => resolve(Buffer.concat(chunks)));
    zip.end();
  });
}

async function unpack(t, entries) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge-zip-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "a.zip");
  fs.writeFileSync(file, await archive(entries));
  const dest = path.join(dir, "out", "inner");
  fs.mkdirSync(dest, { recursive: true });
  const result = await extractZip(file, dest, { top: "pt" }).then(
    () => null,
    (error) => error,
  );
  return { dir, dest, result };
}

test("a chain of links cannot carry a file out of the folder", async (t) => {
  const { dir, result } = await unpack(t, [
    { name: "pt/d/e/u", link: "../.." },
    { name: "pt/d/e/u/v", link: "../../.." },
    { name: "pt/d/e/u/v/escaped.txt", content: "out" },
  ]);
  assert.equal(result?.code, "ARCHIVE_INVALID");
  const escaped = fs
    .readdirSync(dir, { recursive: true })
    .filter((name) => String(name).endsWith("escaped.txt"));
  assert.deepEqual(escaped, []);
});

test("a file below a link, or a link that goes through one, is refused", async (t) => {
  const below = await unpack(t, [
    { name: "pt/lib", link: "real" },
    { name: "pt/real/x.txt", content: "x" },
    { name: "pt/lib/y.txt", content: "y" },
  ]);
  assert.equal(below.result?.code, "ARCHIVE_INVALID");
  const through = await unpack(t, [
    { name: "pt/a", link: "." },
    { name: "pt/b", link: "a/../.." },
  ]);
  assert.equal(through.result?.code, "ARCHIVE_INVALID");
  // Inside by its words, but through another link.
  const chained = await unpack(t, [
    { name: "pt/a", link: "." },
    { name: "pt/b", link: "a/x" },
  ]);
  assert.equal(chained.result?.code, "ARCHIVE_INVALID");
});

test("plain files and a link within the folder unpack", async (t) => {
  const { dest, result } = await unpack(t, [
    { name: "pt/adb", content: "adb" },
    { name: "pt/lib/libc++.dylib", content: "lib" },
    { name: "pt/libc.dylib", link: "lib/libc++.dylib" },
  ]);
  assert.equal(result, null);
  assert.equal(fs.readFileSync(path.join(dest, "pt", "libc.dylib"), "utf8"), "lib");
});

// The layout of Google's platform tools (a folder entry first, a nested folder,
// executables), unpacked into a destination that does not exist yet, as
// adb-tools.js unpacks it. A check that needed the destination first refused
// every real archive (ARCHIVE_INVALID).
const layout = new URL("../fixtures/android/platform-tools-layout.zip", import.meta.url);
test("the platform-tools layout unpacks into a destination that does not exist yet", async (t) => {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "bridge-zip-layout-")),
  );
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dest = path.join(dir, "work", "unpacked");
  await extractZip(layout.pathname, dest, { top: "platform-tools", maxFiles: 70 });
  assert.ok(fs.statSync(path.join(dest, "platform-tools", "adb")).mode & 0o100);
  assert.ok(fs.existsSync(path.join(dest, "platform-tools", "lib64", "libc++.dylib")));
});

// Google's real archives, when a folder with them is named (never committed):
// AGENTPIER_PLATFORM_TOOLS_ARCHIVES=<folder of platform-tools_r37.0.3-*.zip>.
const realDir = process.env.AGENTPIER_PLATFORM_TOOLS_ARCHIVES ?? "";
for (const name of ["darwin", "linux"]) {
  const file = path.join(realDir, `platform-tools_r37.0.3-${name}.zip`);
  test(
    `Google's ${name} platform-tools archive unpacks`,
    { skip: !(realDir && fs.existsSync(file)) && "the archive is not here" },
    async (t) => {
      const dir = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "bridge-zip-real-")),
      );
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const key = name === "darwin" ? "darwin-arm64" : "linux-x64";
      const archive = androidManifest.platformTools.archives[key];
      const dest = path.join(dir, "unpacked");
      await extractZip(file, dest, {
        top: archive.top,
        maxFiles: archive.files + 64,
        maxBytes: archive.expandedBytes,
      });
      assert.ok(fs.statSync(path.join(dest, "platform-tools", "adb")).mode & 0o100);
    },
  );
}
