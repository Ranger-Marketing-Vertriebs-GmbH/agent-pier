import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { prepareRequests } from "../../server/features/requests/request-launch.js";

// What an OpenCode launch adds to the inline configuration: the shell that hides the
// launch's secrets from the agent, and the rule that has every tool call ask.
const SECRETS = {
  OPENCODE_SERVER_PASSWORD: "server",
  AGENTPIER_REQUEST_FILE: "/private/request",
  AGENTPIER_REQUEST_TOKEN: "request",
  AGENTPIER_NATIVE_BINDING_FILE: "/private/binding",
  AGENTPIER_NATIVE_BINDING_TOKEN: "binding",
  AGENTPIER_AGENTBUS_CAPABILITY_FILE: "/private/capability",
};
const ASK = { action: "*", resource: "*", effect: "ask" };

function setup(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-oc-shell-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const broker = {
    socketPath: path.join(root, "bridge.sock"),
    async claim(id) {
      const folder = path.join(root, "it's requests", id);
      fs.mkdirSync(folder, { recursive: true });
      return path.join(folder, `${id}.launch.json`);
    },
  };
  const config = path.join(root, "config/opencode");
  fs.mkdirSync(config, { recursive: true });
  return {
    root,
    config,
    async prepare({ args = [], env = {}, id = "s1" } = {}) {
      const launch = await prepareRequests(broker, {
        id,
        account: { id: "a", tool: "opencode" },
        cwd: root,
        launch: {
          command: "/opt/opencode",
          args,
          env: {
            PATH: "/usr/bin:/bin",
            HOME: root,
            XDG_CONFIG_HOME: path.join(root, "config"),
            SHELL: "/bin/bash",
            ...env,
          },
        },
      });
      const inline = JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT);
      return { launch, inline };
    },
  };
}

test("the agent's shell runs the user's own without the launch's secrets", async (t) => {
  const f = setup(t);
  const { launch, inline } = await f.prepare();
  const { shell } = inline;
  // OpenCode picks a shell's arguments by its name.
  assert.equal(path.basename(shell), "bash");
  assert.ok(shell.startsWith(`${path.dirname(launch.env.AGENTPIER_REQUEST_FILE)}/`));
  assert.equal(fs.statSync(shell).mode & 0o777, 0o700);
  const script = 'for a in "$@"; do echo "<$a>"; done; echo "$BASH_VERSION"; env; exit 3';
  let result;
  try {
    execFileSync(shell, ["-c", script, "name", "a  b", "it's"], {
      env: { ...launch.env, ...SECRETS, KEPT: "yes", AGENTPIER_SSH_CONFIG: "/ssh" },
      encoding: "utf8",
    });
  } catch (error) {
    result = error;
  }
  assert.equal(result.status, 3);
  const lines = result.stdout.split("\n");
  assert.deepEqual(lines.slice(0, 2), ["<a  b>", "<it's>"]);
  assert.match(lines[2], /^\d/);
  const names = lines.map((line) => line.split("=")[0]);
  for (const name of [...Object.keys(SECRETS), "OPENCODE_CONFIG_CONTENT"])
    assert.ok(!names.includes(name), name);
  for (const name of ["KEPT", "AGENTPIER_SSH_CONFIG", "PATH", "HOME", "SHELL"])
    assert.ok(names.includes(name), name);
  // The server and the terminal UI still get theirs.
  assert.ok(launch.env.AGENTPIER_REQUEST_TOKEN);
});

test("the shell the user configured for OpenCode is kept", async (t) => {
  const f = setup(t);
  const own = path.join(f.root, "my shell");
  fs.writeFileSync(own, '#!/bin/sh\necho "own $*"\n', { mode: 0o700 });
  fs.writeFileSync(path.join(f.config, "opencode.json"), '{"shell": "/bin/sh"}');
  fs.writeFileSync(
    path.join(f.config, "opencode.jsonc"),
    `{ // mine\n "shell": ${JSON.stringify(own)}, }`,
  );
  const run = ({ inline }) =>
    execFileSync(inline.shell, ["-c", "x"], { encoding: "utf8" });
  assert.equal(run(await f.prepare()), "own -c x\n");
  // By name, as OpenCode takes it too.
  fs.writeFileSync(path.join(f.config, "opencode.jsonc"), '{"shell": "sh"}');
  assert.equal(path.basename((await f.prepare({ id: "s2" })).inline.shell), "sh");
  // One that is not there, or an unreadable file: the login shell.
  fs.writeFileSync(path.join(f.config, "opencode.jsonc"), '{"shell": "/no/such"}');
  assert.equal(path.basename((await f.prepare({ id: "s3" })).inline.shell), "bash");
  const fish = { SHELL: "/opt/homebrew/bin/fish" };
  const { inline } = await f.prepare({ id: "s4", env: fish });
  assert.match(path.basename(inline.shell), /^(zsh|bash|sh)$/);
});

test("without --auto every tool call asks, before the configuration's own rules", async (t) => {
  const f = setup(t);
  const rule = { action: "agentpier_x", resource: "*", effect: "allow" };
  const env = {
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: "a/b", permissions: [rule] }),
  };
  const asking = await f.prepare({ env });
  // The last rule that matches decides.
  assert.deepEqual(asking.inline.permissions, [ASK, rule]);
  assert.equal(asking.inline.model, "a/b");
  const auto = await f.prepare({ id: "s2", args: ["--auto"], env });
  assert.deepEqual(auto.inline.permissions, [rule]);
  assert.equal(
    (await f.prepare({ id: "s3", args: ["--auto"] })).inline.permissions,
    undefined,
  );
  const file = JSON.parse(
    fs.readFileSync(auto.launch.env.AGENTPIER_REQUEST_FILE, "utf8"),
  );
  assert.deepEqual(file.args, ["--auto"]);
});
