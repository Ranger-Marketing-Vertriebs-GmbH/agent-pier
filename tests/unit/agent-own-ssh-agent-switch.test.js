import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { agentShellEnv } from "../../server/features/assistants/agent-ssh-shell.js";
import { runtimeEnvironment } from "../../server/features/assistants/runtimes/openclaw/runtime-config.js";
import { hermesEnvironment } from "../../server/features/assistants/runtimes/hermes/hermes-environment.js";
import { RebuildChildren } from "../../server/features/craft/rebuild-children.js";
import { personal, setup, trusted } from "../helpers/agent-ssh-shell-fixture.js";
import { hostA } from "../helpers/ssh-session-agents-fixture.js";

const OWNER = "/owner/agent.sock";
const parts = {
  socketPath: "/tmp/a b/agent.sock",
  configPath: "/d/ssh_config",
  binDir: "/d/bin",
};

function sourced(text, env) {
  const file = path.join(os.tmpdir(), `own-agent-${process.pid}-${Date.now()}.sh`);
  fs.writeFileSync(file, text);
  try {
    return execFileSync(
      "/bin/sh",
      ["-c", `. "$1"; printf '%s' "$SSH_AUTH_SOCK"`, "sh", file],
      { env: { PATH: "/usr/bin:/bin", ...env }, encoding: "utf8" },
    );
  } finally {
    fs.rmSync(file, { force: true });
  }
}

test("on: shell-env.sh is today's text and keeps a preset socket", () => {
  const text = agentShellEnv(parts);
  assert.match(
    text,
    /^\[ -n "\$\{SSH_AUTH_SOCK\+x\}" \] \|\| export SSH_AUTH_SOCK='\/tmp\/a b\/agent.sock'$/m,
  );
  assert.equal(text, agentShellEnv({ ...parts, ownSshAgent: true }));
  assert.equal(sourced(text, { SSH_AUTH_SOCK: OWNER }), OWNER);
});

test("off: shell-env.sh sets the agent's socket unconditionally", () => {
  const text = agentShellEnv({ ...parts, ownSshAgent: false });
  assert.match(text, /^export SSH_AUTH_SOCK='\/tmp\/a b\/agent.sock'$/m);
  assert.equal(sourced(text, { SSH_AUTH_SOCK: OWNER }), "/tmp/a b/agent.sock");
});

test("the agent runtimes' environments never carry the server's SSH_AUTH_SOCK", () => {
  const parent = { PATH: "/usr/bin", SSH_AUTH_SOCK: OWNER };
  const paths = { home: "/h", tmp: "/t", state: "/s", config: "/c" };
  assert.equal(
    "SSH_AUTH_SOCK" in runtimeEnvironment(paths, "/usr/bin/node", parent),
    false,
  );
  const hermes = hermesEnvironment({
    agent: { home: os.tmpdir(), hermesHome: "/hh", tmp: "/t" },
    runtime: { pythonPath: "/usr/bin/python3" },
    parent,
  });
  assert.equal("SSH_AUTH_SOCK" in hermes, false);
});

test("the agent's shell-env.sh follows the switch when the agent starts or syncs", async (t) => {
  const s = setup(t);
  const a = s.add(personal(), [trusted(hostA)]);
  const file = () => path.join(s.folder(a), "shell-env.sh");
  await s.shell.refresh();
  assert.match(fs.readFileSync(file(), "utf8"), /\|\| export SSH_AUTH_SOCK=/);
  s.shell.ownSshAgent = () => false;
  await s.shell.refresh();
  assert.match(fs.readFileSync(file(), "utf8"), /^export SSH_AUTH_SOCK=/m);
  s.shell.ownSshAgent = () => true;
  await s.shell.refresh();
  assert.match(fs.readFileSync(file(), "utf8"), /\|\| export SSH_AUTH_SOCK=/);
});

function children(ownSshAgent) {
  const spawned = [];
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rebuild-children-"));
  const component = { directory: "/c", home: "/c/home" };
  const result = new RebuildChildren({
    dataDir,
    craft: {
      root: dataDir,
      component: () => component,
      writeConfig: () => {},
    },
    accounts: {
      get: (id) => ({ id }),
      environment: (_id, options) => ({
        PATH: "/usr/bin",
        ...(options?.ownSshAgent === false ? {} : { SSH_AUTH_SOCK: OWNER }),
      }),
    },
    clientFactory: async (options) => {
      spawned.push(options.env);
      return { alive: true, onExit() {}, close: async () => {} };
    },
    timers: { setTimeout: () => 0, clearTimeout() {} },
    idleMs: 1000,
    running: () => false,
    lost: () => {},
    ...(ownSshAgent ? { ownSshAgent } : {}),
  });
  return { result, spawned, dataDir };
}

test("the Craft builder child (an AI builder that runs commands) follows the switch", async (t) => {
  for (const [own, expected] of [
    [undefined, OWNER],
    [() => true, OWNER],
    [() => false, undefined],
  ]) {
    const f = children(own);
    t.after(() => fs.rmSync(f.dataDir, { recursive: true, force: true }));
    await f.result.use("account", "deep", async () => {});
    assert.equal(f.spawned[0].SSH_AUTH_SOCK, expected);
  }
});

test("a failing preference read fails the Craft child start, as a launch fails", async (t) => {
  const f = children(() => {
    throw Error("preferences unreadable");
  });
  t.after(() => fs.rmSync(f.dataDir, { recursive: true, force: true }));
  await assert.rejects(
    f.result.use("account", "deep", async () => {}),
    {
      status: 409,
      message: /preferences unreadable/,
    },
  );
  assert.equal(f.spawned.length, 0);
  assert.equal(f.result.size, 0);
});
