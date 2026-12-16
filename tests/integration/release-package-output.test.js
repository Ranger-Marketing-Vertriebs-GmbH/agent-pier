import test from "node:test";
import assert from "node:assert/strict";
import { serverMessages } from "../../server/lib/i18n/de.js";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  buildRelease,
  pruneUnusedDependencies,
  separateHardLinks,
} from "../../scripts/release-package.mjs";
import { unpackRelease } from "../../server/features/operations/release-archive.js";
import { digest } from "../../server/features/operations/files.js";
async function fixture(t, exitCode = 0) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-package-output-")),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, "source"),
    parent = path.join(root, "shared output"),
    alias = path.join(root, "alias");
  for (const name of [
    "server",
    "vendor",
    "dist",
    "scripts",
    "vault",
    "node_modules/node-pty",
    "docs/screenshots",
  ])
    await fs.mkdir(path.join(source, name), { recursive: true });
  await fs.mkdir(parent, { mode: 0o755 });
  await fs.chmod(parent, 0o755);
  await fs.symlink(parent, alias);
  for (const [name, value] of Object.entries({
    "package.json": JSON.stringify({ type: "module", version: "1.0.0" }),
    "package-lock.json": "{}",
    LICENSE: "Project license fixture",
    "THIRD_PARTY_NOTICES.md": "Dependency notices fixture",
    "server/index.js": "",
    "server/app.js": "",
    "vault/main.mjs": "// vault fixture",
    "dist/index.html": "fixture",
    "docs/mods.md": "# Mods\n\n![The page](screenshots/mods-page.png)\n",
    "docs/screenshots/mods-page.png": "png fixture",
    "docs/screenshots/other.png": "not referenced",
    "docs/other.md": "not shipped",
    "node_modules/node-pty/package.json": "{}",
  }))
    await fs.writeFile(path.join(source, name), value);
  const node = path.join(root, "node-fixture");
  await fs.writeFile(path.join(root, "node-LICENSE.txt"), "Node license fixture");
  await fs.writeFile(node, `#!/bin/sh\nexit ${exitCode}\n`, { mode: 0o755 });
  return { root, source, parent, alias, node };
}
test("release builder accepts a declared output parent alias without changing its permissions", async (t) => {
  const { root, source, parent, alias, node } = await fixture(t);
  const unicode = "server/features/files/unicode-15.1";
  await fs.cp(new URL(`../../${unicode}/`, import.meta.url), path.join(source, unicode), {
    recursive: true,
  });
  for (const dependency of ["yazl", "buffer-crc32"])
    await fs.cp(
      new URL(`../../node_modules/${dependency}/`, import.meta.url),
      path.join(source, "node_modules", dependency),
      { recursive: true },
    );
  // A canvas binary in the staged tree never reaches the archive (pruneUnusedDependencies).
  for (const name of ["canvas", "canvas-darwin-arm64"]) {
    await fs.mkdir(path.join(source, "node_modules/@napi-rs", name), { recursive: true });
    await fs.writeFile(
      path.join(source, "node_modules/@napi-rs", name, "package.json"),
      "{}",
    );
  }
  const output = path.join(alias, "custom-release.aprelease");
  const result = await buildRelease({ source, output, node, prepareDependencies: false });
  const bytes = await fs.readFile(output);
  assert.equal(result.file, "custom-release.aprelease");
  assert.equal(result.sha256, digest(bytes));
  assert.equal(result.bytes, bytes.length);
  assert.deepEqual(JSON.parse(await fs.readFile(`${output}.json`)), result);
  assert.equal((await fs.stat(parent)).mode & 0o777, 0o755);
  assert.equal((await fs.stat(output)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(`${output}.json`)).mode & 0o777, 0o600);
  const unpacked = path.join(root, "unpacked");
  await fs.mkdir(unpacked);
  assert.equal(unpackRelease(bytes, unpacked).version, "1.0.0");
  for (const [name, expected] of Object.entries({
    LICENSE: "Project license fixture",
    "THIRD_PARTY_NOTICES.md": "Dependency notices fixture",
    "third-party/node-LICENSE.txt": "Node license fixture",
    // The key vault's setup command copies its runtime from the installed release.
    "vault/main.mjs": "// vault fixture",
    // Mods › Documentation: the owner's guide and the screenshots it references.
    "docs/mods.md": "# Mods\n\n![The page](screenshots/mods-page.png)\n",
    "docs/screenshots/mods-page.png": "png fixture",
  })) {
    assert.equal(await fs.readFile(path.join(unpacked, name), "utf8"), expected);
  }
  for (const dependency of ["yazl", "buffer-crc32"])
    for (const name of [
      "package.json",
      "LICENSE",
      dependency === "yazl" ? "index.js" : "dist/index.cjs",
    ])
      assert.deepEqual(
        await fs.readFile(path.join(unpacked, "node_modules", dependency, name)),
        await fs.readFile(
          new URL(`../../node_modules/${dependency}/${name}`, import.meta.url),
        ),
      );
  assert.equal(
    JSON.parse(await fs.readFile(path.join(unpacked, "node_modules/yazl/package.json")))
      .version,
    "3.3.1",
  );
  for (const name of ["docs/other.md", "docs/screenshots/other.png"])
    await assert.rejects(fs.access(path.join(unpacked, name)), { code: "ENOENT" });
  await assert.rejects(fs.access(path.join(unpacked, "node_modules/@napi-rs")), {
    code: "ENOENT",
  });
  assert.equal(
    await fs.readFile(path.join(unpacked, "node_modules/node-pty/package.json"), "utf8"),
    "{}",
  );
  for (const name of ["CaseFolding.txt", "UnicodeData.txt", "LICENSE.txt"])
    assert.deepEqual(
      await fs.readFile(path.join(unpacked, unicode, name)),
      await fs.readFile(new URL(`../../${unicode}/${name}`, import.meta.url)),
    );
});
test("release output links are rejected without replacing their external targets", async (t) => {
  const { source, parent, node, root } = await fixture(t);
  const output = path.join(parent, "release.aprelease"),
    external = path.join(root, "unrelated");
  await fs.writeFile(external, "preserve");
  await fs.symlink(external, output);
  await assert.rejects(
    buildRelease({ source, output, node, prepareDependencies: false }),
    /output.*regular|output.*link/i,
  );
  assert.equal(await fs.readFile(external, "utf8"), "preserve");
  assert.ok((await fs.lstat(output)).isSymbolicLink());
});
test("failed relocated smoke does not publish over an existing output artifact", async (t) => {
  const { source, parent, node } = await fixture(t, 1);
  const output = path.join(parent, "release.aprelease");
  await fs.writeFile(output, "previous archive");
  await fs.writeFile(`${output}.json`, "previous metadata");
  await assert.rejects(
    buildRelease({ source, output, node, prepareDependencies: false }),
    { message: serverMessages.releases.smokeFailed },
  );
  assert.equal(await fs.readFile(output, "utf8"), "previous archive");
  assert.equal(await fs.readFile(`${output}.json`, "utf8"), "previous metadata");
  assert.equal((await fs.stat(parent)).mode & 0o777, 0o755);
});

test("a custom runtime without its license cannot publish a release", async (t) => {
  const { source, parent, node, root } = await fixture(t);
  await fs.unlink(path.join(root, "node-LICENSE.txt"));
  const output = path.join(parent, "release.aprelease");
  await assert.rejects(
    buildRelease({ source, output, node, prepareDependencies: false }),
  );
  await assert.rejects(fs.access(output));
});

test("every release target executes native relocation, install and update acceptance", async () => {
  const workflow = await fs.readFile(
    new URL("../../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );
  for (const [runner, target] of [
    ["macos-15", "darwin-arm64"],
    ["macos-15-intel", "darwin-x64"],
    ["ubuntu-24.04", "linux-x64"],
    ["ubuntu-24.04-arm", "linux-arm64"],
  ]) {
    assert.match(workflow, new RegExp(`- os: ${runner}\\n\\s+platform: ${target}`));
  }
  assert.match(
    workflow,
    /Verify native relocation, install and update[\s\S]*node --test tests\/integration\/file-native-release\.test\.js/,
  );
});

test("release builder gives hard-linked dependency files their own copy", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-hard-links-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const release = path.join(root, "build/Release");
  await fs.mkdir(path.join(release, "obj.target"), { recursive: true });
  const addon = path.join(release, "obj.target/sshcrypto.node"),
    copy = path.join(release, "sshcrypto.node");
  await fs.writeFile(addon, "addon");
  await fs.chmod(addon, 0o755);
  await fs.link(addon, copy);
  await fs.symlink("sshcrypto.node", path.join(release, "alias.node"));
  separateHardLinks(root);
  for (const file of [addon, copy]) {
    const info = await fs.lstat(file);
    assert.equal(info.nlink, 1);
    assert.equal(info.mode & 0o777, 0o755);
    assert.equal(await fs.readFile(file, "utf8"), "addon");
  }
  assert.ok((await fs.lstat(path.join(release, "alias.node"))).isSymbolicLink());
  assert.deepEqual((await fs.readdir(release)).sort(), [
    "alias.node",
    "obj.target",
    "sshcrypto.node",
  ]);
});

test("release builder drops the canvas binaries nothing loads, and only those", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-prune-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const kept = [
    "@koromix/koffi-darwin-arm64/koffi.node",
    "koffi/package.json",
    "node-pty/build/Release/pty.node",
    "node-pty/package.json",
    "@napi-rs/wasm-runtime/package.json",
    "unpdf/package.json",
  ];
  const dropped = [
    "@napi-rs/canvas/package.json",
    "@napi-rs/canvas-darwin-arm64/skia.darwin-arm64.node",
    "@napi-rs/canvas-linux-x64-gnu/skia.linux-x64-gnu.node",
  ];
  for (const file of [...kept, ...dropped]) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), file);
  }
  pruneUnusedDependencies(root);
  for (const file of kept)
    assert.equal(await fs.readFile(path.join(root, file), "utf8"), file);
  assert.deepEqual(await fs.readdir(path.join(root, "@napi-rs")), ["wasm-runtime"]);
  // Without any other @napi-rs package the scope goes too; a tree without it is fine.
  await fs.rm(path.join(root, "@napi-rs/wasm-runtime"), { recursive: true });
  await fs.mkdir(path.join(root, "@napi-rs/canvas"));
  pruneUnusedDependencies(root);
  await assert.rejects(fs.access(path.join(root, "@napi-rs")), { code: "ENOENT" });
  pruneUnusedDependencies(root);
});
