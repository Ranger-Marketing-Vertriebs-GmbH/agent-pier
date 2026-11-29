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

test("a link entry is refused, whatever it points to, and nothing lands outside", async (t) => {
  const inside = await unpack(t, [
    { name: "pt/adb", content: "adb" },
    { name: "pt/libc.dylib", link: "adb" },
  ]);
  assert.equal(inside.result?.code, "ARCHIVE_INVALID");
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

// yazl itself writes no absolute name and no `..`; a name outside the top folder
// it does write.
test("an entry outside the top folder is refused", async (t) => {
  const { result } = await unpack(t, [
    { name: "pt/ok", content: "1" },
    { name: "other/x", content: "2" },
  ]);
  assert.equal(result?.code, "ARCHIVE_INVALID");
});

test("more entries or bytes than allowed are refused", async (t) => {
  const many = Array.from({ length: 5 }, (_, n) => ({ name: `pt/f${n}`, content: "x" }));
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "bridge-zip-limits-")),
  );
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "a.zip");
  fs.writeFileSync(file, await archive(many));
  await assert.rejects(
    extractZip(file, path.join(dir, "a"), { top: "pt", maxFiles: 4 }),
    {
      code: "ARCHIVE_INVALID",
    },
  );
  await assert.rejects(
    extractZip(file, path.join(dir, "b"), { top: "pt", maxBytes: 4 }),
    {
      code: "ARCHIVE_INVALID",
    },
  );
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
