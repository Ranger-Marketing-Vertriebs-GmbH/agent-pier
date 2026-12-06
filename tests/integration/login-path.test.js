import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupFixture } from "../helpers/setup-fixture.js";
import { installerMain } from "../../scripts/release-install.mjs";
import {
  PATH_BLOCK_START,
  PATH_LINE,
  ensureLoginPath,
  loginShellPath,
  profileFile,
} from "../../server/features/operations/login-path.js";
import { refreshInstallation } from "../../server/features/operations/installation-refresh.js";
import { installLauncher } from "../../server/features/operations/release-activation.js";
import { runService } from "../../scripts/service.mjs";

// A login shell whose PATH is `value`; it never runs a real shell or reads a profile.
const shellPrinting = (value) => () => ({ status: 0, stdout: value });

test("a zsh login without ~/.local/bin gets one marked block in ~/.zprofile", async (t) => {
  const { temporary: home } = await setupFixture(t);
  const profile = path.join(home, ".zprofile");
  fs.writeFileSync(profile, "eval $(brew shellenv)");
  const env = { SHELL: "/bin/zsh", HOME: home };
  const run = shellPrinting("/usr/bin:/bin");
  assert.deepEqual(ensureLoginPath({ home, env, run }), {
    state: "added",
    file: profile,
    shell: "/bin/zsh",
  });
  assert.equal(ensureLoginPath({ home, env, run }).state, "present");
  const text = fs.readFileSync(profile, "utf8");
  assert.ok(text.startsWith("eval $(brew shellenv)\n\n"));
  assert.equal(text.split(PATH_BLOCK_START).length, 2);
  assert.ok(text.includes(`\n${PATH_LINE}\n`));
});

test("the added line puts ~/.local/bin on PATH once, in sh syntax", async (t) => {
  const { temporary: home } = await setupFixture(t);
  const { spawnSync } = await import("node:child_process");
  const once = (start) =>
    spawnSync("/bin/sh", ["-c", `PATH='${start}'; ${PATH_LINE}; printf %s "$PATH"`], {
      env: { HOME: home },
      encoding: "utf8",
    }).stdout;
  assert.equal(once("/usr/bin:/bin"), `${home}/.local/bin:/usr/bin:/bin`);
  assert.equal(once(`/usr/bin:${home}/.local/bin`), `/usr/bin:${home}/.local/bin`);
});

test("a login shell that has ~/.local/bin already is left alone", async (t) => {
  const { temporary: home } = await setupFixture(t);
  const env = { SHELL: "/bin/bash" };
  const result = ensureLoginPath({
    home,
    env,
    run: shellPrinting(`/usr/bin:${home}/.local/bin`),
  });
  assert.deepEqual(result, { state: "onPath" });
  for (const file of [".bash_profile", ".profile", ".zprofile"])
    assert.equal(fs.existsSync(path.join(home, file)), false);
});

test("bash uses its existing profile; fish and the opt-out only get advice", async (t) => {
  const { temporary: home } = await setupFixture(t);
  assert.equal(profileFile("/bin/bash", home), path.join(home, ".bash_profile"));
  fs.writeFileSync(path.join(home, ".profile"), "# mine\n");
  assert.equal(profileFile("/usr/bin/bash", home), path.join(home, ".profile"));
  const run = shellPrinting("/usr/bin");
  const fish = ensureLoginPath({ home, env: { SHELL: "/opt/homebrew/bin/fish" }, run });
  assert.equal(fish.state, "advise");
  assert.equal(fish.line, "fish_add_path ~/.local/bin");
  const optOut = ensureLoginPath({
    home,
    env: { SHELL: "/bin/zsh" },
    change: false,
    run,
  });
  assert.deepEqual(optOut, {
    state: "advise",
    file: path.join(home, ".zprofile"),
    line: PATH_LINE,
    shell: "/bin/zsh",
  });
  assert.equal(fs.existsSync(path.join(home, ".zprofile")), false);
  assert.equal(fs.readFileSync(path.join(home, ".profile"), "utf8"), "# mine\n");
});

test("a failing or missing login shell tells nothing", () => {
  assert.equal(loginShellPath({ shell: "", home: "/h" }), null);
  assert.equal(
    loginShellPath({ shell: "/bin/zsh", home: "/h", run: () => ({ status: 1 }) }),
    null,
  );
});

test("the installer adds the PATH block and says how to use agentpier now", async (t) => {
  const fixture = await setupFixture(t);
  const home = fixture.temporary;
  const run = async (args, env) => {
    const lines = [];
    const status = await installerMain(args, {
      install: () => fixture.install({}, { env: { PATH: "/usr/bin:/bin" } }),
      offer: async () => "skipped",
      print: () => {},
      printError: (line) => lines.push(line),
      platform: "darwin",
      home,
      env,
      loginPath: (options) =>
        ensureLoginPath({ ...options, run: shellPrinting("/usr/bin") }),
    });
    assert.equal(status, 0);
    return lines;
  };
  const base = ["--install-root", fixture.installRoot, "--data-dir", fixture.dataDir];
  const optOut = await run([...base, "--no-path-change"], { SHELL: "/bin/zsh" });
  assert.equal(fs.existsSync(path.join(home, ".zprofile")), false);
  assert.ok(optOut.some((line) => line.includes(PATH_LINE)));
  assert.ok(!optOut.some((line) => /new login shell/.test(line)));
  const lines = await run(base, { SHELL: "/bin/zsh" });
  assert.match(lines[0], /Added .*\.local\/bin to PATH in .*\.zprofile/);
  assert.match(lines[1], /exec \$SHELL -l/);
  assert.match(lines[1], /\.local\/bin\/agentpier --help/);
  assert.ok(fs.readFileSync(path.join(home, ".zprofile"), "utf8").includes(PATH_LINE));
});

test("a server start only advises and never edits a profile", async (t) => {
  const fixture = await setupFixture(t);
  const home = fixture.temporary;
  await fixture.install({}, { env: { PATH: "/usr/bin:/bin" }, platform: "linux" });
  installLauncher({ installRoot: fixture.installRoot, dataDir: fixture.dataDir });
  const env = {
    AGENTPIER_INSTALL_ROOT: fixture.installRoot,
    AGENTPIER_DATA_DIR: fixture.dataDir,
    PATH: "/usr/bin:/bin",
  };
  // This installation's own (fixture) service, so the server start makes the link.
  await runService({
    action: "install",
    platform: "linux",
    home,
    env,
    config: { dataDir: fixture.dataDir, port: 4380 },
    run: () => "",
    log: () => {},
  });
  const logs = [];
  const result = refreshInstallation({
    env,
    home,
    platform: "linux",
    run: () => "",
    log: (line) => logs.push(line),
    shell: "/bin/zsh",
    loginPath: (options) =>
      ensureLoginPath({ ...options, run: shellPrinting("/usr/bin") }),
  });
  assert.equal(result.link?.linked, true);
  assert.equal(fs.existsSync(path.join(home, ".zprofile")), false);
  assert.ok(logs.some((line) => line.includes(PATH_LINE)));
});

test("--no-path-change passes from setup through both shell entry points", async () => {
  const { execFileSync } = await import("node:child_process");
  const { installerArguments, resolveSetupOptions } =
    await import("../../scripts/setup-options.mjs");
  const options = resolveSetupOptions(["--no-path-change"], {
    home: "/h",
    env: {},
    platform: "darwin",
    arch: "arm64",
  });
  assert.ok(installerArguments(options, "1.2.3").includes("--no-path-change"));
  const bootstrap = path.resolve("scripts/install-bootstrap.sh");
  for (const call of [
    "validate_setup_options --no-path-change",
    "validate_installer_options --install-root /a --data-dir /b --no-path-change",
  ])
    execFileSync("/bin/sh", ["-c", `. "${bootstrap}"; ${call}`], { env: { HOME: "/h" } });
});
