import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runService, servicePath } from "../../scripts/service.mjs";
import { refreshInstallation } from "../../server/features/operations/installation-refresh.js";
import { installLauncher } from "../../server/features/operations/release-activation.js";

const unitPath = (text) =>
  JSON.parse(
    text
      .split("\n")
      .find((line) => line.startsWith('Environment="PATH='))
      .slice(12),
  )
    .slice(5)
    .split(":");

// A release installation with a service whose PATH holds the installer's
// temporary directory and Homebrew, as 2.22.0 wrote it on Linux.
function release(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ap-service-path-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const installRoot = path.join(root, "install"),
    dataDir = path.join(root, "data"),
    home = path.join(root, "home"),
    current = path.join(installRoot, "releases/1.0.0");
  fs.mkdirSync(path.join(current, "dist"), { recursive: true });
  fs.mkdirSync(path.join(current, "bin"), { recursive: true });
  fs.writeFileSync(path.join(current, "dist/index.html"), "fixture");
  fs.symlinkSync("releases/1.0.0", path.join(installRoot, "current"));
  fs.mkdirSync(dataDir);
  const installerTemp = path.join(root, "tmp.installer");
  fs.mkdirSync(installerTemp);
  const env = {
    PATH: [installerTemp, "/opt/homebrew/bin", "/usr/bin", "/bin"].join(":"),
    AGENTPIER_INSTALL_ROOT: installRoot,
    AGENTPIER_DATA_DIR: dataDir,
    AGENTPIER_RELEASE_CHANNEL: "stable",
    TMPDIR: root,
  };
  return { root, installRoot, dataDir, home, env, installerTemp };
}

test("the service PATH holds stable directories only, Homebrew only on macOS", (t) => {
  const { home, env, installRoot, installerTemp } = release(t);
  const nodeDirectory = path.join(installRoot, "current/bin");
  const linux = servicePath({
    env,
    platform: "linux",
    home,
    nodeDirectory,
    installRoot,
  }).split(":");
  assert.ok(!linux.includes(installerTemp));
  assert.ok(!linux.some((entry) => entry.startsWith("/opt/homebrew")));
  // The fixture home lives under the OS temp dir on Linux runners; only foreign
  // temp directories must not reach the unit.
  const own = (entry) => entry.startsWith(home) || entry.startsWith(installRoot);
  assert.ok(!linux.some((entry) => entry.startsWith("/tmp") && !own(entry)));
  for (const entry of [
    nodeDirectory,
    path.join(home, ".local/bin"),
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ])
    assert.ok(linux.includes(entry), entry);
  const mac = servicePath({
    env,
    platform: "darwin",
    home,
    nodeDirectory,
    installRoot,
  }).split(":");
  assert.ok(mac.includes("/opt/homebrew/bin"));
  assert.ok(!mac.includes(installerTemp));
  // A directory of a versioned release would vanish with its cleanup.
  const versioned = servicePath({
    env: { PATH: path.join(installRoot, "releases/1.0.0/bin") },
    platform: "linux",
    home,
    installRoot,
  });
  assert.ok(!versioned.includes("releases"));
});

test("installing the Linux service writes no temporary or Homebrew directory", async (t) => {
  const { home, env, dataDir, installerTemp, installRoot } = release(t);
  await runService({
    action: "install",
    platform: "linux",
    home,
    env,
    config: { dataDir, port: 4380 },
    run: () => "",
    log: () => {},
  });
  const file = path.join(home, ".config/systemd/user/dev.agentpier.server.service");
  const entries = unitPath(fs.readFileSync(file, "utf8"));
  assert.ok(!entries.includes(installerTemp));
  assert.ok(!entries.some((entry) => entry.startsWith("/opt/homebrew")));
  assert.ok(entries.includes(path.join(installRoot, "current/bin")));
});

test("a server start rewrites a stale unit of its own installation and links the command", async (t) => {
  const { home, env, dataDir, installerTemp, installRoot } = release(t);
  const calls = [];
  await runService({
    action: "install",
    platform: "linux",
    home,
    env,
    config: { dataDir, port: 4380 },
    run: () => "",
    log: () => {},
  });
  const file = path.join(home, ".config/systemd/user/dev.agentpier.server.service");
  // As 2.22.0 left it: the installer's temporary directory in PATH.
  const stale = fs
    .readFileSync(file, "utf8")
    .replace(
      /Environment="PATH=/,
      `Environment="PATH=${installerTemp}:/opt/homebrew/bin:`,
    );
  fs.writeFileSync(file, stale);
  installLauncher({ installRoot, dataDir });
  // The server runs with the service's environment, which lacks nothing it keeps.
  const result = refreshInstallation({
    env: { ...env, PATH: `${installerTemp}:/usr/bin:/bin` },
    home,
    platform: "linux",
    run: (command, args) => calls.push([command, ...args]),
    log: (line) => assert.fail(line),
    loginPath: () => ({ state: "onPath" }),
  });
  assert.equal(result.service, true);
  assert.deepEqual(calls, [["systemctl", "--user", "daemon-reload"]]);
  const text = fs.readFileSync(file, "utf8");
  assert.ok(!unitPath(text).includes(installerTemp));
  assert.ok(!text.includes("/opt/homebrew"));
  assert.match(text, /AGENTPIER_RELEASE_CHANNEL=stable/);
  assert.equal(result.link.linked, true);
  assert.equal(
    fs.readlinkSync(path.join(home, ".local/bin/agentpier")),
    path.join(installRoot, "bin/agentpier"),
  );
  // Unchanged afterwards: no further reload.
  calls.length = 0;
  assert.equal(
    refreshInstallation({
      env,
      home,
      platform: "linux",
      run: () => calls.push(1),
      loginPath: () => ({ state: "onPath" }),
    }).service,
    false,
  );
  assert.deepEqual(calls, []);
});

test("a server start leaves another installation's service alone", async (t) => {
  const { home, env, dataDir } = release(t);
  const file = path.join(home, ".config/systemd/user/dev.agentpier.server.service");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "# someone else\n[Service]\n");
  const logs = [];
  const result = refreshInstallation({
    env: { ...env, AGENTPIER_DATA_DIR: dataDir },
    home,
    platform: "linux",
    run: () => assert.fail("no systemctl"),
    log: (line) => logs.push(line),
  });
  assert.equal(result.service, false);
  assert.equal(result.link, null);
  assert.equal(fs.readFileSync(file, "utf8"), "# someone else\n[Service]\n");
  assert.equal(fs.existsSync(path.join(home, ".local/bin/agentpier")), false);
  assert.equal(logs.length, 1);
});

test("agentpier service install from a shell keeps the service's channel and proxy", async (t) => {
  const { home, env, dataDir } = release(t);
  const options = {
    action: "install",
    platform: "linux",
    home,
    config: { dataDir, port: 4380 },
    run: () => "",
    log: () => {},
  };
  await runService({ ...options, env: { ...env, HTTPS_PROXY: "http://proxy:3128" } });
  const { AGENTPIER_RELEASE_CHANNEL: _channel, ...shell } = env;
  await runService({ ...options, env: shell });
  const text = fs.readFileSync(
    path.join(home, ".config/systemd/user/dev.agentpier.server.service"),
    "utf8",
  );
  assert.match(text, /AGENTPIER_RELEASE_CHANNEL=stable/);
  assert.match(text, /HTTPS_PROXY=http:\/\/proxy:3128/);
});

test("the macOS LaunchAgent PATH has no temporary directory", async (t) => {
  const { home, env, dataDir, installerTemp } = release(t);
  await runService({
    action: "install",
    platform: "darwin",
    home,
    env,
    uid: 501,
    config: { dataDir, port: 4380 },
    run: () => "",
    log: () => {},
  });
  const plist = fs.readFileSync(
    path.join(home, "Library/LaunchAgents/dev.agentpier.server.plist"),
    "utf8",
  );
  const value = plist.match(/<key>PATH<\/key><string>([^<]*)<\/string>/)[1];
  assert.ok(!value.split(":").includes(installerTemp));
  assert.ok(value.split(":").includes("/opt/homebrew/bin"));
});
