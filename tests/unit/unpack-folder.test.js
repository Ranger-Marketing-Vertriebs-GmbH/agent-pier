// The folder Bun-built CLIs unpack their libraries into outside a sandbox: never one
// that somebody else controls, and nothing runs without it.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  hostUnpackEnvironment,
  unpackEnvironment,
  useUnpackFolder,
} from "../../server/lib/unpack-folder.js";
import { createCliVersionProbe } from "../../server/features/tools/cli-version.js";
import { Doctor } from "../../server/features/operations/doctor.js";
import { runOperations } from "../../scripts/operations.mjs";
import { pruneUnpackFolder } from "../../server/features/system-status/unpack-prune.js";
import { cliDefinition, codingCliIds } from "../../server/features/clis/catalog.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { hideHostClis } from "../helpers/host-clis.js";

const temporary = (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "unpack-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
};
const unsafe = { message: serverMessages.tools.unsafeUnpackFolder, status: 409 };
/** A data directory whose unpack folder is a link to `victim`. */
function planted(t) {
  const root = temporary(t);
  const data = path.join(root, "data");
  const victim = path.join(root, "victim");
  fs.mkdirSync(data, { mode: 0o700 });
  fs.mkdirSync(victim);
  fs.chmodSync(victim, 0o750);
  fs.symlinkSync(victim, path.join(data, "bun-unpack"));
  return { root, data, victim };
}
/**
 * Fake coding CLIs, each noting the BUN_TMPDIR it got: in one folder on an otherwise
 * bare PATH, or outside PATH in the folder `folderOf(id)`. The host's own stay hidden.
 * All are one file that ran before: macOS checks a new executable at its first start, one
 * after the other for the whole computer, which takes half a second on an idle one and
 * many under load. Diagnostics give a version check 3 s and would call the CLI missing.
 */
function fakeClis(t, root, folderOf) {
  const bin = path.join(root, "bin");
  const seen = path.join(root, "seen");
  t.after(hideHostClis(root));
  const program = path.join(root, "fake-cli");
  fs.writeFileSync(
    program,
    `#!/bin/sh\necho "\${0##*/}=$BUN_TMPDIR" >>'${seen}'\necho 2.7.0\n`,
    { mode: 0o755 },
  );
  execFileSync(program);
  fs.rmSync(seen);
  for (const id of codingCliIds()) {
    const folder = folderOf?.(id) ?? bin;
    fs.mkdirSync(folder, { recursive: true });
    fs.linkSync(program, path.join(folder, id));
  }
  const before = process.env.PATH;
  process.env.PATH = `${folderOf ? "" : `${bin}:`}/usr/bin:/bin`;
  t.after(() => (process.env.PATH = before));
  return () =>
    fs.existsSync(seen) ? fs.readFileSync(seen, "utf8").trim().split("\n").sort() : [];
}
const expected = (data) =>
  codingCliIds()
    .map((id) => `${id}=${path.join(data, "bun-unpack")}`)
    .sort();

test("the unpack folder is refused when it is a link or another user's", (t) => {
  const { data, victim } = planted(t);
  assert.throws(() => unpackEnvironment(data), unsafe);
  assert.equal(fs.statSync(victim).mode & 0o777, 0o750);
  const own = temporary(t);
  unpackEnvironment(own);
  t.mock.method(process, "getuid", () => 424242);
  assert.throws(() => unpackEnvironment(own), unsafe);
});

test("a folder the system refuses is not called somebody else's", (t) => {
  const data = temporary(t);
  for (const code of ["ENOSPC", "EROFS", "EACCES"]) {
    const mock = t.mock.method(fs, "mkdirSync", () => {
      throw Object.assign(new Error(`${code}: /private/path`), { code });
    });
    assert.throws(() => unpackEnvironment(data), {
      message: serverMessages.tools.unpackFolderUnavailable(code),
      status: 409,
    });
    mock.mock.restore();
  }
});

test("a run without an account fails closed rather than unpack in /tmp", async (t) => {
  const { root, data } = planted(t);
  t.after(() => useUnpackFolder(null));
  useUnpackFolder(data);
  assert.throws(() => hostUnpackEnvironment(), unsafe);
  const ran = fakeClis(t, root);
  const binary = path.join(root, "bin", "opencode");
  assert.equal(await createCliVersionProbe().read(binary), null);
  assert.deepEqual(ran(), []);
});

test("a version the unsafe folder hid is read once the folder is repaired", async (t) => {
  const { root, data } = planted(t);
  t.after(() => useUnpackFolder(null));
  useUnpackFolder(data);
  fakeClis(t, root);
  const binary = path.join(root, "bin", "opencode");
  const probe = createCliVersionProbe();
  const listed = createCliVersionProbe();
  const unknown = { settled: true, version: null };
  assert.equal(await probe.read(binary), null);
  assert.equal(await listed.read(binary), null);
  // The tool list says "unknown", not "checking", while the folder stays unsafe.
  assert.deepEqual(await listed.peek(binary), unknown);
  assert.deepEqual(await listed.peek(binary), unknown);
  fs.unlinkSync(path.join(data, "bun-unpack"));
  assert.equal(await probe.read(binary), "2.7.0");
  await listed.peek(binary);
  for (const end = Date.now() + 5000; Date.now() < end;) {
    if ((await listed.peek(binary)).version) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.deepEqual(await listed.peek(binary), { settled: true, version: "2.7.0" });
});

test("diagnostics probe every coding CLI with the unpack folder", async (t) => {
  const root = temporary(t);
  const data = path.join(root, "data");
  fs.mkdirSync(data, { mode: 0o700 });
  const ran = fakeClis(t, root);
  const doctor = new Doctor({ dataDir: data, home: root, ptyCheck: async () => {} });
  await doctor.run();
  assert.deepEqual(ran(), expected(data));
});

test("the diagnostics script does the same", async (t) => {
  const root = temporary(t);
  const data = path.join(root, "data");
  fs.mkdirSync(data, { mode: 0o700 });
  const ran = fakeClis(t, root);
  await runOperations(["doctor"], {
    config: { dataDir: data, home: root },
    log: () => {},
  });
  assert.deepEqual(ran(), expected(data));
});

const layouts = {
  "a native installation": (root) => (id) =>
    path.join(root, id === "opencode" ? ".opencode/bin" : ".local/bin"),
  "an own npm installation": (root, data) => (id) => path.join(data, "clis", id, "bin"),
};
for (const [name, layout] of Object.entries(layouts))
  for (const by of ["the service", "the script"])
    test(`diagnostics by ${by} find ${name} outside the service PATH`, async (t) => {
      const root = temporary(t);
      const data = path.join(root, "data");
      fs.mkdirSync(data, { mode: 0o700 });
      const ran = fakeClis(t, root, layout(root, data));
      const config = { dataDir: data, home: root };
      const { checks } =
        by === "the script"
          ? await runOperations(["doctor"], { config, log: () => {} })
          : await new Doctor({ ...config, ptyCheck: async () => {} }).run();
      for (const id of codingCliIds()) {
        const check = checks.find((item) => item.id === `cli.${id}`);
        assert.deepEqual(
          [check.status, check.summaryId, check.summaryArgs],
          ["ok", "toolVersion", ["2.7.0"]],
          id,
        );
      }
      assert.deepEqual(ran(), expected(data));
    });

test("diagnostics leave a folder the running server may use", async (t) => {
  for (const serving of [true, false]) {
    const root = temporary(t);
    const doctor = new Doctor({
      dataDir: root,
      home: root,
      serving,
      ptyCheck: async () => {},
      command: async () => ({ code: 0, stdout: "1.2.3" }),
    });
    await doctor.run();
    assert.equal(fs.existsSync(path.join(root, "bun-unpack")), serving);
  }
});

test("diagnostics run no Bun-built CLI without a safe unpack folder", async (t) => {
  for (const make of [
    () => planted(t),
    () => {
      const root = temporary(t);
      return { root, data: path.join(root, "missing") };
    },
  ]) {
    const { root, data } = make();
    const ran = [];
    const report = await new Doctor({
      dataDir: data,
      home: root,
      ptyCheck: async () => {},
      command: async (command) => {
        ran.push(path.basename(command));
        return { code: 0, stdout: "1.2.3" };
      },
    }).run();
    assert.deepEqual(ran.sort(), ["codex", "git", "tmux"]);
    for (const id of codingCliIds()) {
      const check = report.checks.find((item) => item.id === `cli.${id}`);
      const bun = ["claude", "opencode"].includes(id);
      assert.equal(cliDefinition(id).bunBinary, bun);
      assert.equal(check.status, bun ? "warn" : "ok");
      assert.equal(check.summaryId, bun ? "toolNotProbed" : "toolVersion");
    }
  }
  assert.equal(fs.existsSync(path.join(temporary(t), "missing")), false);
});

test("libraries unused for 30 days are pruned, without following a link", async (t) => {
  const root = temporary(t);
  const data = path.join(root, "data");
  const folder = unpackEnvironment(data).BUN_TMPDIR;
  const victim = path.join(root, "victim");
  fs.writeFileSync(victim, "keep");
  const old = new Date(Date.now() - 31 * 86_400_000);
  fs.utimesSync(victim, old, old);
  const file = (name, when) => {
    const at = path.join(folder, name);
    fs.writeFileSync(at, "lib");
    if (when) fs.utimesSync(at, when, when);
  };
  file(".bun-old.dylib", old);
  file(".bun-new.dylib");
  file(".bun-read.dylib", old);
  fs.utimesSync(path.join(folder, ".bun-read.dylib"), new Date(), old);
  fs.mkdirSync(path.join(folder, "kept"));
  fs.symlinkSync(victim, path.join(folder, "link"));
  await pruneUnpackFolder(data);
  assert.deepEqual(fs.readdirSync(folder).sort(), [
    ".bun-new.dylib",
    ".bun-read.dylib",
    "kept",
    "link",
  ]);
  // Later the link itself is old: it goes, its target stays.
  await pruneUnpackFolder(data, { now: Date.now() + 40 * 86_400_000 });
  assert.deepEqual(fs.readdirSync(folder), ["kept"]);
  assert.equal(fs.readFileSync(victim, "utf8"), "keep");

  const swapped = planted(t);
  fs.writeFileSync(path.join(swapped.victim, "file"), "x");
  fs.utimesSync(path.join(swapped.victim, "file"), old, old);
  await pruneUnpackFolder(swapped.data);
  assert.deepEqual(fs.readdirSync(swapped.victim), ["file"]);
});

test("the server prunes the unpack folder when it starts", () => {
  const entry = fs.readFileSync(
    new URL("../../server/index.js", import.meta.url),
    "utf8",
  );
  assert.match(entry, /pruneUnpackFolder\(config\.dataDir\)/);
});
