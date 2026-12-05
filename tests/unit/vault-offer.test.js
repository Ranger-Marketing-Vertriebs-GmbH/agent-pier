// The installer's one-time offer to set up the SSH key vault (scripts/vault-offer.mjs):
// when it asks, what it runs, and that nothing of it reaches stdout or the result.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { firstInstallation, offerVaultSetup } from "../../scripts/vault-offer.mjs";
import { installerMain } from "../../scripts/release-install.mjs";

function installation(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-offer-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const installRoot = path.join(root, "app");
  const release = path.join(installRoot, "releases", "9.9.9");
  fs.mkdirSync(path.join(release, "bin"), { recursive: true });
  fs.mkdirSync(path.join(release, "scripts"));
  fs.writeFileSync(path.join(release, "bin", "node"), "", { mode: 0o755 });
  fs.writeFileSync(path.join(release, "scripts", "vault.mjs"), "");
  fs.symlinkSync("releases/9.9.9", path.join(installRoot, "current"));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir);
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "sudo"), "#!/bin/sh\n", { mode: 0o755 });
  return { root, installRoot, release, dataDir, bin };
}

function terminal(answer) {
  const written = [];
  return {
    written,
    opened: 0,
    closed: 0,
    fd: 99,
    write(text) {
      written.push(text);
    },
    readLine: async () => answer,
    close() {
      this.closed += 1;
    },
  };
}

function offer(f, { answer = "y", status = 0, ...overrides } = {}) {
  const screen = terminal(answer);
  const runs = [];
  const errors = [];
  const dependencies = {
    env: { PATH: `/nonexistent:${f.bin}` },
    platform: "darwin",
    tty: () => {
      screen.opened += 1;
      return screen;
    },
    run: (command, args, used) => {
      runs.push({ command, args, used });
      return { status };
    },
    user: () => "alice",
    enrolled: () => false,
    stderr: (text) => errors.push(text),
    ...overrides,
  };
  return {
    screen,
    runs,
    errors,
    go: (input = {}) =>
      offerVaultSetup(
        { installRoot: f.installRoot, dataDir: f.dataDir, fresh: true, ...input },
        dependencies,
      ),
  };
}

test("a fresh installation in a terminal asks once and runs the settings' setup command on yes", async (t) => {
  const f = installation(t);
  for (const answer of ["y", "Y", "yes", " YES "]) {
    const o = offer(f, { answer });
    assert.equal(await o.go(), "installed");
    assert.deepEqual(o.runs, [
      {
        command: "sudo",
        args: [
          path.join(f.release, "bin", "node"),
          path.join(f.release, "scripts", "vault.mjs"),
          "install",
          "--user",
          "alice",
          "--data-dir",
          f.dataDir,
        ],
        used: o.screen,
      },
    ]);
    const asked = o.screen.written.join("");
    assert.match(asked, /Set up the SSH key vault now\?/);
    assert.match(asked, /separate system user/);
    assert.match(asked, /administrator rights/);
    assert.match(asked, /SSH settings \(Set up vault\)/);
    assert.match(asked, /\[y\/N\] $/);
    assert.equal(o.screen.closed, 1);
    assert.deepEqual(o.errors, []);
  }
});

test("no, an empty answer or Ctrl+C runs nothing and says it can be done later", async (t) => {
  const f = installation(t);
  for (const answer of ["", "n", "no", "maybe", null]) {
    const o = offer(f, { answer });
    assert.equal(await o.go(), "declined");
    assert.deepEqual(o.runs, []);
    assert.match(o.screen.written.at(-1), /can be set up later in the SSH settings/);
  }
});

test("nothing is asked without a fresh installation, a terminal, sudo, systemd, or with the opt-out or an enrollment", async (t) => {
  const f = installation(t);
  const cases = {
    "an update or existing installation": [{}, { fresh: false }],
    "the opt-out variable": [{ env: { PATH: f.bin, AGENTPIER_NO_VAULT_PROMPT: "1" } }],
    "no sudo": [{ env: { PATH: "/nonexistent" } }],
    "Linux without systemd": [
      {
        platform: "linux",
        fs: {
          ...fs,
          existsSync: (file) => file !== "/run/systemd/system" && fs.existsSync(file),
        },
      },
    ],
    "another platform": [{ platform: "freebsd" }],
    "an enrolled data directory": [{ enrolled: (data) => data === f.dataDir }],
  };
  for (const [name, [overrides, input]] of Object.entries(cases)) {
    const o = offer(f, overrides);
    assert.equal(await o.go(input), "skipped", name);
    assert.equal(o.screen.opened, 0, `${name}: no terminal opened`);
    assert.deepEqual(o.runs, [], name);
    assert.deepEqual(o.errors, [], name);
  }
  const linux = offer(f, {
    platform: "linux",
    fs: {
      ...fs,
      existsSync: (file) => file === "/run/systemd/system" || fs.existsSync(file),
    },
  });
  assert.equal(await linux.go(), "installed", "Linux with systemd is asked");
});

test("without a terminal nothing is asked or run, and one line goes to stderr", async (t) => {
  const f = installation(t);
  const o = offer(f, { tty: () => null });
  assert.equal(await o.go(), "skipped");
  assert.deepEqual(o.runs, []);
  assert.equal(o.errors.length, 1);
  assert.match(o.errors[0], /can be set up later in the SSH settings/);
});

test("a failing or cancelled sudo or vault install says AgentPier is installed and resolves", async (t) => {
  const f = installation(t);
  for (const overrides of [
    { status: 1 },
    { status: null },
    {
      run: () => {
        throw new Error("spawn failed");
      },
    },
  ]) {
    const o = offer(f, overrides);
    assert.equal(await o.go(), "failed");
    assert.match(
      o.screen.written.at(-1),
      /AgentPier is installed; the SSH key vault was not set up\. You can set it up later in the SSH settings/,
    );
    assert.equal(o.screen.closed, 1);
  }
});

test("the offer writes nothing to stdout", async (t) => {
  const f = installation(t);
  const writes = t.mock.method(process.stdout, "write");
  for (const overrides of [{}, { answer: "" }, { status: 1 }, { tty: () => null }])
    await offer(f, overrides).go();
  assert.equal(writes.mock.callCount(), 0);
});

test("firstInstallation: no selected release and no data beyond the installer's staging", (t) => {
  const f = installation(t);
  const paths = { installRoot: path.join(f.root, "new-app"), dataDir: f.dataDir };
  assert.equal(firstInstallation(paths), true, "empty data directory");
  assert.equal(
    firstInstallation({ ...paths, dataDir: path.join(f.root, "missing") }),
    true,
    "missing data directory",
  );
  fs.mkdirSync(path.join(f.dataDir, "operations"));
  assert.equal(firstInstallation(paths), true, "only the installer's staging");
  fs.mkdirSync(path.join(f.dataDir, "ssh"));
  assert.equal(firstInstallation(paths), false, "existing data");
  fs.rmSync(path.join(f.dataDir, "ssh"), { recursive: true });
  assert.equal(
    firstInstallation({ ...paths, installRoot: f.installRoot }),
    false,
    "a release is selected already",
  );
  fs.rmSync(path.join(f.installRoot, "releases"), { recursive: true });
  assert.equal(
    firstInstallation({ ...paths, installRoot: f.installRoot }),
    false,
    "even a dangling pointer counts",
  );
  assert.equal(firstInstallation({ installRoot: undefined, dataDir: f.dataDir }), false);
});

test("the installer prints its result unchanged and keeps its exit status whatever the offer does", async (t) => {
  const f = installation(t);
  const fresh = path.join(f.root, "fresh-app");
  const args = ["--install-root", fresh, "--data-dir", path.join(f.root, "fresh-data")];
  const result = { version: "9.9.9", installRoot: fresh, dataDir: "/data" };
  for (const outcome of [
    async () => "failed",
    async () => {
      throw new Error("offer broke");
    },
  ]) {
    const printed = [];
    const offers = [];
    const code = await installerMain(args, {
      install: async () => result,
      offer: (input) => {
        offers.push(input);
        return outcome();
      },
      print: (text) => printed.push(text),
      printError: (text) => printed.push(`error: ${text}`),
    });
    assert.equal(code, 0);
    assert.deepEqual(printed, [JSON.stringify(result, null, 2)]);
    assert.deepEqual(offers, [{ installRoot: fresh, dataDir: "/data", fresh: true }]);
  }
  // An existing installation is not offered anything; a failed install not either.
  const offers = [];
  const options = { offer: async (input) => offers.push(input), print: () => {} };
  await installerMain(["--install-root", f.installRoot, "--data-dir", f.dataDir], {
    ...options,
    install: async () => ({ ...result, installRoot: f.installRoot }),
  });
  assert.deepEqual(offers, []);
  const errors = [];
  const failed = await installerMain(args, {
    ...options,
    install: async () => {
      throw new Error("install failed");
    },
    printError: (text) => errors.push(text),
  });
  assert.equal(failed, 1);
  assert.deepEqual(errors, ["install failed"]);
  assert.deepEqual(offers, []);
});

test("no answer within the timeout counts as no and runs nothing", async (t) => {
  const f = installation(t);
  const screen = terminal(undefined);
  let aborted = false;
  // Waits for an answer that never comes; only the timeout ends the read.
  screen.readLine = (signal) =>
    new Promise((resolve) =>
      signal.addEventListener("abort", () => {
        aborted = true;
        resolve(null);
      }),
    );
  const runs = [];
  const writes = t.mock.method(process.stdout, "write");
  const started = Date.now();
  const outcome = await offerVaultSetup(
    { installRoot: f.installRoot, dataDir: f.dataDir, fresh: true },
    {
      env: { PATH: f.bin },
      platform: "darwin",
      tty: () => screen,
      run: (...args) => runs.push(args),
      user: () => "alice",
      enrolled: () => false,
      stderr: () => {},
      answerTimeoutMs: 50,
    },
  );
  t.mock.restoreAll();
  assert.equal(outcome, "declined");
  assert.equal(aborted, true);
  assert.ok(Date.now() - started < 2000);
  assert.deepEqual(runs, []);
  assert.match(screen.written.at(-1), /can be set up later in the SSH settings/);
  // The test runner itself may report meanwhile; none of the offer's text is there.
  assert.equal(
    writes.mock.calls.some(({ arguments: [text] }) =>
      /SSH key vault now|set up later in the SSH settings/.test(String(text)),
    ),
    false,
  );
});

test("an answer clears the timeout so it never holds the process", async (t) => {
  const f = installation(t);
  const cleared = [];
  t.mock.method(globalThis, "clearTimeout", (timer) => cleared.push(timer));
  const o = offer(f, { answer: "n" });
  assert.equal(await o.go(), "declined");
  t.mock.restoreAll();
  assert.equal(cleared.length, 1);
});

test("a vault set up during the installation restarts the installed service once", async (t) => {
  const f = installation(t);
  const fresh = path.join(f.root, "fresh-app");
  const args = ["--install-root", fresh, "--data-dir", path.join(f.root, "fresh-data")];
  const base = { version: "9.9.9", installRoot: fresh, dataDir: "/data" };
  for (const [outcome, serviceInstalled, expected] of [
    ["installed", true, 1],
    ["installed", false, 0],
    ["declined", true, 0],
    ["failed", true, 0],
  ]) {
    const restarts = [];
    const printed = [];
    const code = await installerMain(args, {
      install: async () => ({ ...base, serviceInstalled }),
      offer: async () => outcome,
      restartService: async (input) => restarts.push(input),
      print: (text) => printed.push(text),
      printError: () => {},
      platform: "darwin",
    });
    assert.equal(code, 0);
    assert.equal(restarts.length, expected, `${outcome} ${serviceInstalled}`);
  }
  // A restart that fails leaves the installation successful.
  const code = await installerMain(args, {
    install: async () => ({ ...base, serviceInstalled: true }),
    offer: async () => "installed",
    restartService: async () => {
      throw new Error("no manager");
    },
    print: () => {},
    printError: () => {},
    platform: "darwin",
  });
  assert.equal(code, 0);
});
