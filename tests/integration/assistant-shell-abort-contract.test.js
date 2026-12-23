import test from "node:test";
import { contractTimeout } from "../helpers/contract-timeout.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { eventually, shellGateway } from "../helpers/assistant-shell-gateway.js";
import {
  alive,
  backgroundCommands,
  durableCommand,
  durableJobs,
  durableJobsSince,
  endedCommand,
  endWithSession,
  gone,
} from "../helpers/background-exec.js";
import { removeFromGateway } from "../../server/features/assistants/agent-deletion.js";

// What ends a shell agent's commands: `sessions.abort`, a reset or deletion of the
// session, the agent's deletion, a stop through the process list and a Gateway
// restart (docs/assistant-shell-qualification.md (h)). Every command writes its own
// pid into the test directory. A command still alive at the end is ended through the
// Gateway first (its session is deleted), so a durable one leaves no systemd unit or
// launchd job behind, and killed by its pid as the last resort.
const installed = process.env.AGENTPIER_SHELL_CONTRACT_RUNTIME;
const options = {
  skip: !installed && "set AGENTPIER_SHELL_CONTRACT_RUNTIME",
  timeout: contractTimeout(300000),
};

async function gateway(t, prefix) {
  const gw = await shellGateway(t, installed, { prefix });
  const started = [];
  const sleepers = [];
  t.after(() => {
    for (const pid of started) if (alive(pid)) process.kill(pid, "SIGKILL");
  });
  let n = 0;
  // Starts `sleep` through exec in a new turn; resolves once its pid is known.
  gw.sleeper = async (args = {}, agentId = "main") => {
    const file = path.join(gw.dataDir, `sleeper-${++n}.pid`);
    const run = await gw.send(
      `sleep-${n}`,
      { command: `echo $$ > ${file}; exec sleep 300`, ...args },
      agentId,
    );
    const pid = Number(
      await eventually(() => fs.existsSync(file) && fs.readFileSync(file, "utf8").trim()),
    );
    assert.ok(pid > 0, "the command started");
    started.push(pid);
    sleepers.push({ run, pid });
    return { run, pid };
  };
  // Ends what is still running through the Gateway, while it answers.
  gw.cleanup = async () => {
    for (const { run, pid } of sleepers)
      await endWithSession(gw.client, run.session.key, pid);
  };
  gw.abort = (run) =>
    gw.client.call("sessions.abort", { key: run.session.key, runId: run.runId });
  return gw;
}

test(
  "an abort ends a running foreground exec, but not a background one; a reset ends it",
  options,
  async (t) => {
    const gw = await gateway(t, "shell-abort-");
    const tools = ["session_status", "exec", "process"];
    await gw.configure({
      tools: { allow: tools, exec: { mode: "deny" } },
      agents: { entries: { main: { tools: { allow: tools, exec: { mode: "full" } } } } },
    });
    try {
      // A background session outlives its turn and the abort of the next one; no
      // Gateway RPC reaches the agent's own `process` tool (tools.invoke answers
      // "Tool not available: process").
      const background = await gw.sleeper({ background: true });
      const settled = await gw.settle(background.run);
      assert.match(settled.result, /Command still running/);
      const foreground = await gw.sleeper();
      await gw.abort(foreground.run);
      assert.ok(await gone(foreground.pid), "the abort kills the foreground command");
      assert.equal(alive(background.pid), true);
      const invoked = await gw.client.call("tools.invoke", {
        name: "process",
        args: { action: "list" },
        sessionKey: background.run.session.key,
      });
      assert.deepEqual([invoked.ok, invoked.error?.code], [false, "not_found"]);
      // Up to 2026.11.6 it outlived the session's reset too. 2026.11.13 stops the
      // session's background commands with it (session-reset-cleanup
      // stopSessionExecProcesses; #208578), 2026.12.18 its durable ones as well.
      await gw.client.call("sessions.reset", { key: background.run.session.key });
      assert.ok(await gone(background.pid), "a reset ends background exec");
    } finally {
      await gw.cleanup();
    }
  },
);

// Since 2026.12.18 a background command without a pty is a durable process wherever
// the host can run one (bash-process-durable canStartDurableExecProcess; the former
// `durable: true` parameter is gone and nothing in the configuration switches it
// off): a systemd user unit on Linux with systemd 250 or newer and a user session, a
// launchd job on macOS in an Aqua login session. Such a command survives the Gateway
// (and with it a stop or update of AgentPier), the next Gateway adopts it, and it
// ends with its session's reset or deletion, its agent's deletion or a stop
// through the session's process list. Elsewhere (a container without systemd, a
// macOS session that is not Aqua) the Gateway owns the command and a restart ends
// it: a Gateway stop waits for background sessions while draining, so AgentPier ends
// it with SIGKILL after its grace; on Linux OpenClaw's spawn broker terminates
// every child it owns once the Gateway disconnects, and since 2026.11.2 (its
// @openclaw/proc-safe process supervision) a restart ends them on macOS too.
test(
  "a restart ends background exec the Gateway owns; a durable one survives it, is adopted and ends with its session or agent",
  options,
  async (t) => {
    const gw = await gateway(t, "shell-restart-");
    const before = durableJobs();
    const tools = ["session_status", "exec", "process"];
    const shell = { tools: { allow: tools, exec: { mode: "full" } } };
    const other = await gw.agent("other");
    await gw.configure({
      tools: { allow: tools, exec: { mode: "deny" } },
      agents: { entries: { main: shell, [other]: shell } },
    });
    try {
      // One command per way to end it, started before the restart.
      const started = {};
      for (const [name, agentId] of [
        ["reset", "main"],
        ["deleted", "main"],
        ["stopped", "main"],
        ["agent", other],
      ]) {
        const command = await gw.sleeper({ background: true }, agentId);
        assert.match((await gw.settle(command.run)).result, /Command still running/);
        started[name] = { ...command, key: command.run.session.key };
      }
      const all = Object.values(started);
      const durable = durableCommand(started.reset.pid);
      t.diagnostic(
        `background exec on this host: ${durable ? "durable" : "owned by the Gateway"}`,
      );
      assert.deepEqual(
        all.map(({ pid }) => durableCommand(pid)),
        all.map(() => durable),
      );
      await gw.runtime.restart();
      if (!durable) {
        for (const { pid } of all)
          assert.ok(await gone(pid), "a restart ends background exec");
        return;
      }
      // Still the same processes, well after the old Gateway is gone.
      await delay(3000);
      for (const { pid } of all)
        assert.equal(alive(pid), true, "a durable command survives the restart");
      // The new Gateway adopted them: each session lists its command as running.
      for (const { key } of all) {
        const [command] = await backgroundCommands(gw.client, key);
        assert.deepEqual([command?.status, command?.canStop], ["running", true], key);
      }
      await gw.client.call("sessions.reset", { key: started.reset.key });
      assert.ok(await gone(started.reset.pid), "a reset ends an adopted command");
      await gw.client.call("sessions.delete", {
        key: started.deleted.key,
        deleteTranscript: true,
      });
      assert.ok(await gone(started.deleted.pid), "a deleted session ends its command");
      // The Control UI's stop, which AgentPier sends for an agent switched to Off
      // (runtimes/openclaw/background-stop.js).
      const listed = await gw.client.call("sessions.processes.list", {
        key: started.stopped.key,
      });
      const [command] = listed.processes;
      assert.deepEqual(
        await gw.client.call("sessions.processes.stop", {
          key: started.stopped.key,
          sessionId: listed.sessionId,
          processId: command.processId,
          instanceId: command.instanceId,
        }),
        { requested: true },
      );
      assert.ok(await gone(started.stopped.pid), "a stop ends an adopted command");
      // The row follows the process: about 25 ms later on systemd, about 280 ms on
      // launchd (tests/helpers/background-exec.js endedCommand).
      const stopped = await endedCommand(gw.client, started.stopped.key);
      assert.deepEqual([stopped.status, stopped.exitReason], ["killed", "manual-cancel"]);
      // AgentPier's permanent delete of an agent: OpenClaw's agents.delete.
      assert.equal(alive(started.agent.pid), true);
      await removeFromGateway(gw.runtime, other);
      assert.ok(await gone(started.agent.pid), "a deleted agent ends its commands");
      // Every way to end a durable command also removed its unit or job.
      assert.deepEqual(await durableJobsSince(before), []);
    } finally {
      await gw.cleanup();
    }
  },
);

test(
  "without the process tool exec cannot background, so an abort ends it",
  options,
  async (t) => {
    const gw = await gateway(t, "shell-abort-noprocess-");
    const tools = ["session_status", "exec"];
    await gw.configure({
      tools: { allow: tools, exec: { mode: "deny" } },
      agents: { entries: { main: { tools: { allow: tools, exec: { mode: "full" } } } } },
    });
    // background: true falls back to running in the turn (processToolAvailabilityRef).
    const { run, pid } = await gw.sleeper({ background: true });
    await delay(1500);
    await gw.abort(run);
    assert.ok(await gone(pid), "the abort kills the command");
  },
);
