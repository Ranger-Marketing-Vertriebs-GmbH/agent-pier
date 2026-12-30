import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import * as provider from "../../server/features/clis/opencode/provider.js";
import { prepareRequests } from "../../server/features/requests/request-launch.js";

// What an OpenCode launch adds to the inline configuration: the shell that hides the
// launch's secrets from the agent, and no permission rule.
const SECRETS = {
  OPENCODE_SERVER_PASSWORD: "server",
  AGENTPIER_REQUEST_FILE: "/private/request",
  AGENTPIER_REQUEST_TOKEN: "request",
  AGENTPIER_NATIVE_BINDING_FILE: "/private/binding",
  AGENTPIER_NATIVE_BINDING_TOKEN: "binding",
  AGENTPIER_AGENTBUS_CAPABILITY_FILE: "/private/capability",
};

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
    broker,
    config,
    async prepare({ args = [], env = {}, id = "s1", ...extra } = {}) {
      const launch = await prepareRequests(broker, {
        id,
        account: { id: "a", tool: "opencode" },
        cwd: root,
        launch: {
          command: "/opt/opencode",
          ...extra,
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

test("the agent's shell does not get the provider key the launch passes", async (t) => {
  const f = setup(t);
  const description = {
    kind: "endpoint",
    providerKey: "agentpier-endpoint",
    endpoints: { responses: "http://127.0.0.1:1/v1" },
    auth: { keyEnv: "SOME_PROVIDER_KEY" },
    route: { source: "chatCompletions" },
    selection: { id: "vendor" },
    model: { modelId: "m", label: "M" },
  };
  const secret = { apiKey: "key-1" };
  const env = { XDG_CONFIG_HOME: path.join(f.root, "config"), OTHER_KEY: "o" };
  for (const kind of ["endpointLaunch", "catalogLaunch"]) {
    const launch = provider[kind](
      { args: [], env: { ...env, SOME_PROVIDER_KEY: "key-1" } },
      {
        description,
        secret,
        connectionName: "c",
        metadata: {},
        endpoint: {},
        selection: description.selection,
        model: description.model,
        env,
      },
    );
    const { launch: prepared, inline } = await f.prepare({ id: kind, ...launch });
    // OpenCode itself reads it.
    assert.equal(prepared.env.SOME_PROVIDER_KEY, "key-1");
    const output = execFileSync(inline.shell, ["-c", "env"], {
      env: prepared.env,
      encoding: "utf8",
    });
    assert.ok(!output.includes("key-1"), kind);
    assert.match(output, /^OTHER_KEY=o$/m);
  }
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

test("a pipeline stage gets the shell and nothing else of the approval relay", async (t) => {
  const f = setup(t);
  const stage = (tool, launch) =>
    prepareRequests(f.broker, {
      id: "stage",
      account: { id: "a", tool },
      cwd: f.root,
      launch,
      headless: true,
    });
  const env = {
    HOME: f.root,
    XDG_CONFIG_HOME: path.join(f.root, "config"),
    SHELL: "/bin/bash",
    OPENCODE_CONFIG_CONTENT: '{"model":"a/b"}',
    KEY: "secret",
  };
  const launch = { command: "/opt/opencode", args: ["run"], env, keyVariable: "KEY" };
  const { env: prepared, ...rest } = await stage("opencode", launch);
  const { env: _env, ...same } = launch;
  assert.deepEqual(rest, same);
  const { shell, ...config } = JSON.parse(prepared.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(config, { model: "a/b" });
  assert.deepEqual(
    { ...prepared, OPENCODE_CONFIG_CONTENT: "" },
    { ...env, OPENCODE_CONFIG_CONTENT: "" },
  );
  const output = execFileSync(shell, ["-c", "env"], { env: prepared, encoding: "utf8" });
  assert.doesNotMatch(output, /secret|OPENCODE_CONFIG_CONTENT/);
  for (const tool of ["claude", "codex"]) assert.equal(await stage(tool, launch), launch);
});

test("no launch mode writes a permission rule", async (t) => {
  const f = setup(t);
  const permissions = [{ action: "shell", resource: "rm *", effect: "deny" }];
  const env = { OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: "a/b", permissions }) };
  for (const [index, args] of [[], ["--auto"]].entries()) {
    const own = await f.prepare({ id: `own${index}`, args, env });
    assert.deepEqual(own.inline, { model: "a/b", permissions, shell: own.inline.shell });
    const file = JSON.parse(
      fs.readFileSync(own.launch.env.AGENTPIER_REQUEST_FILE, "utf8"),
    );
    assert.deepEqual(file.args, args);
    const { inline } = await f.prepare({ id: `none${index}`, args });
    assert.deepEqual(Object.keys(inline), ["shell"]);
  }
});
