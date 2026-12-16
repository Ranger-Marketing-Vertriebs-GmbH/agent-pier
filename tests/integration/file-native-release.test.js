// test-runner-timeout-ms: 600000
// Builds and installs a native package: the run's per-test ceiling is too short for it
// under load, so it runs in its own timeout class (scripts/test-runner.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gzipSync, gunzipSync } from "node:zlib";
import { buildRelease } from "../../scripts/release-package.mjs";
import { installRelease } from "../../scripts/release-install.mjs";
import {
  smokeRelease,
  unpackRelease,
} from "../../server/features/operations/release-archive.js";
import { Releases } from "../../server/features/operations/releases.js";
import { digest } from "../../server/features/operations/files.js";
import { serverMessages } from "../../server/lib/i18n/de.js";

const repository = path.resolve(import.meta.dirname, "../..");
const platformPackage = `@koromix/koffi-${process.platform}-${process.arch}`;
async function fixture(t) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-native-release-")),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  for (const name of [
    "server/features/files",
    "vendor",
    "dist",
    "scripts",
    "vault",
    "node_modules",
    "docs",
  ])
    await fs.mkdir(path.join(source, name), { recursive: true });
  for (const name of ["koffi", platformPackage, "node-pty"])
    await fs.cp(
      path.join(repository, "node_modules", name),
      path.join(source, "node_modules", name),
      { recursive: true },
    );
  for (const name of [
    "file-native.js",
    "file-native-worker.js",
    "file-native-write.js",
    "file-native-errno.js",
    "file-native-directory.js",
    "file-native-names.js",
    "file-native-metadata.js",
    "file-native-attributes.js",
    "file-metadata.js",
    "file-native-linux.js",
    "file-native-darwin.js",
    "file-errors.js",
  ])
    await fs.copyFile(
      path.join(repository, "server/features/files", name),
      path.join(source, "server/features/files", name),
    );
  for (const [name, text] of Object.entries({
    "package.json": JSON.stringify({
      type: "module",
      version: "1.0.0",
      dependencies: { koffi: "3.2.1" },
    }),
    "package-lock.json": "{}",
    "server/index.js": "",
    "server/app.js": "export {};",
    "dist/index.html": "fixture",
    LICENSE: "Project license fixture",
    "THIRD_PARTY_NOTICES.md": "Fixture notices",
    "docs/mods.md": "# Mods\n",
  }))
    await fs.writeFile(path.join(source, name), text);
  const nodeLicense = path.join(root, "node-LICENSE.txt");
  await fs.writeFile(nodeLicense, "Node runtime license fixture");
  return { root, source, nodeLicense };
}
async function relocatableRuntime(t, root) {
  const executable = path.join(root, "runtime-probe");
  await fs.copyFile(process.execPath, executable);
  await fs.chmod(executable, 0o755);
  try {
    await promisify(execFile)(executable, ["--version"], { timeout: 5000 });
    return true;
  } catch (error) {
    const sharedRuntimeFailure =
      /Library not loaded:[^\n]*libnode[^\n]*\.dylib|error while loading shared libraries: libnode\.so/.test(
        error.stderr || "",
      );
    if (process.env.CI || !sharedRuntimeFailure) throw error;
    t.skip(
      "Copied Node executable requires shared libnode; use an official standalone Node build for relocation coverage.",
    );
    return false;
  } finally {
    await fs.rm(executable, { force: true });
  }
}

function revisedArchive(bytes, version, omit = () => false) {
  const archive = JSON.parse(gunzipSync(bytes));
  archive.manifest.version = version;
  archive.files = archive.files.filter((file) => !omit(file.path));
  for (const file of archive.files) {
    if (file.path !== "release.json" && file.path !== "package.json") continue;
    const value = JSON.parse(Buffer.from(file.content, "base64"));
    value.version = version;
    const content = Buffer.from(JSON.stringify(value));
    file.content = content.toString("base64");
    file.sha256 = digest(content);
  }
  return gzipSync(JSON.stringify(archive));
}

// Builds and installs a native package: 207 s on a macOS runner (2026-10-13),
// too close to the 300 s per-test default that CI sets.
test(
  "packaged native support survives relocation, initial installation and update staging",
  { timeout: 600000 },
  async (t) => {
    t.diagnostic(
      JSON.stringify({
        acceptance: "native-release",
        platform: process.platform,
        arch: process.arch,
        node: process.version,
      }),
    );
    const f = await fixture(t);
    if (!(await relocatableRuntime(t, f.root))) return;
    const archive = path.join(f.root, "release.aprelease");
    await buildRelease({
      source: f.source,
      output: archive,
      node: process.execPath,
      nodeLicense: f.nodeLicense,
      prepareDependencies: false,
    });
    const bytes = await fs.readFile(archive);
    await fs.rm(f.source, { recursive: true });
    const unpacked = path.join(f.root, "unpacked");
    await fs.mkdir(unpacked);
    unpackRelease(bytes, unpacked);
    await smokeRelease(unpacked);
    assert.match(
      await fs.readFile(path.join(unpacked, "node_modules/koffi/LICENSE.txt"), "utf8"),
      /MIT License/,
    );
    const installRoot = path.join(f.root, "install");
    const dataDir = path.join(f.root, "data");
    await installRelease(
      { archive, installRoot, dataDir, installDependencies: false },
      {
        run: async () => ({ stdout: "fixture tool available", stderr: "OpenSSH_9.6p1" }),
        toolchains: async () => ({}),
      },
    );
    assert.equal(await fs.readlink(path.join(installRoot, "current")), "releases/1.0.0");
    const releases = new Releases({ installRoot, dataDir });
    const update = path.join(f.root, "update.aprelease");
    await fs.writeFile(update, revisedArchive(bytes, "1.1.0"));
    assert.equal((await releases.stage({ archive: update })).version, "1.1.0");
    await smokeRelease(path.join(installRoot, "releases/1.1.0"));
    const badNames = path.join(f.root, "missing-name-policy.aprelease");
    await fs.writeFile(
      badNames,
      revisedArchive(
        bytes,
        "1.1.2",
        (name) => name === "server/features/files/file-native-names.js",
      ),
    );
    await assert.rejects(releases.stage({ archive: badNames }), {
      message: serverMessages.releases.smokeFailed,
    });
    const missingInstallRoot = path.join(f.root, "missing-name-policy-install");
    await assert.rejects(
      installRelease(
        {
          archive: badNames,
          installRoot: missingInstallRoot,
          dataDir: path.join(f.root, "missing-name-policy-data"),
          installDependencies: false,
        },
        {
          run: async () => ({
            stdout: "fixture tool available",
            stderr: "OpenSSH_9.6p1",
          }),
          toolchains: async () => ({}),
        },
      ),
      { message: serverMessages.releases.smokeFailed },
    );
    await assert.rejects(fs.access(path.join(missingInstallRoot, "current")), {
      code: "ENOENT",
    });
    assert.equal(await fs.readlink(path.join(installRoot, "current")), "releases/1.0.0");
    const faulty = JSON.parse(gunzipSync(revisedArchive(bytes, "1.1.1")));
    const metadataModule = faulty.files.find(
      (file) => file.path === "server/features/files/file-metadata.js",
    );
    const faultySource =
      Buffer.from(metadataModule.content, "base64")
        .toString()
        .replace(
          "export async function copyMetadata(",
          "async function discardedCopyMetadata(",
        ) + "\nexport async function copyMetadata() { return { warnings: [] }; }\n";
    metadataModule.content = Buffer.from(faultySource).toString("base64");
    metadataModule.sha256 = digest(Buffer.from(faultySource));
    const faultyArchive = path.join(f.root, "faulty-metadata.aprelease");
    await fs.writeFile(faultyArchive, gzipSync(JSON.stringify(faulty)));
    await assert.rejects(releases.stage({ archive: faultyArchive }), {
      message: serverMessages.releases.smokeFailed,
    });
    assert.equal(await fs.readlink(path.join(installRoot, "current")), "releases/1.0.0");
    const faultyWrite = JSON.parse(gunzipSync(revisedArchive(bytes, "1.1.2")));
    const writeModule = faultyWrite.files.find(
      (file) => file.path === "server/features/files/file-native-write.js",
    );
    const noWrite = Buffer.from(writeModule.content, "base64")
      .toString()
      .replace(
        "return writeSync(",
        "return args.bytes.length; /* disabled write */ writeSync(",
      );
    assert.notEqual(noWrite, Buffer.from(writeModule.content, "base64").toString());
    writeModule.content = Buffer.from(noWrite).toString("base64");
    writeModule.sha256 = digest(Buffer.from(noWrite));
    const noWriteArchive = path.join(f.root, "faulty-write.aprelease");
    await fs.writeFile(noWriteArchive, gzipSync(JSON.stringify(faultyWrite)));
    await assert.rejects(releases.stage({ archive: noWriteArchive }), {
      message: serverMessages.releases.smokeFailed,
    });
    assert.equal(await fs.readlink(path.join(installRoot, "current")), "releases/1.0.0");
    const faultyLink = JSON.parse(gunzipSync(revisedArchive(bytes, "1.1.3")));
    const linkModule = faultyLink.files.find(
      (file) => file.path === "server/features/files/file-native-write.js",
    );
    const wrongLink = Buffer.from(linkModule.content, "base64")
      .toString()
      .replace('case "readLink": {', 'case "readLink": { return "wrong-link";');
    assert.notEqual(wrongLink, Buffer.from(linkModule.content, "base64").toString());
    linkModule.content = Buffer.from(wrongLink).toString("base64");
    linkModule.sha256 = digest(Buffer.from(wrongLink));
    const wrongLinkArchive = path.join(f.root, "faulty-link.aprelease");
    await fs.writeFile(wrongLinkArchive, gzipSync(JSON.stringify(faultyLink)));
    await assert.rejects(releases.stage({ archive: wrongLinkArchive }), {
      message: serverMessages.releases.smokeFailed,
    });
    assert.equal(await fs.readlink(path.join(installRoot, "current")), "releases/1.0.0");
    const broken = path.join(f.root, "broken.aprelease");
    await fs.writeFile(
      broken,
      revisedArchive(bytes, "1.2.0", (name) =>
        name.startsWith(`node_modules/${platformPackage}/`),
      ),
    );
    await assert.rejects(releases.stage({ archive: broken }), {
      message: serverMessages.releases.smokeFailed,
    });
    await assert.rejects(fs.access(path.join(installRoot, "releases/1.2.0")), {
      code: "ENOENT",
    });
    assert.equal(await fs.readlink(path.join(installRoot, "current")), "releases/1.0.0");
    assert.equal(
      (await fs.readdir(installRoot)).some((name) => name.startsWith(".staging-")),
      false,
    );

    // Even a resolvable ancestor installation must not mask absent release payloads.
    await fs.mkdir(path.join(f.root, "node_modules/@koromix"), { recursive: true });
    await fs.rename(
      path.join(unpacked, "node_modules", platformPackage),
      path.join(f.root, "node_modules", platformPackage),
    );
    await assert.rejects(smokeRelease(unpacked), {
      message: serverMessages.releases.smokeFailed,
    });
    await fs.rename(
      path.join(unpacked, "node_modules/koffi"),
      path.join(f.root, "node_modules/koffi"),
    );
    await assert.rejects(smokeRelease(unpacked), {
      message: serverMessages.releases.smokeFailed,
    });
    // Historical releases do not declare or ship the native explorer foundation.
    await fs.writeFile(
      path.join(unpacked, "package.json"),
      '{"type":"module","version":"0.9.0"}',
    );
    await smokeRelease(unpacked);
  },
);
