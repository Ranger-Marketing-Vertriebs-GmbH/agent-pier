import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  installLauncher,
  linkLauncher,
} from "../../server/features/operations/release-activation.js";
import { cliMain, resolveCommand } from "../../scripts/agentpier-cli.mjs";
import {
  launcherCommand,
  operatorCommand,
  operatorCommands,
} from "../../server/lib/operator-commands.js";

const repo = path.resolve(import.meta.dirname, "../..");

// A release installation whose server only says that it started.
function installation(t) {
  const temporary = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ap-launcher-")),
  );
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const installRoot = path.join(temporary, "install"),
    dataDir = path.join(temporary, "data"),
    home = path.join(temporary, "home"),
    release = path.join(installRoot, "releases", "9.9.9");
  for (const dir of ["bin", "server/lib", "scripts"])
    fs.mkdirSync(path.join(release, dir), { recursive: true });
  fs.mkdirSync(dataDir);
  fs.mkdirSync(home);
  fs.symlinkSync(process.execPath, path.join(release, "bin/node"));
  fs.writeFileSync(path.join(release, "package.json"), '{"version":"9.9.9"}');
  fs.writeFileSync(
    path.join(release, "server/index.js"),
    'console.log("SERVER", process.argv.length - 2);\n',
  );
  for (const file of ["scripts/agentpier-cli.mjs", "server/lib/is-main-module.js"])
    fs.copyFileSync(path.join(repo, file), path.join(release, file));
  fs.writeFileSync(
    path.join(release, "scripts/tailscale.mjs"),
    'console.log("TAILSCALE", JSON.stringify(process.argv.slice(2)), process.env.AGENTPIER_INSTALL_ROOT);\nprocess.exitCode = 3;\n',
  );
  fs.symlinkSync("releases/9.9.9", path.join(installRoot, "current"));
  const launcher = installLauncher({ installRoot, dataDir });
  return { installRoot, dataDir, home, launcher };
}

const run = (file, args = [], env = {}) =>
  spawnSync(file, args, {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
    timeout: 20000,
  });

test("bin/agentpier --help, --version and unknown commands never start the server", (t) => {
  const { launcher } = installation(t);
  for (const flag of ["--help", "-h", "help"]) {
    const result = run(launcher, [flag]);
    assert.equal(result.status, 0, flag);
    assert.match(result.stdout, /^Usage: agentpier/m);
    assert.match(result.stdout, /tailscale/);
    assert.doesNotMatch(result.stdout + result.stderr, /SERVER|Error/);
  }
  const version = run(launcher, ["--version"]);
  assert.equal(version.status, 0);
  assert.equal(version.stdout.trim(), "9.9.9");
  const unknown = run(launcher, ["--bogus"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Unknown command: --bogus/);
  assert.doesNotMatch(unknown.stdout + unknown.stderr, /SERVER/);
});

test("bin/agentpier without arguments or with start starts the server", (t) => {
  const { launcher } = installation(t);
  assert.equal(run(launcher).stdout.trim(), "SERVER 0");
  assert.equal(run(launcher, ["start"]).stdout.trim(), "SERVER 0");
  assert.equal(run(launcher, ["start", "--x"]).status, 2);
});

test("bin/agentpier runs operator commands with the bundled node and keeps their status", (t) => {
  const { launcher, installRoot } = installation(t);
  const result = run(launcher, ["tailscale", "--flag"]);
  assert.equal(result.status, 3);
  assert.equal(result.stdout.trim(), `TAILSCALE ["--flag"] ${installRoot}`);
});

test("~/.local/bin/agentpier links to the launcher and works through the link", (t) => {
  const { launcher, home, installRoot } = installation(t);
  const linked = linkLauncher({ launcher, home, env: { PATH: "/usr/bin" } });
  const link = path.join(home, ".local/bin/agentpier");
  assert.deepEqual(linked, { link, linked: true, onPath: false });
  assert.equal(fs.readlinkSync(link), launcher);
  assert.equal(run(link, ["--version"]).stdout.trim(), "9.9.9");
  assert.equal(run(link, ["tailscale"]).stdout.trim(), `TAILSCALE [] ${installRoot}`);
  assert.equal(
    linkLauncher({ launcher, home, env: { PATH: path.dirname(link) } }).onPath,
    true,
  );
  // The operator commands then name `agentpier`; without the link the full path.
  const env = { AGENTPIER_INSTALL_ROOT: installRoot };
  assert.equal(launcherCommand({ env, home }), "agentpier");
  assert.equal(operatorCommand("tailscale", "", { env, home }), "agentpier tailscale");
  fs.rmSync(link);
  assert.equal(
    operatorCommand("serviceInstall", "", { env, home }),
    `${launcher} service install`,
  );
  assert.equal(
    operatorCommand("setupCode", "", { env, home, bare: true }),
    "agentpier setup-code",
  );
});

test("a foreign ~/.local/bin/agentpier stays untouched", (t) => {
  const { launcher, home } = installation(t);
  const link = path.join(home, ".local/bin/agentpier");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.writeFileSync(link, "#!/bin/sh\necho mine\n");
  assert.equal(linkLauncher({ launcher, home, env: {} }).linked, false);
  assert.equal(fs.readFileSync(link, "utf8"), "#!/bin/sh\necho mine\n");
  fs.rmSync(link);
  fs.symlinkSync("/usr/bin/true", link);
  assert.equal(linkLauncher({ launcher, home, env: {} }).linked, false);
  assert.equal(fs.readlinkSync(link), "/usr/bin/true");
});

test("a source checkout names the npm scripts", () => {
  assert.deepEqual(operatorCommands({ env: {} }), {
    tailscale: "npm run tailscale",
    serviceInstall: "npm run service:install",
    start: "npm start",
    setupCode: "npm run setup-code",
    remoteEnable: "npm run remote -- enable --accept-plain-http",
  });
});

test("the command line resolves help, version, commands and errors", () => {
  assert.deepEqual(resolveCommand([]), { kind: "help" });
  assert.deepEqual(resolveCommand(["-V"]), { kind: "version" });
  assert.deepEqual(resolveCommand(["service", "install"]), {
    kind: "run",
    script: "scripts/service.mjs",
    args: ["install"],
  });
  assert.equal(resolveCommand(["tailscale", "--help"]).kind, "help");
  assert.equal(resolveCommand(["nope"]).kind, "error");
  const calls = [];
  assert.equal(
    cliMain(["remote", "status"], {
      run: (script, args) => (calls.push([script, args]), { status: 0 }),
      print: () => {},
    }),
    0,
  );
  assert.deepEqual(calls, [["scripts/remote.mjs", ["status"]]]);
  assert.equal(cliMain(["x"], { printError: () => {} }), 2);
  assert.equal(
    cliMain(["tailscale"], { run: () => ({ status: null, signal: "SIGINT" }) }),
    130,
  );
});
