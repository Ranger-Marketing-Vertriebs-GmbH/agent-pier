import assert from "node:assert/strict";
import fs from "node:fs";
import { builtinModules, createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { closeAndRemove, findUntrustedComponent } from "../../vault/main.mjs";

const root = path.resolve(".");
const require = createRequire(import.meta.url);
const manifest = JSON.parse(fs.readFileSync("vault/manifest.json", "utf8"));
const specifier =
  /(?:\bimport\s+(?:[^'"()]*?\s+from\s+)?|\bexport\s+[^'"()]*?\s+from\s+|\bimport\(\s*|\brequire\(\s*|createRequire\([^)]*\)\(\s*)(["'])([^"']+)\1/g;

function packageName(name) {
  const parts = name.split("/");
  return name.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

// Shared files the daemon ships before it imports them (the access wire until the
// vault's doors check the access key).
const shippedAhead = ["server/features/ssh/vault-access-wire.js"];

// Walks local imports starting at the daemon's entry point and the files shipped ahead.
function walk() {
  const files = new Set();
  const bare = new Set();
  const queue = [
    path.join(root, "vault/main.mjs"),
    ...shippedAhead.map((f) => path.join(root, f)),
  ];
  while (queue.length > 0) {
    const file = queue.pop();
    if (files.has(file)) continue;
    files.add(file);
    for (const match of fs.readFileSync(file, "utf8").matchAll(specifier)) {
      const name = match[2];
      if (name.startsWith("node:") || builtinModules.includes(name)) continue;
      if (name.startsWith(".")) queue.push(path.resolve(path.dirname(file), name));
      else bare.add(packageName(name));
    }
  }
  return { files: [...files].map((f) => path.relative(root, f)), bare: [...bare] };
}

function dependencyClosure(names) {
  const seen = new Set();
  const queue = [...names];
  while (queue.length > 0) {
    const name = queue.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const info = JSON.parse(
      fs.readFileSync(path.join(root, "node_modules", name, "package.json"), "utf8"),
    );
    queue.push(...Object.keys(info.dependencies ?? {}));
  }
  return [...seen];
}

test("the manifest covers every import the daemon reaches", () => {
  const { files, bare } = walk();
  assert.deepEqual(files.sort(), [...manifest.files].sort());
  const needed = dependencyClosure(bare);
  assert.deepEqual(needed.sort(), [...manifest.modules].sort());
  for (const file of manifest.files)
    assert.ok(fs.existsSync(path.join(root, file)), file);
  assert.ok(manifest.files.includes("vault/forwarder-records.mjs"));
  assert.ok(manifest.files.includes("vault/forwarder-renew.mjs"));
  assert.ok(require.resolve("ssh2"));
});

test("the daemon imports nothing from server/ or web/ outside the manifest", () => {
  const allowed = new Set(manifest.files);
  for (const file of walk().files) {
    assert.ok(allowed.has(file), `${file} is not in the manifest`);
    if (!file.startsWith("vault/"))
      assert.match(
        file,
        /^server\/features\/(ssh\/(ssh-agent-|vault-(relay|token|mail|access)-wire\.js$)|sftp\/sftp-sign-in\.js$)/,
      );
  }
});

test("a path is untrusted when a component is not root-owned or is group or world writable", () => {
  const entries = new Map([
    ["/", { uid: 0, mode: 0o40755 }],
    ["/opt", { uid: 0, mode: 0o40755 }],
    ["/opt/app", { uid: 0, mode: 0o40755 }],
    ["/opt/app/file", { uid: 0, mode: 0o100644 }],
  ]);
  const stat = (p) => ({ ...entries.get(p) });
  assert.equal(findUntrustedComponent("/opt/app/file", { stat }), null);
  entries.set("/opt/app", { uid: 501, mode: 0o40755 });
  assert.equal(findUntrustedComponent("/opt/app/file", { stat }), "/opt/app");
  entries.set("/opt/app", { uid: 0, mode: 0o40775 });
  assert.equal(findUntrustedComponent("/opt/app/file", { stat }), "/opt/app");
  entries.set("/opt/app", { uid: 0, mode: 0o40755 });
  entries.set("/opt", { uid: 0, mode: 0o41777 });
  assert.equal(findUntrustedComponent("/opt/app/file", { stat }), "/opt");
  entries.set("/opt", { uid: 0, mode: 0o40755 });
  entries.set("/opt/app/file", { uid: 0, mode: 0o100666 });
  assert.equal(findUntrustedComponent("/opt/app/file", { stat }), "/opt/app/file");
});

test("a run directory the vault user could modify is untrusted", () => {
  const entries = new Map([
    ["/", { uid: 0, mode: 0o40755 }],
    ["/var", { uid: 0, mode: 0o40755 }],
    ["/var/run", { uid: 0, mode: 0o40755 }],
    ["/var/run/agentpier-vault", { uid: 501, mode: 0o40755 }],
  ]);
  const stat = (p) => ({ ...entries.get(p) });
  assert.equal(
    findUntrustedComponent("/var/run/agentpier-vault", { stat }),
    "/var/run/agentpier-vault",
  );
});

test("removing sockets after the privilege drop never throws", () => {
  const closed = [];
  const entries = ["a", "b"].map((name) => ({
    socket: `/run/${name}.sock`,
    server: { close: () => closed.push(name) },
  }));
  const denied = () => {
    throw Object.assign(new Error("denied"), { code: "EACCES" });
  };
  assert.doesNotThrow(() => closeAndRemove(entries, denied));
  assert.deepEqual(closed, ["a", "b"]);
});

test("the run-directory check accepts a root:daemon group-writable ancestor only", () => {
  const dir = { uid: 0, gid: 0, mode: 0o40755 };
  const entries = new Map([
    ["/", dir],
    ["/private", dir],
    ["/private/var", dir],
    ["/private/var/run", { uid: 0, gid: 1, mode: 0o40775 }],
    ["/private/var/run/agentpier-vault", dir],
  ]);
  const stat = (p) => ({ ...entries.get(p) });
  const run = "/private/var/run/agentpier-vault";
  assert.equal(findUntrustedComponent(run, { stat, trustedGroups: [0, 1] }), null);
  assert.equal(findUntrustedComponent(run, { stat }), "/private/var/run");
  entries.set("/private/var/run", { uid: 0, gid: 20, mode: 0o40775 });
  assert.equal(
    findUntrustedComponent(run, { stat, trustedGroups: [0, 1] }),
    "/private/var/run",
  );
  entries.set("/private/var/run", { uid: 0, gid: 1, mode: 0o40777 });
  assert.equal(
    findUntrustedComponent(run, { stat, trustedGroups: [0, 1] }),
    "/private/var/run",
  );
  entries.set("/private/var/run", { uid: 0, gid: 1, mode: 0o40775 });
  entries.set(run, { uid: 0, gid: 1, mode: 0o40775 });
  assert.equal(findUntrustedComponent(run, { stat, trustedGroups: [0, 1] }), run);
});
