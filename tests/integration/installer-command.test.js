import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupFixture } from "../helpers/setup-fixture.js";
import { commandNotes, installerMain } from "../../scripts/release-install.mjs";

test("setup links bin/agentpier into ~/.local/bin and reports it", async (t) => {
  const fixture = await setupFixture(t);
  const result = await fixture.install({}, { env: { PATH: "/usr/bin:/bin" } });
  const launcher = path.join(fixture.installRoot, "bin/agentpier");
  const link = path.join(fixture.temporary, ".local/bin/agentpier");
  assert.deepEqual(result.command, { launcher, link, linked: true, onPath: false });
  assert.equal(fs.readlinkSync(link), launcher);
  assert.match(fs.readFileSync(launcher, "utf8"), /agentpier-cli\.mjs/);
  assert.match(commandNotes(result)[0], /Add .*\.local\/bin to PATH/);
});

test("setup records the packages the dependency step installed", async (t) => {
  const fixture = await setupFixture(t);
  // tmux, Git and OpenSSH are there; ldconfig lacks the two optional libraries,
  // which apt-get then installs, as on a fresh Ubuntu 24.04.
  const installs = [];
  const run = async (command, args) => {
    if (command === "ldconfig")
      return { stdout: "\tlibc.so.6 (libc6) => /lib/libc.so.6\n" };
    if (args.includes("install")) installs.push(args);
    return { stdout: "fixture", stderr: "OpenSSH_9.6p1" };
  };
  const result = await fixture.install({}, { run, platform: "linux" });
  assert.deepEqual(
    installs.map((args) => args.slice(args.indexOf("install"))),
    [["install", "-y", "libgomp1", "libatomic1"]],
  );
  assert.deepEqual(result.installedDependencies, ["libgomp1", "libatomic1"]);
});

test("the installer prints a server failure in the operator's language", async () => {
  const { serverMessages } = await import("../../server/lib/i18n/de.js");
  const { problem } = await import("../../server/lib/storage.js");
  const failed = async (env) => {
    const lines = [];
    const status = await installerMain(["--install-root", "/i", "--data-dir", "/d"], {
      install: async () => {
        throw problem(serverMessages.releases.downloadFailed);
      },
      print: () => {},
      printError: (line) => lines.push(line),
      env,
    });
    assert.equal(status, 1);
    return lines[0];
  };
  assert.equal(await failed({ LANG: "C.UTF-8" }), "Release download failed.");
  assert.equal(
    await failed({ LANG: "de_DE.UTF-8" }),
    serverMessages.releases.downloadFailed,
  );
});

test("the installer names the command to use afterwards", async () => {
  const lines = [];
  const status = await installerMain(["--install-root", "/i", "--data-dir", "/d"], {
    install: async () => ({
      installRoot: "/i",
      dataDir: "/d",
      command: {
        launcher: "/i/bin/agentpier",
        link: "/h/.local/bin/agentpier",
        linked: true,
        onPath: true,
      },
    }),
    offer: async () => "skipped",
    print: () => {},
    printError: (line) => lines.push(line),
    platform: "darwin",
  });
  assert.equal(status, 0);
  assert.deepEqual(lines, [
    "AgentPier commands such as agentpier tailscale: run agentpier --help.",
  ]);
  assert.deepEqual(
    commandNotes({ command: { launcher: "/i/bin/agentpier", linked: false } }),
    ["AgentPier commands such as tailscale: run /i/bin/agentpier --help."],
  );
});
