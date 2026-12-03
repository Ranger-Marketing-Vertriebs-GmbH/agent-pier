import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { copyRuntime, verifyRuntime } from "../../scripts/vault-runtime.mjs";
import { findUntrustedCode } from "../../vault/main.mjs";
import { exchange, extension } from "../helpers/vault-agent-client.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";

const projectDir = path.resolve(".");
const manifest = JSON.parse(fs.readFileSync("vault/manifest.json", "utf8"));
const { base, layout, cleanup } = createVaultDaemonFixture();
after(cleanup);

// Everything below a directory as sorted relative paths; directories end in "/".
function tree(root, relative = "") {
  const out = [];
  for (const entry of fs.readdirSync(path.join(root, relative), {
    withFileTypes: true,
  })) {
    const name = path.join(relative, entry.name);
    if (entry.isDirectory()) out.push(`${name}/`, ...tree(root, name));
    else out.push(name);
  }
  return out.sort();
}

let counter = 0;
const freshTarget = () => path.join(base, `rt${counter++}`, "runtime");

test("copyRuntime copies exactly the manifest, the node binary and the modules", () => {
  const target = freshTarget();
  const result = copyRuntime({ projectDir, target });
  assert.deepEqual(result, {
    node: path.join(target, "bin/node"),
    main: path.join(target, "vault/main.mjs"),
  });
  const files = tree(target).filter((entry) => !entry.endsWith("/"));
  const own = files.filter((f) => !f.startsWith("node_modules/"));
  assert.deepEqual(own, [...manifest.files, "vault/manifest.json", "bin/node"].sort());
  for (const name of manifest.modules)
    assert.ok(fs.existsSync(path.join(target, "node_modules", name, "package.json")));
  const modules = fs.readdirSync(path.join(target, "node_modules")).sort();
  assert.deepEqual(modules, [...manifest.modules].sort());
  for (const entry of tree(target)) {
    assert.doesNotMatch(entry, /\.node$/);
    assert.doesNotMatch(entry, /(^|\/)(build|prebuilds)\/$/);
  }
  assert.equal(fs.statSync(path.join(target, "bin/node")).mode & 0o777, 0o755);
  assert.equal(fs.statSync(path.join(target, "vault/main.mjs")).mode & 0o777, 0o644);
  assert.equal(fs.statSync(path.join(target, "vault")).mode & 0o777, 0o755);
  assert.deepEqual(
    fs.readdirSync(path.dirname(target)),
    ["runtime"],
    "no staging directory is left behind",
  );
});

test("the copied runtime starts on its own and answers version", async () => {
  const target = freshTarget();
  const { node, main } = copyRuntime({ projectDir, target });
  const l = layout([{ instanceId: "copy" }]);
  const daemon = spawn(
    node,
    [
      main,
      "--no-drop",
      "--enrollment",
      l.enrollment,
      "--state",
      l.state,
      "--run-dir",
      l.runDir,
    ],
    { cwd: target, stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  const ready = new Promise((resolve) => {
    daemon.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (/serving/.test(stderr)) resolve();
    });
    daemon.on("exit", resolve);
  });
  try {
    await ready;
    assert.match(stderr, /serving 1 instance/);
    const { frames } = await exchange(l.entries[0].socket, [
      extension("version@agentpier.dev"),
    ]);
    assert.equal(frames.length, 1);
    assert.equal(frames[0][0], 29);
  } finally {
    daemon.kill("SIGKILL");
  }
});

test("an interrupted copy leaves the installed runtime untouched", () => {
  const target = freshTarget();
  copyRuntime({ projectDir, target });
  const before = tree(target);
  const marker = path.join(target, "vault/main.mjs");
  const original = fs.readFileSync(marker, "utf8");
  let copied = 0;
  const failing = {
    ...fs,
    copyFileSync(...args) {
      if (++copied === 4) throw new Error("disk full");
      return fs.copyFileSync(...args);
    },
  };
  assert.throws(() => copyRuntime({ projectDir, target, fsImpl: failing }), /disk full/);
  assert.deepEqual(tree(target), before);
  assert.equal(fs.readFileSync(marker, "utf8"), original);
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ["runtime"]);
});

test("an update whose copy fails verification keeps the installed runtime", () => {
  const target = freshTarget();
  copyRuntime({ projectDir, target });
  const before = tree(target);
  const marker = path.join(target, "vault/main.mjs");
  fs.appendFileSync(marker, "// installed\n");
  let checked = null;
  assert.throws(
    () =>
      copyRuntime({
        projectDir,
        target,
        verify: (staging) => {
          checked = staging;
          assert.equal(path.dirname(staging), path.dirname(target));
          assert.ok(fs.existsSync(path.join(staging, "bin/node")));
          throw Object.assign(new Error("refused"), { code: "VAULT_RUNTIME_UNSAFE" });
        },
      }),
    { code: "VAULT_RUNTIME_UNSAFE" },
  );
  assert.ok(checked);
  assert.deepEqual(tree(target), before);
  assert.match(fs.readFileSync(marker, "utf8"), /\/\/ installed\n$/);
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ["runtime"]);
});

test("verifyRuntime reports a path it cannot check as unsafe", () => {
  const entries = trustedEntries();
  assert.throws(
    () =>
      verifyRuntime({
        target: "/nonexistent",
        node: "/x/node",
        platform: "linux",
        run: () => "\tlibc.so.6 => /usr/lib/libc.so.6 (0x1)\n",
        getuid: () => 501,
        stat: (file) => {
          if (file === "/usr/lib")
            throw Object.assign(new Error("denied"), { code: "EACCES" });
          return fakeFs(entries).stat(file);
        },
        readlink: () => null,
      }),
    { code: "VAULT_RUNTIME_UNSAFE", message: /cannot be checked \(EACCES\)/ },
  );
});

test("a second copy replaces the first and removes the old tree", () => {
  const target = freshTarget();
  copyRuntime({ projectDir, target });
  fs.writeFileSync(path.join(target, "stale.txt"), "old");
  copyRuntime({ projectDir, target });
  assert.equal(fs.existsSync(path.join(target, "stale.txt")), false);
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ["runtime"]);
});

const darwinOutput = (...libs) =>
  `/x/node:\n${libs.map((lib) => `\t${lib} (compatibility version 1.0.0, current version 1.0.0)`).join("\n")}\n`;
const rootDir = { uid: 0, mode: 0o40755 };
const rootFile = { uid: 0, mode: 0o100644 };

function fakeFs(entries, links = new Map()) {
  return {
    stat(file) {
      if (links.has(file)) return { uid: 0, mode: 0o120777, ...entries.get(file) };
      const info = entries.get(file);
      if (!info) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      return { ...info };
    },
    readlink: (file) => links.get(file),
  };
}

const trustedEntries = () =>
  new Map([
    ["/", rootDir],
    ["/usr", rootDir],
    ["/usr/lib", rootDir],
    ["/usr/lib/libc.so.6", rootFile],
    ["/lib64", rootDir],
    ["/lib64/ld-linux-x86-64.so.2", rootFile],
    ["/opt", rootDir],
    ["/opt/lib", rootDir],
    ["/opt/lib/libnode.dylib", rootFile],
  ]);

const verify = (output, entries, platform, links) =>
  verifyRuntime({
    target: "/nonexistent",
    node: "/x/node",
    platform,
    run: (command) => {
      assert.equal(command, platform === "darwin" ? "otool" : "ldd");
      return output;
    },
    getuid: () => 501,
    ...fakeFs(entries, links),
  });

test("verifyRuntime accepts root-owned libraries and macOS shared-cache system libraries", () => {
  verify(
    darwinOutput(
      "/usr/lib/libSystem.B.dylib",
      "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation",
      "/opt/lib/libnode.dylib",
    ),
    trustedEntries(),
    "darwin",
  );
  verify(
    [
      "\tlinux-vdso.so.1 (0x00007ffd)",
      "\tlibc.so.6 => /usr/lib/libc.so.6 (0x00007f)",
      "\t/lib64/ld-linux-x86-64.so.2 (0x00007f)",
      "\tstatic-thing => not a path",
    ].join("\n"),
    trustedEntries(),
    "linux",
  );
});

test("verifyRuntime accepts statically linked output", () => {
  verify("\tnot a dynamic executable\n", trustedEntries(), "linux");
  verify("\tstatically linked\n", trustedEntries(), "linux");
});

test("verifyRuntime refuses a library in a user-writable path", () => {
  const entries = trustedEntries();
  entries.set("/Users/me/lib", { uid: 501, mode: 0o40755 });
  entries.set("/Users/me", { uid: 501, mode: 0o40755 });
  entries.set("/Users", rootDir);
  entries.set("/Users/me/lib/libfoo.dylib", rootFile);
  assert.throws(
    () => verify(darwinOutput("/Users/me/lib/libfoo.dylib"), entries, "darwin"),
    (error) => {
      assert.equal(error.code, "VAULT_RUNTIME_UNSAFE");
      assert.match(error.message, /\/Users\/me\/lib\/libfoo\.dylib/);
      assert.match(error.message, /official Node\.js build/);
      return true;
    },
  );
  entries.set("/opt/lib/libnode.dylib", { uid: 0, mode: 0o100666 });
  assert.throws(() => verify(darwinOutput("/opt/lib/libnode.dylib"), entries, "darwin"), {
    code: "VAULT_RUNTIME_UNSAFE",
  });
});

test("verifyRuntime refuses a missing library outside the macOS system prefixes", () => {
  assert.throws(
    () => verify(darwinOutput("/opt/lib/libgone.dylib"), trustedEntries(), "darwin"),
    { code: "VAULT_RUNTIME_UNSAFE", message: /libgone/ },
  );
  assert.throws(
    () =>
      verify("\tlibgone.so => /usr/lib/libgone.so (0x1)\n", trustedEntries(), "linux"),
    { code: "VAULT_RUNTIME_UNSAFE" },
  );
});

test("verifyRuntime checks the copied tree when running as root", () => {
  const target = freshTarget();
  copyRuntime({ projectDir, target });
  const asRoot = (extra) =>
    verifyRuntime({
      target,
      node: path.join(target, "bin/node"),
      platform: "linux",
      run: () => "\tnot a dynamic executable\n",
      getuid: () => 0,
      ...extra,
    });
  // Not root-owned in the test environment, so the tree check must refuse it.
  if (process.getuid() !== 0)
    assert.throws(() => asRoot({}), { code: "VAULT_RUNTIME_UNSAFE" });
  assert.doesNotThrow(() => asRoot({ stat: () => ({ uid: 0, mode: 0o40755 }) }));
});

test("verifyRuntime checks the directory that holds a symlink on the way", () => {
  const entries = trustedEntries();
  entries.set("/Users", rootDir);
  entries.set("/Users/me", { uid: 501, mode: 0o40755 });
  entries.set("/opt/lib/libnode.dylib", rootFile);
  const links = new Map([["/Users/me/libfoo.dylib", "/opt/lib/libnode.dylib"]]);
  assert.throws(
    () => verify(darwinOutput("/Users/me/libfoo.dylib"), entries, "darwin", links),
    { code: "VAULT_RUNTIME_UNSAFE", message: /\/Users\/me\/libfoo\.dylib/ },
  );
});

test("verifyRuntime accepts root-owned symlinks such as /lib -> usr/lib", () => {
  const entries = trustedEntries();
  entries.set("/lib", { uid: 0, mode: 0o120777 });
  const links = new Map([["/lib", "usr/lib"]]);
  verify("\tlibc.so.6 => /lib/libc.so.6 (0x1)\n", entries, "linux", links);
});

test("verifyRuntime refuses a symlink loop", () => {
  const entries = trustedEntries();
  const links = new Map([
    ["/opt/a", "/opt/b"],
    ["/opt/b", "/opt/a"],
  ]);
  assert.throws(() => verify(darwinOutput("/opt/a"), entries, "darwin", links), {
    code: "VAULT_RUNTIME_UNSAFE",
  });
});

test("verifyRuntime refuses unresolved and disguised dependencies", () => {
  const unsafe = { code: "VAULT_RUNTIME_UNSAFE" };
  assert.throws(
    () => verify(darwinOutput("@rpath/libnode.dylib"), trustedEntries(), "darwin"),
    { ...unsafe, message: /@rpath\/libnode\.dylib/ },
  );
  assert.throws(
    () => verify("\tlibx.so => not found\n", trustedEntries(), "linux"),
    unsafe,
  );
  assert.throws(
    () => verify(darwinOutput("/usr/lib/../../tmp/x.dylib"), trustedEntries(), "darwin"),
    unsafe,
  );
  assert.throws(
    () => verify(darwinOutput("/usr/lib-evil/x.dylib"), trustedEntries(), "darwin"),
    unsafe,
  );
});

// The daemon's root-only start-up check reads the copied manifest and resolves every
// file and module in the copy: run it against a copied tree as if root owned it.
test("the daemon's start-up code check passes on a copied runtime", () => {
  const target = freshTarget();
  const { node } = copyRuntime({ projectDir, target });
  const rootOwned = (file) => {
    const info = fs.lstatSync(file);
    return { uid: 0, gid: 0, mode: info.mode & ~0o022 };
  };
  assert.equal(
    findUntrustedCode({ root: target, execPath: node, stat: rootOwned }),
    null,
  );
  // The real ownership (this unprivileged user) is refused.
  assert.ok(findUntrustedCode({ root: target, execPath: node }));
  fs.rmSync(path.join(target, "vault/manifest.json"));
  assert.throws(
    () => findUntrustedCode({ root: target, execPath: node, stat: rootOwned }),
    { code: "ENOENT" },
  );
});
