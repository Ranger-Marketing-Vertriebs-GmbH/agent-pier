// The folders a sandboxed session is granted: checked right before nono resolves them,
// and kept in place by the profile of every session on macOS. With a real nono:
// tests/matrix/nono-grant-roots.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { NonoSandbox } from "../../server/features/nono/nono-launch.js";
import { checkGrantRoots, pinnedPaths } from "../../server/features/nono/grant-roots.js";

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "grant-roots-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  const own = path.join(dataDir, "native-sessions", "s1");
  const work = path.join(root, "work");
  const victim = path.join(root, "victim");
  for (const folder of [own, work, victim]) fs.mkdirSync(folder, { recursive: true });
  return { root, dataDir, own, work, victim };
}
const replaced = { status: 409, message: /durch einen Link ersetzt/ };
const link = (folder, target) => {
  fs.rmSync(folder, { recursive: true, force: true });
  fs.symlinkSync(target, folder);
};

test("a link at a granted folder, or on the way to it, refuses the launch", (t) => {
  for (const at of [["native-sessions", "s1"], ["native-sessions"]]) {
    const f = fixture(t);
    fs.mkdirSync(path.join(f.victim, "s1"));
    link(path.join(f.dataDir, ...at), f.victim);
    for (const access of ["allow", "write", "socket-dir-bind"])
      assert.throws(
        () => checkGrantRoots([{ access, path: f.own }], { dataDir: f.dataDir }),
        replaced,
      );
  }
});

test("a folder another user owns and a replaced working directory are refused", (t) => {
  const f = fixture(t);
  const grants = [{ access: "allow", path: f.own }];
  assert.throws(
    () => checkGrantRoots(grants, { dataDir: f.dataDir, uid: 4242 }),
    replaced,
  );
  const cwd = f.work;
  assert.deepEqual(checkGrantRoots(grants, { dataDir: f.dataDir, cwd }), grants);
  link(cwd, f.victim);
  assert.throws(() => checkGrantRoots(grants, { dataDir: f.dataDir, cwd }), replaced);
});

test("a data directory that is itself a link keeps working in both spellings", (t) => {
  const f = fixture(t);
  const alias = path.join(f.root, "alias");
  fs.symlinkSync(f.dataDir, alias);
  for (const base of [alias, f.dataDir]) {
    const grants = [{ access: "allow", path: path.join(base, "native-sessions", "s1") }];
    assert.deepEqual(checkGrantRoots(grants, { dataDir: alias }), grants);
  }
  link(f.own, f.victim);
  const grants = [{ access: "allow", path: path.join(alias, "native-sessions", "s1") }];
  assert.throws(() => checkGrantRoots(grants, { dataDir: alias }), replaced);
});

test("a grant inside a folder the session may write is left out", (t) => {
  const f = fixture(t);
  const keep = [
    { access: "allow", path: f.own },
    { access: "socket", path: path.join(f.own, "a.sock") },
    { access: "read", path: `${f.own}-beside` },
    { access: "read", path: f.victim },
  ];
  const inner = [
    { access: "read", path: path.join(f.own, "ca-bundle.pem") },
    { access: "allow", path: path.join(f.own, "sub") },
  ];
  assert.deepEqual(checkGrantRoots([...keep, ...inner], { dataDir: f.dataDir }), keep);
});

test("pinned are the writable folders, the working directory and what is above", (t) => {
  const f = fixture(t);
  const pinned = pinnedPaths(
    [
      { access: "allow", path: f.own },
      { access: "read", path: f.victim },
    ],
    { cwd: f.work, uid: 501, env: { CLAUDE_CODE_TMPDIR: f.root } },
  );
  const tmp = fs.realpathSync.native("/tmp");
  for (const folder of [
    f.own,
    path.dirname(f.own),
    f.dataDir,
    f.root,
    f.work,
    path.join(tmp, "cc-socks"),
    path.join(f.root, "cc-socks"),
  ])
    assert.ok(pinned.includes(folder), folder);
  assert.equal(pinned.includes(f.victim), false);
  assert.equal(pinned.includes("/"), false);
});

function sandbox(f, { platform = "darwin", answer = "exit 0", timeouts } = {}) {
  // Stands in for nono: `profile validate` is all it is asked here.
  const executable = path.join(f.root, "nono");
  fs.writeFileSync(executable, `#!/bin/sh\n${answer}\n`, { mode: 0o755 });
  return new NonoSandbox({
    dataDir: f.dataDir,
    platform,
    detect: () => [{ id: "nono", installed: true, path: executable }],
    readProfiles: async () => ["mine"],
    prepareCli: async (_tool, launch) => launch,
    ...(timeouts ? { timeouts } : {}),
  });
}
const input = (f) => ({
  id: "s1",
  profile: "mine",
  tool: "claude",
  cwd: f.work,
  launch: {
    command: "/bin/sh",
    args: [],
    env: {},
    sandboxGrants: [{ access: "allow", path: f.own }],
  },
});
const profileOf = ({ args }) => args[args.indexOf("-p") + 1];

test("macOS starts the session with a profile that extends the chosen one", async (t) => {
  const f = fixture(t);
  const service = sandbox(f);
  const file = profileOf(await service.prepare(input(f)));
  assert.equal(file, path.join(f.dataDir, "sandbox-profiles", "s1.json"));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const written = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(written.extends, "mine");
  assert.match(
    written.unsafe_macos_seatbelt_rules[0],
    /^\(deny file-write-unlink \(literal /,
  );
  assert.match(written.unsafe_macos_seatbelt_rules[1], /vnode-type SYMLINK/);
  for (const rule of written.unsafe_macos_seatbelt_rules)
    assert.ok(rule.includes(`(literal "${f.own}")`), rule);
  service.discard("s1");
  assert.equal(fs.existsSync(file), false);
});

test("a nono without the rules and Linux start with the chosen profile", async (t) => {
  t.mock.method(console, "warn", () => {});
  const says = (text) => ({ answer: `echo "${text}" >&2; exit 1` });
  for (const [options, pinned] of [
    [says("unknown field \\`unsafe_macos_seatbelt_rules\\`, expected one of"), false],
    [says("error: unrecognized subcommand 'validate'"), false],
    [{ platform: "linux" }, undefined],
  ]) {
    const f = fixture(t);
    const launch = await sandbox(f, options).prepare(input(f));
    assert.equal(profileOf(launch), "mine");
    assert.equal(launch.sandboxPinned, pinned);
    assert.equal(
      fs.existsSync(path.join(f.dataDir, "sandbox-profiles", "s1.json")),
      false,
    );
  }
});

test("any other answer about the profile refuses the launch and is logged", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  for (const answer of [
    "exit 1",
    "echo \"base profile 'mine' not found\" >&2; exit 1",
    "kill -9 $$",
  ]) {
    const f = fixture(t);
    await assert.rejects(sandbox(f, { answer }).prepare(input(f)), {
      status: 409,
      message: serverMessages.sessions.sandboxProfileUnverified,
      code: "SANDBOX_REFUSED",
    });
    const logged = log.mock.calls.at(-1).arguments.join(" ");
    assert.match(logged, answer.includes("echo") ? /base profile 'mine'/ : /mine/);
    assert.equal(
      fs.existsSync(path.join(f.dataDir, "sandbox-profiles", "s1.json")),
      false,
    );
  }
});

/** A nono that hangs until it was asked `times` times, then says yes. */
const hangs = (f, times) => {
  const count = path.join(f.root, "asked");
  return `echo x >> '${count}'\n[ $(wc -l < '${count}') -gt ${times} ] || exec sleep 5`;
};

test("a nono that does not answer in time is asked once more", async (t) => {
  t.mock.method(console, "error", () => {});
  const f = fixture(t);
  const service = sandbox(f, { answer: hangs(f, 1), timeouts: [1500, 4000] });
  assert.match(profileOf(await service.prepare(input(f))), /s1\.json$/);
  const g = fixture(t);
  const silent = sandbox(g, { answer: hangs(g, 9), timeouts: [100, 100] });
  await assert.rejects(silent.prepare(input(g)), {
    message: serverMessages.sessions.sandboxProfileUnverified,
  });
});

test("a check before a reload refuses what the launch would refuse", async (t) => {
  t.mock.method(console, "error", () => {});
  const f = fixture(t);
  const ask = (service) =>
    service.check({ id: "s1", profile: "mine", cwd: f.work, env: {} });
  const kept = path.join(f.dataDir, "sandbox-profiles", "s1.json");
  await sandbox(f).prepare(input(f));
  const running = fs.readFileSync(kept, "utf8");
  const refusedCode = { code: "SANDBOX_REFUSED" };
  await assert.rejects(ask(sandbox(f, { answer: "exit 1" })), refusedCode);
  const gone = sandbox(f);
  gone.readProfiles = async () => [];
  await assert.rejects(ask(gone), refusedCode);
  const missing = sandbox(f);
  missing.detect = () => [];
  await assert.rejects(ask(missing), refusedCode);
  // The running session's own profile is left alone, and nothing else stays.
  assert.equal(fs.readFileSync(kept, "utf8"), running);
  assert.deepEqual(fs.readdirSync(path.dirname(kept)), ["s1.json"]);
  // A grant known before the launch, such as the attachments folder.
  const folder = path.join(f.dataDir, "attachments");
  const grants = [{ access: "allow", path: folder }];
  link(folder, f.victim);
  const known = { id: "s1", profile: "mine", cwd: f.work, env: {}, grants };
  await assert.rejects(sandbox(f).check(known), { ...replaced, ...refusedCode });
  link(f.work, f.victim);
  await assert.rejects(ask(sandbox(f)), { ...replaced, ...refusedCode });
});

test("after such a check a silent nono no longer ends the session", async (t) => {
  t.mock.method(console, "warn", () => {});
  const f = fixture(t);
  const answers = path.join(f.root, "answers");
  fs.writeFileSync(answers, "");
  const service = sandbox(f, {
    answer: `[ -e '${answers}' ] || exec sleep 5`,
    timeouts: [2000, 100],
  });
  await service.check({ id: "s1", profile: "mine", cwd: f.work, env: {} });
  fs.rmSync(answers);
  service.timeouts = [100, 100];
  // nono itself refuses a profile it cannot use, so this start stays confined.
  assert.match(profileOf(await service.prepare(input(f))), /s1\.json$/);
  // The check counts for one launch.
  await assert.rejects(service.prepare(input(f)), { code: "SANDBOX_REFUSED" });
});

test("a link planted while the profile is written still refuses the launch", async (t) => {
  const f = fixture(t);
  const service = sandbox(f);
  const executable = service.executable();
  fs.writeFileSync(
    executable,
    `#!/bin/sh\nrmdir '${f.own}' && ln -s '${f.victim}' '${f.own}'\n`,
  );
  await assert.rejects(service.prepare(input(f)), replaced);
});

test("without a data directory the launch is composed as before", async (t) => {
  const f = fixture(t);
  const service = sandbox(f);
  service.dataDir = null;
  assert.equal(profileOf(await service.prepare(input(f))), "mine");
});
