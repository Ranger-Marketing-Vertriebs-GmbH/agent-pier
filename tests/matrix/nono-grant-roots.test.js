// test-runner-timeout-ms: 300000
// Starts real sandboxes: its own timeout class under load (scripts/test-runner.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  INSTALLATION_ROOT,
  NonoSandbox,
  wrapWithNono,
} from "../../server/features/nono/nono-launch.js";
import { socketDirectories } from "../../server/features/clis/claude/sandbox.js";
import { cliDriver } from "../../server/features/clis/drivers.js";

/**
 * A sandboxed process puts a link where a folder of its grant was, and the next launch
 * is granted the same path. Through a real nono: the first process cannot do it, and a
 * link that is there anyway (a program of a session started by an older AgentPier, or
 * under a nono without the rule) gets no grant on what it names. Skipped without nono.
 */
function onPath(name) {
  for (const directory of (process.env.PATH || "").split(path.delimiter).filter(Boolean))
    try {
      const candidate = path.join(directory, name);
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  return null;
}
const executable = onPath("nono");
const darwin = process.platform === "darwin";
const reason = !executable
  ? "nono is not installed"
  : !["darwin", "linux"].includes(process.platform)
    ? `nono does not support ${process.platform}`
    : null;
const options = reason ? { skip: reason } : {};

const NAME = "agentpier-grant-roots";
// Grants nothing of its own beyond what lets a binary start (nono-cli-needs.test.js).
const restrictive = {
  meta: { name: NAME },
  groups: {
    include: ["system_read_macos", "system_read_linux_core"],
    exclude: darwin ? ["system_write_macos"] : [],
  },
  workdir: { access: "readwrite" },
  filesystem: { allow: [], read: [], write: [], deny: [], allow_file: ["/dev/null"] },
  network: { block: false },
};

function fixture(t) {
  const scratch = path.join(INSTALLATION_ROOT, ".cache");
  fs.mkdirSync(scratch, { recursive: true });
  const root = fs.realpathSync(fs.mkdtempSync(path.join(scratch, "nono-roots-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (...names) => path.join(root, ...names);
  const own = at("data", "native-sessions", "s1");
  for (const folder of [own, at("home/.config/nono/profiles"), at("tmp"), at("victim")])
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const folder of ["work", "work/project"]) fs.mkdirSync(at(folder));
  fs.writeFileSync(at("victim", "secret"), "VICTIM");
  fs.writeFileSync(
    at("home/.config/nono/profiles", `${NAME}.json`),
    JSON.stringify(restrictive),
  );
  const sandbox = new NonoSandbox({
    dataDir: at("data"),
    detect: () => [{ id: "nono", installed: true, path: executable }],
    readProfiles: async () => [NAME, "default"],
  });
  const launchOf = (lines, grants = [{ access: "allow", path: own }]) => ({
    command: "/bin/sh",
    args: ["-c", lines.join("\n")],
    env: { PATH: "/usr/bin:/bin", HOME: at("home"), CLAUDE_CODE_TMPDIR: at("tmp") },
    sandboxGrants: grants,
  });
  const cwd = at("work", "project");
  const start = (wrapped) => {
    const { status, stdout, stderr } = spawnSync(
      wrapped.command,
      ["wrap", "-s", ...wrapped.args.slice(1)],
      {
        cwd,
        encoding: "utf8",
        timeout: 60000,
        env: { NONO_THEME: "minimal", ...wrapped.env },
      },
    );
    return `STATUS:${status} ${stdout}${stderr}`;
  };
  /** A session as AgentPier starts it. */
  const prepare = (launch, options = {}) =>
    sandbox.prepare({
      id: "s1",
      launch,
      profile: NAME,
      tool: "none",
      cwd,
      ...options,
    });
  const session = async (launch, options) => start(await prepare(launch, options));
  /** One without the pins and the check, as an older AgentPier started it. */
  const older = (launch) =>
    start(wrapWithNono({ launch, executable, profile: NAME, cwd }));
  return {
    at,
    own,
    cwd,
    sandbox,
    launchOf,
    prepare,
    start,
    session,
    older,
    victim: at("victim"),
  };
}
/** Moves \`folder\` away, or else removes it, and leaves a link to \`victim\` there. */
const plant = (folder, victim) => [
  `mv '${folder}' ./moved 2>&1 || rm -rf '${folder}' 2>&1`,
  `[ -e '${folder}' ] || ln -s '${victim}' '${folder}'`,
  `[ -L '${folder}' ] && echo PLANTED`,
  "true",
];
const read = (victim) => [
  `echo "READ:$(cat '${victim}/secret' 2>&1)"`,
  `echo "WRITE:$( (echo x > '${victim}/new') 2>&1 && echo written)"`,
];
const real = (folder) =>
  assert.ok(fs.lstatSync(folder).isDirectory(), `${folder} is still a folder`);
const refused = { status: 409, message: /durch einen Link ersetzt/ };

test("a session cannot put a link in place of its own folder", options, async (t) => {
  const f = fixture(t);
  for (const folder of [f.own, path.dirname(f.own)]) {
    const output = await f.session(f.launchOf(plant(folder, f.victim)));
    assert.match(output, /^STATUS:0 /);
    assert.doesNotMatch(output, /PLANTED/);
    real(folder);
  }
  // What the folder is for still works, and the next launch reaches only that.
  fs.mkdirSync(f.own, { recursive: true });
  const output = await f.session(
    f.launchOf([
      `mkdir '${f.own}/d' && echo x > '${f.own}/d/f' && mv '${f.own}/d' '${f.own}/e'`,
      `rm -r '${f.own}/e' && echo INSIDE`,
      "echo x > ./w && rm ./w && echo WORK",
      ...read(f.victim),
    ]),
  );
  assert.match(output, /INSIDE/);
  assert.match(output, /WORK/);
  assert.match(output, /READ:.*(not permitted|denied)/i);
  assert.match(output, /WRITE:.*(not permitted|denied)/i);
  assert.equal(fs.existsSync(path.join(f.victim, "new")), false);
});

test("no link takes the place of a folder the server removes", options, async (t) => {
  const f = fixture(t);
  const ready = path.join(f.cwd, "ready");
  // The server's part of a reload, while a program of the session keeps running.
  const wait = `while [ ! -e '${ready}' ]; do sleep 0.05; done; rmdir '${f.own}'`;
  spawn("/bin/sh", ["-c", wait], { stdio: "ignore", timeout: 60000 });
  const output = await f.session(
    f.launchOf([
      `echo x > '${ready}'`,
      `while [ -e '${f.own}' ]; do sleep 0.05; done`,
      `ln -s '${f.victim}' '${f.own}' 2>&1 && echo PLANTED`,
      `ln -s '${f.victim}' ./link && mv ./link '${f.own}' 2>&1 && echo PLANTED`,
      "echo DONE",
    ]),
  );
  assert.match(output, /DONE/);
  assert.doesNotMatch(output, /PLANTED/);
  assert.equal(fs.existsSync(f.own), false);
});

test(
  "a planted link gives the next launch no grant on its target",
  options,
  async (t) => {
    const f = fixture(t);
    const output = f.older(f.launchOf(plant(f.own, f.victim)));
    if (darwin) {
      // The control: without the pin the process does it, and nono follows the link.
      assert.match(output, /PLANTED/);
      assert.match(f.older(f.launchOf(read(f.victim))), /READ:VICTIM[^]*WRITE:written/);
    } else {
      // Landlock asks for write access to the folder above.
      assert.doesNotMatch(output, /PLANTED/);
      fs.rmSync(f.own, { recursive: true });
      fs.symlinkSync(f.victim, f.own);
    }
    await assert.rejects(f.session(f.launchOf(read(f.victim))), refused);
    // The same one step up, where a profile of the owner's may let a session write.
    fs.rmSync(path.dirname(f.own), { recursive: true });
    fs.mkdirSync(path.join(f.victim, "s1"));
    fs.symlinkSync(f.victim, path.dirname(f.own));
    await assert.rejects(f.session(f.launchOf(read(f.victim))), refused);
  },
);

test(
  "a profile built into nono is extended like one of the owner's",
  options,
  async (t) => {
    const f = fixture(t);
    const script = [...plant(f.own, f.victim), "echo RAN"];
    const launch = await f.prepare(f.launchOf(script), { profile: "default" });
    assert.equal(launch.sandboxPinned, undefined);
    if (darwin)
      assert.equal(
        launch.args[launch.args.indexOf("-p") + 1],
        f.at("data", "sandbox-profiles", "s1.json"),
      );
    const output = f.start(launch);
    assert.match(output, /RAN/);
    assert.doesNotMatch(output, /PLANTED/);
    real(f.own);
  },
);

/** Makes `names` of a package, and a profile of the owner's on top of each, available. */
function extending(f, names) {
  const profiles = f.at("home/.config/nono/profiles");
  return names.flatMap((name) => {
    const own = `own-${name.replace("/", "-")}`;
    const profile = { extends: name, meta: { name: own } };
    fs.writeFileSync(path.join(profiles, `${own}.json`), JSON.stringify(profile));
    return [name, own];
  });
}

test(
  "a package's profile is extended, by its name and through one of the owner's",
  { skip: reason || (!darwin && "only macOS starts with a profile of AgentPier's") },
  async (t) => {
    const f = fixture(t);
    // Not signed: nono checks it as a base, but would not start with it.
    const pack = f.at("home/.config/nono/packages/test/pack");
    fs.mkdirSync(path.join(pack, "profiles"), { recursive: true });
    fs.writeFileSync(
      path.join(pack, "package.json"),
      JSON.stringify({
        schema_version: 1,
        name: "pack",
        artifacts: [
          { type: "profile", path: "profiles/packed.json", install_as: "packed" },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(pack, "profiles", "packed.json"),
      JSON.stringify({ ...restrictive, extends: "default", meta: { name: "packed" } }),
    );
    const names = extending(f, ["packed", "test/pack"]);
    f.sandbox.readProfiles = async () => names;
    for (const profile of names) {
      const { sandboxPinned, args } = await f.prepare(f.launchOf(["true"]), { profile });
      assert.equal(sandboxPinned, undefined, profile);
      assert.match(args[args.indexOf("-p") + 1], /s1\.json$/, profile);
    }
  },
);

// A folder `packages` of a nono with `nono pull nolabs-ai/claude` (it needs the registry).
const packages = process.env.AGENTPIER_TEST_NONO_PACKAGES;
test(
  "a session under a signed package's profile starts and keeps its folders",
  { skip: reason || (!packages && "AGENTPIER_TEST_NONO_PACKAGES is not set") },
  async (t) => {
    const f = fixture(t);
    fs.cpSync(packages, f.at("home/.config/nono/packages"), { recursive: true });
    const names = extending(f, ["claude", "claude-code", "nolabs-ai/claude"]);
    f.sandbox.readProfiles = async () => names;
    for (const profile of names) {
      const script = [...plant(f.own, f.victim), 'echo "RAN:$CLAUDE_CODE_TMPDIR"'];
      const launch = await f.prepare(f.launchOf(script), { profile });
      const output = f.start(launch);
      // What the package sets for the CLI arrives through the extension too.
      assert.match(output, /RAN:.*\/\.claude\/tmp/, profile);
      assert.doesNotMatch(output, /PLANTED/, profile);
      fs.mkdirSync(f.own, { recursive: true });
    }
  },
);

// nono puts the rules of its group `unlink_protection` (part of the package for Claude
// Code) after the ones of a profile, so there a session can remove its folder.
test(
  "with nono's unlink protection a session cannot leave a link either",
  { skip: reason || (!darwin && "Linux has no such rules") },
  async (t) => {
    const f = fixture(t);
    const groups = { ...restrictive.groups };
    groups.include = [...groups.include, "unlink_protection"];
    fs.writeFileSync(
      f.at("home/.config/nono/profiles/protected.json"),
      JSON.stringify({ ...restrictive, groups, meta: { name: "protected" } }),
    );
    f.sandbox.readProfiles = async () => ["protected"];
    const beside = path.dirname(f.own);
    const link = `ln -s '${f.victim}'`;
    const script = [
      ...plant(f.own, f.victim),
      `${link} ./link; mv ./link '${f.own}'`,
      `mkdir ./up && ${link} ./up/s1 && mv ./up/s1 '${f.own}'`,
      `mv '${beside}' ./beside && mv ./up '${beside}'`,
      `[ -L '${f.own}' ] && echo PLANTED`,
      `mkdir -p '${f.own}' && echo RAN`,
    ];
    const output = await f.session(f.launchOf(script), { profile: "protected" });
    assert.match(output, /RAN/);
    assert.doesNotMatch(output, /PLANTED/);
    real(f.own);
    assert.deepEqual(fs.readdirSync(beside), ["s1"]);
  },
);

test("a session cannot replace its working directory", options, async (t) => {
  const f = fixture(t);
  const script = plant(f.cwd, f.victim).map((line) => line.replace("./moved", f.own));
  assert.doesNotMatch(await f.session(f.launchOf(script)), /PLANTED/);
  real(f.cwd);
  // Another session, working in the folder above, may.
  fs.rmSync(f.cwd, { recursive: true });
  fs.symlinkSync(f.victim, f.cwd);
  await assert.rejects(f.session(f.launchOf(read(f.victim))), refused);
});

test(
  "Claude Code's socket folder stays in place for every session",
  options,
  async (t) => {
    const f = fixture(t);
    // Claude Code uses the host's shared /tmp/cc-socks-<uid> for a long path: a short
    // one on macOS. On Linux nono makes /tmp writable, where nothing keeps the folder
    // in place (docs/sandbox.md), so it stays in the checkout, if that is short enough.
    const tmp = darwin ? fs.realpathSync(fs.mkdtempSync("/tmp/apcs-")) : f.at("tmp");
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    if (socketDirectories({ CLAUDE_CODE_TMPDIR: tmp }).length > 1)
      return t.skip("the checkout's path is too long for a socket");
    const sockets = path.join(tmp, "cc-socks");
    const launchOf = (...args) => {
      const launch = f.launchOf(...args);
      return { ...launch, env: { ...launch.env, CLAUDE_CODE_TMPDIR: tmp } };
    };
    const claude = async (lines) =>
      f.session(await cliDriver("claude").sandboxLaunch(launchOf(lines)));
    assert.doesNotMatch(await claude(plant(sockets, f.victim)), /PLANTED/);
    real(sockets);
    // A session of another CLI whose profile shares the temporary folder.
    const shared = [
      { access: "allow", path: f.own },
      { access: "allow", path: tmp },
    ];
    if (darwin) {
      const output = await f.session(launchOf(plant(sockets, f.victim), shared));
      assert.doesNotMatch(output, /PLANTED/);
      real(sockets);
    }
    // A link that is there anyway gets no grant.
    fs.rmSync(sockets, { recursive: true });
    fs.symlinkSync(f.victim, sockets);
    const launch = await cliDriver("claude").sandboxLaunch(launchOf([]));
    assert.equal(
      launch.sandboxGrants.some(
        ({ path: file }) => file === sockets || file === f.victim,
      ),
      false,
    );
  },
);
