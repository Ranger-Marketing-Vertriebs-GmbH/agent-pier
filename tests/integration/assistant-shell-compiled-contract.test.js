import test from "node:test";
import { contractTimeout } from "../helpers/contract-timeout.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { listTree } from "../helpers/assistant-shell-gateway.js";
import {
  compiledShell,
  confirmFull,
  ownerProgram,
} from "../helpers/assistant-shell-compiled.js";
import { eventually } from "../helpers/assistant-shell-gateway.js";
import { backgroundMethod } from "../../server/features/assistants/team-plugin/background-commands.js";
import {
  alive,
  durableCommand,
  endedCommand,
  endWithSession,
  gone,
} from "../helpers/background-exec.js";
import { runtimeFor } from "../../server/features/assistants/runtimes/runtime-for.js";
import { appears } from "../helpers/file-appears.js";

// Unlike assistant-shell-contract.test.js, which patches tools.exec by hand to
// qualify OpenClaw (docs/assistant-shell-qualification.md), this contract drives
// AgentPier's own path in team mode: the start compile, level changes through
// AssistantService, approval intake and the owner's decisions through
// AssistantWorkflows, and the allowlist. Every command touches only the test's own
// temporary directory; the owner account is simulated there.
const installed = process.env.AGENTPIER_SHELL_CONTRACT_RUNTIME;
const options = {
  skip: !installed && "set AGENTPIER_SHELL_CONTRACT_RUNTIME",
  timeout: contractTimeout(400000),
};
const entryOf = async (h, agent) =>
  (await h.running()).agents.entries[h.store.getAssistant(agent.id).runtimeAgentId];

test(
  "approval: AgentPier's decisions and allowlist on the compiled path",
  options,
  async (t) => {
    const h = await compiledShell(t, installed, { prefix: "shell-compiled-approval-" });
    const { at, assistants } = h;
    const agent = h.create("Home");
    await assert.rejects(h.level(agent, "approval"), { status: 409 });
    await h.level(agent, "approval", { confirmShell: true });
    await h.runtime.start();
    await h.config.apply(agent.id);
    const entry = await entryOf(h, agent);
    assert.deepEqual(entry.tools.exec, {
      mode: "ask",
      strictInlineEval: true,
      pathPrepend: [h.owner.bin],
    });
    assert.ok((await h.running()).tools.allow.includes("exec"));
    const generation = h.runtime.generation;
    const state = (action) => h.workflows.get(action.id);

    // allow-once runs the command once; the same command asks again, deny never runs.
    const once = await h.send(agent, "once", `touch ${at("once")}`);
    const asked = await h.action(once);
    assert.ok(asked.payload.allowedDecisions.includes("allow-always"));
    assert.equal(h.workflows.project(asked).allowAlwaysByAgentPier, false);
    await h.decide(asked, "allow-once");
    await h.settle(once);
    assert.equal(await appears(at("once")), true);
    assert.deepEqual(
      [state(asked).state, state(asked).result],
      ["completed", { decision: "allow-once" }],
    );
    fs.rmSync(at("once"));
    const again = await h.send(agent, "again", `touch ${at("once")}`);
    const denied = await h.action(again);
    await h.decide(denied, "deny");
    const deniedTurn = await h.settle(again);
    assert.match(deniedTurn.result, /Exec denied/);
    assert.equal(fs.existsSync(at("once")), false);
    assert.equal(state(denied).state, "declined");

    // allow-always offered by OpenClaw: the next run of the command does not ask.
    const always = await h.send(agent, "always", `touch ${at("always")}`);
    await h.decide(await h.action(always), "allow-always");
    await h.settle(always);
    fs.rmSync(at("always"));
    await h.silent(await h.send(agent, "always-again", `touch ${at("always")}`));
    assert.equal(await appears(at("always")), true);
    const openclaw = (await assistants.allowlist.list(agent.id)).entries;
    t.diagnostic(`allowlist=${JSON.stringify(openclaw)}`);
    assert.equal(openclaw.length, 1);
    assert.equal(openclaw[0].source, "openclaw");
    assert.equal(openclaw[0].command, `touch ${at("always")}`);
    // Deleting it in AgentPier asks again.
    await h.idle();
    await assistants.allowlist.remove(agent.id, openclaw[0].id);
    fs.rmSync(at("always"));
    const removed = await h.send(agent, "removed", `touch ${at("always")}`);
    await h.decide(await h.action(removed), "deny");
    await h.settle(removed);
    assert.equal(fs.existsSync(at("always")), false);

    // A user-owned program: OpenClaw withholds allow-always, AgentPier answers it with
    // allow-once and a program-path entry; other arguments then run unasked.
    const mark = ownerProgram(h, "mark", 'touch "$1"');
    const owned = await h.send(agent, "owned", `mark ${at("m1")}`);
    const fallback = await h.action(owned);
    assert.deepEqual(fallback.payload.allowedDecisions, ["allow-once", "deny"]);
    const projected = h.workflows.project(fallback);
    assert.equal(projected.allowAlwaysByAgentPier, true);
    assert.deepEqual(projected.allowAlwaysPlan, {
      kind: "paths",
      paths: [mark],
      writable: [mark],
    });
    await h.decide(fallback, "allow-always");
    const ownedTurn = await h.settle(owned);
    t.diagnostic(`owned result=${ownedTurn.result?.slice(0, 300)}`);
    assert.equal(await appears(at("m1")), true);
    const written = state(fallback).result;
    assert.equal(written.decision, "allow-always");
    assert.equal(written.resolvedAs, "allow-once");
    assert.equal(written.allowlist.written, true);
    await h.silent(await h.send(agent, "owned-other", `mark ${at("m2")}`));
    assert.equal(fs.existsSync(at("m2")), true, "other arguments run unasked");
    const ours = (await assistants.allowlist.list(agent.id)).entries;
    assert.deepEqual(
      ours.map((e) => [e.source, e.kind, e.pattern, e.argPattern]),
      [["agentpier", "program", mark, undefined]],
    );
    const answered = h.audit.filter((e) => e.action === "assistant.answered");
    assert.equal(answered.at(-1).details.allowlist, "written");

    // An interpreter: no program entry, but "Always allow" remembers exactly this
    // command (AGENTPIER-276, exec-remembered.js); any other command asks again.
    const node = fs.realpathSync(path.join(installed, "node/bin/node"));
    fs.writeFileSync(
      at("mark.js"),
      "require('fs').writeFileSync(process.argv[2], '');\n",
    );
    const script = (name) => `${node} ${at("mark.js")} ${at(name)}`;
    const interpreted = await h.send(agent, "interpreter", script("n1"));
    const once2 = await h.action(interpreted);
    assert.deepEqual(h.workflows.project(once2).allowAlwaysPlan, {
      kind: "once",
      reason: "interpreter",
      program: node,
    });
    await h.decide(once2, "allow-always");
    await h.settle(interpreted);
    assert.equal(await appears(at("n1")), true);
    assert.equal(state(once2).result.allowlist.skipped, "interpreter");
    assert.equal(state(once2).result.allowlist.remembered, true);
    const reasked = await h.send(agent, "interpreter-again", script("n2"));
    await h.decide(await h.action(reasked), "deny");
    await h.settle(reasked);
    assert.equal(fs.existsSync(at("n2")), false);
    // The program entry from the first approval and the exact command of the second:
    // one entry per approval.
    const entries = (await assistants.allowlist.list(agent.id)).entries;
    assert.deepEqual(
      entries.map((e) => [e.source, e.kind, e.pattern]),
      [
        ["agentpier", "program", mark],
        ["agentpier", "command", ""],
      ],
    );
    assert.equal(entries[1].command, script("n1"));
    assert.equal(h.runtime.generation, generation, "no restart");
  },
);

test("full, off and the owner's environment on the compiled path", options, async (t) => {
  const h = await compiledShell(t, installed, { prefix: "shell-compiled-full-" });
  const { at } = h;
  const agent = h.create("Home");
  await assert.rejects(h.level(agent, "full", { confirmShell: true }), { status: 409 });
  await h.level(agent, "full", confirmFull);
  await h.runtime.start();
  await h.config.apply(agent.id);
  assert.deepEqual((await entryOf(h, agent)).tools.exec, {
    mode: "full",
    pathPrepend: [h.owner.bin],
  });
  const generation = h.runtime.generation;

  // Full runs unasked, as the owner: owner HOME and login PATH, no Gateway token.
  const out = at("probe.txt");
  const probe =
    `{ printf 'HOME=%s\\n' "$HOME"; printf 'PATH=%s\\n' "$PATH"; ` +
    `printf 'GH=%s\\n' "$(command -v gh)"; gh 2>/dev/null; ` +
    `env | cut -d= -f1 | grep '^OPENCLAW' | sort; } > ${out} 2>&1`;
  await h.silent(await h.send(agent, "probe", probe));
  const lines = fs.readFileSync(out, "utf8").trim().split("\n");
  t.diagnostic(`probe=${JSON.stringify(lines.filter((l) => !l.startsWith("PATH=")))}`);
  const value = (key) =>
    lines.find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1);
  assert.equal(value("HOME"), h.owner.home);
  assert.ok(value("PATH").split(":").includes(h.owner.bin));
  assert.equal(value("GH"), path.join(h.owner.bin, "gh"));
  assert.ok(lines.includes("fake-gh   user: fixture"), "gh reads the owner's login");
  const names = lines.filter((l) => /^OPENCLAW[A-Z0-9_]*$/.test(l));
  assert.equal(names.includes("OPENCLAW_GATEWAY_TOKEN"), false);
  assert.equal(names.includes("OPENCLAW_HOME"), false);
  // The Gateway keeps its state private and writes nothing into the owner's HOME.
  const approvals = await h.runtime.client.call("exec.approvals.get", {});
  assert.ok(approvals.path.startsWith(h.runtime.paths.state + path.sep));
  assert.deepEqual(listTree(h.owner.home), h.owner.tree);
  const wrapper = path.join(h.runtime.paths.root, "exec-shell", "sh");
  assert.equal(fs.statSync(wrapper).mode & 0o777, 0o500);

  // full → off applies live: the next turn is offered no exec at all.
  await h.idle();
  const off = await h.level(agent, "off");
  assert.equal(off.pending, undefined);
  const none = await h.settle(await h.send(agent, "off", `touch ${at("off")}`));
  assert.equal(none.offered.includes("exec"), false);
  assert.equal(fs.existsSync(at("off")), false);
  assert.equal((await h.running()).tools.allow.includes("exec"), false);
  assert.equal((await entryOf(h, agent)).tools.exec, undefined);

  // A request still awaiting the owner when shell goes off is denied and never runs.
  await h.idle();
  await h.level(agent, "approval", { confirmShell: true });
  const pending = await h.send(agent, "pending", `touch ${at("pending")}`);
  const action = await h.action(pending);
  await h.level(agent, "off");
  const ended = h.workflows.get(action.id);
  assert.deepEqual([ended.state, ended.diagnostic], ["declined", "SHELL_OFF"]);
  await h.settle(pending);
  assert.equal(fs.existsSync(at("pending")), false);
  await assert.rejects(h.decide(ended, "allow-once"), { status: 409 });
  assert.equal(h.runtime.generation, generation, "no restart");
  assert.equal(h.runtime.status().availability, "ready");
});

test(
  "team mode: a permanent member's shell works, a temporary member never gets one",
  options,
  async (t) => {
    const h = await compiledShell(t, installed, { prefix: "shell-compiled-team-" });
    const { at, store } = h;
    const lead = h.create("Lead");
    const member = (id, lifetime) =>
      store.reserveMember({
        id,
        parent: lead.id,
        assignment: { name: id },
        snapshot: {
          model: { connectionId: "fixture", modelId: "fixture-model" },
          instructions: "",
        },
        teamId: "team",
        lifetime,
      });
    const keeper = member("keeper", "permanent");
    const helper = member("helper", "temporary");
    await h.level(keeper, "full", confirmFull);
    await assert.rejects(h.level(helper, "full", confirmFull), { status: 400 });
    // Even a level stored for a temporary member by other means never compiles.
    const raw = store.getAssistant(helper.id);
    store.db
      .prepare("UPDATE assistants SET body=? WHERE id=?")
      .run(JSON.stringify({ ...raw, shell: "full" }), helper.id);
    await h.runtime.start();
    for (const agent of [lead, keeper, helper]) await h.config.apply(agent.id);
    const running = await h.running();
    t.diagnostic(`plugins.allow=${JSON.stringify(running.plugins.allow)}`);
    assert.ok(running.plugins.allow.includes("agentpier-teams"), "team mode");
    assert.ok(running.tools.allow.includes("exec"));
    assert.equal((await entryOf(h, keeper)).tools.exec.mode, "full");
    for (const agent of [lead, helper]) {
      const entry = await entryOf(h, agent);
      assert.equal(entry.tools?.exec, undefined, agent.id);
      assert.equal((entry.tools?.allow || []).includes("exec"), false, agent.id);
    }

    const kept = await h.direct(keeper.runtimeAgentId, "keeper", `touch ${at("keeper")}`);
    assert.ok(kept.offered.includes("exec"));
    assert.equal(await appears(at("keeper")), true);
    for (const agent of [helper, lead]) {
      const turn = await h.direct(
        agent.runtimeAgentId,
        agent.id,
        `touch ${at(agent.id)}`,
      );
      assert.equal(turn.offered.includes("exec"), false, agent.id);
      assert.equal(fs.existsSync(at(agent.id)), false, agent.id);
    }
    await assert.rejects(h.assistants.allowlist.list(helper.id), { status: 400 });
  },
);

test("a restart with a pending approval ends its action", options, async (t) => {
  const h = await compiledShell(t, installed, { prefix: "shell-compiled-restart-" });
  const { at } = h;
  const agent = h.create("Home");
  await h.level(agent, "approval", { confirmShell: true });
  await h.runtime.start();
  await h.config.apply(agent.id);
  const turn = await h.send(agent, "pending", `touch ${at("pending")}`);
  const action = await h.action(turn);
  await h.runtime.restart();
  // AgentPier reconciles at the ready: the Gateway's history says cancelled.
  const ended = await h.action(turn, "cancelled");
  t.diagnostic(`ended=${JSON.stringify({ state: ended.state, result: ended.result })}`);
  assert.equal(ended.id, action.id);
  await assert.rejects(h.decide(ended, "allow-once"), { status: 409 });
  assert.equal(fs.existsSync(at("pending")), false);
  // The restarted Gateway compiled the level again: the next command asks.
  const next = await h.send(agent, "after", `touch ${at("after")}`);
  await h.decide(await h.action(next), "allow-once");
  await h.settle(next);
  assert.equal(await appears(at("after")), true);
});

test("a reset ends the chat's background commands and its record", options, async (t) => {
  // Before the fixture's own teardown: a command a failed run left is ended
  // through the Gateway, so a durable one leaves no unit or job behind.
  const left = [];
  t.after(async () => {
    for (const [key, pid] of left) await endWithSession(h.runtime.client, key, pid);
  });
  // The model calls exec with the arguments registered for `[cmd:<label>]`.
  const calls = new Map();
  const h = await compiledShell(t, installed, {
    prefix: "shell-compiled-reset-",
    tool: (input) => {
      const text = JSON.stringify(input.messages);
      const label = [...calls.keys()].find((l) => text.includes(`[cmd:${l}]`));
      return label ? { name: "exec", arguments: calls.get(label) } : null;
    },
  });
  const { at } = h;
  const agent = h.create("Home");
  await h.level(agent, "full", confirmFull);
  await h.runtime.start();
  await h.config.apply(agent.id);
  const started = [];
  t.after(() => {
    for (const pid of started) if (alive(pid)) process.kill(pid, "SIGKILL");
  });
  const sessionOf = (turn) =>
    h.store.getConversation(
      h.assistants.ledger.getRequest(
        h.assistants.ledger.getAttempt(turn.attempt.id).requestId,
      ).conversationId,
    ).runtimeSessionKey;

  // A background command counts as running in the plugin's record.
  const pidFile = at("background.pid");
  calls.set("background", {
    command: `echo $$ > ${pidFile}; exec sleep 300`,
    background: true,
    timeoutSeconds: 3600,
  });
  const turn = await h.send(agent, "background", "unused");
  assert.match((await h.silent(turn)).result, /Command still running/);
  const pid = Number(
    await eventually(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8")),
  );
  assert.ok(pid > 0);
  started.push(pid);
  const key = sessionOf(turn);
  left.push([key, pid]);
  const record = () => h.runtime.client.call(backgroundMethod, { sessionKey: key });
  assert.deepEqual(await record(), { complete: true, running: 1, completing: 0 });

  // The chat's reset stops it (openclaw#208578), and session_end clears the
  // record, which would otherwise hold a work goal's nudge until its timeout.
  // OpenClaw 2026.11.13 refuses a reset with UNAVAILABLE while another lifecycle
  // mutation of the session runs ("Session <key> has another lifecycle mutation in
  // progress; try again."), such as the commit of the turn's result that may still
  // run after agent.wait answered (`background-result`, seen on Linux runners), and
  // when the session changed before its cleanup ("Reset did not complete because
  // the session changed before cleanup. Retry /reset."). Only these two are
  // retried: a reset that could not stop the session's processes or subagents is
  // the regression this test exists for. The client keeps no message, so the
  // socket's own frame names the refusal.
  const refusals = [];
  const seen = (bytes) => {
    try {
      const frame = JSON.parse(bytes);
      if (frame?.type === "res" && frame.ok === false)
        refusals.push(frame.error?.message);
    } catch {
      // Not a frame this test reads.
    }
  };
  const retryable =
    /has another lifecycle mutation in progress; try again|^Reset did not complete because the session changed before cleanup\b/;
  const socket = h.runtime.client.ws;
  socket.on("message", seen);
  try {
    for (let n = 1; ; n++) {
      const before = refusals.length;
      const error = await h.runtime.client.call("sessions.reset", { key }).then(
        () => null,
        (e) => e,
      );
      if (!error) break;
      const said = String(refusals[before] ?? "");
      t.diagnostic(`reset ${n} refused: ${error.code} ${said.slice(0, 200)}`);
      if (n === 5 || error.code !== "UNAVAILABLE" || !retryable.test(said)) throw error;
      await new Promise((r) => setTimeout(r, 500));
    }
  } finally {
    socket.off("message", seen);
  }
  assert.ok(
    await eventually(() => !alive(pid), { tries: 50, ms: 100 }),
    "the reset ends the command",
  );
  // session_end runs detached after the reset answers.
  let cleared = await record();
  for (let n = 0; n < 50 && cleared.running; n++) {
    await new Promise((r) => setTimeout(r, 100));
    cleared = await record();
  }
  t.diagnostic(`after reset=${JSON.stringify(cleared)}`);
  assert.deepEqual(cleared, { complete: true, running: 0, completing: 0 });
});

// OpenClaw 2026.12.18 runs a background command as a durable process where the host
// can (assistant-shell-abort-contract.test.js): it outlives the Gateway, and so a
// stop or update of AgentPier. AgentPier's part: the chat still counts as running
// background work after the restart, and an agent whose level is Off keeps no
// command, also when the level was switched while the Gateway was stopped.
test(
  "a durable background command survives a restart and ends once its agent is Off",
  options,
  async (t) => {
    const background = (file) => ({
      command: `echo $$ > ${file}; exec sleep 300`,
      background: true,
    });
    const h = await compiledShell(t, installed, {
      prefix: "shell-compiled-durable-",
      tool: (input) =>
        JSON.stringify(input.messages).includes("[cmd:background]")
          ? { name: "exec", arguments: background(h.at("background.pid")) }
          : null,
    });
    const agent = h.create("Home");
    await h.level(agent, "full", confirmFull);
    await h.runtime.start();
    await h.config.apply(agent.id);
    const turn = await h.send(agent, "background", "unused");
    assert.match((await h.silent(turn)).result, /Command still running/);
    const pidFile = h.at("background.pid");
    const pid = Number(
      await eventually(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8")),
    );
    assert.ok(pid > 0);
    t.after(() => alive(pid) && process.kill(pid, "SIGKILL"));
    const key = h.store.getConversation(
      h.assistants.ledger.getRequest(
        h.assistants.ledger.getAttempt(turn.attempt.id).requestId,
      ).conversationId,
    ).runtimeSessionKey;
    const durable = durableCommand(pid);
    t.diagnostic(`background exec is durable: ${durable}`);
    await h.idle();
    try {
      await h.runtime.restart();
      if (!durable) {
        assert.ok(await gone(pid), "a restart ends a command the Gateway owns");
        return;
      }
      assert.equal(alive(pid), true, "a durable command survives the restart");
      // The new Gateway's plugin record never saw it start; the sessions port also
      // reads OpenClaw's own process list, so a work goal's nudge still waits.
      const { sessions } = runtimeFor(null, h.runtime);
      assert.equal(await sessions.backgroundRunning({ key }), true);
      // Off while the Gateway is stopped: nothing can be ended yet.
      await h.runtime.stop();
      const off = await h.level(agent, "off");
      assert.equal(off.pending, true);
      assert.equal(alive(pid), true);
      // The next ready checks every agent at Off and ends what it still runs.
      await h.runtime.start();
      assert.ok(await gone(pid, 60000), "the ready ends an Off agent's command");
      // OpenClaw's list follows the process (tests/helpers/background-exec.js
      // endedCommand): on launchd it says so about a third of a second later.
      const ended = await endedCommand(h.runtime.client, key);
      assert.deepEqual([ended.status, ended.exitReason], ["killed", "manual-cancel"]);
      assert.equal(await sessions.backgroundRunning({ key }), false);
    } finally {
      // Never leave a durable unit or job behind.
      await endWithSession(h.runtime.client, key, pid);
    }
  },
);
