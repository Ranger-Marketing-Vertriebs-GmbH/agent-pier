import test from "node:test";
import { contractTimeout } from "../helpers/contract-timeout.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { eventually, shellGateway } from "../helpers/assistant-shell-gateway.js";
import { admissionDone } from "../../server/features/assistants/runtimes/openclaw/agent-admission.js";
import { completionRun } from "../../server/features/assistants/completion-runs.js";

// A background command still running when the Gateway goes down is reported after the
// next start (docs/assistant-gateway.md "Interrupted turns after a restart"): OpenClaw
// 2026.11.13 settles it as a lost command, an exec completion notice ("This background
// command (started …) was stopped when the Gateway shut down …") that starts a model
// turn in its chat, after a graceful restart as after a crash. The notice carries the
// exec provenance, so a chat whose latest turn came from the paired Telegram chat
// gets its reply there too (telegram-follow-ups.js). A command that exits while the
// Gateway runs wakes its chat with its result as before.
const installed = process.env.AGENTPIER_SHELL_CONTRACT_RUNTIME;
const options = {
  skip: !installed && "set AGENTPIER_SHELL_CONTRACT_RUNTIME",
  timeout: contractTimeout(300000),
};
const notice = /background command \(started [^)]+\)/;
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test(
  "a background command a restart or crash interrupted wakes its chat once with a notice",
  options,
  async (t) => {
    const gw = await shellGateway(t, installed, { prefix: "restart-background-" });
    const started = [];
    t.after(() => {
      for (const pid of started) if (alive(pid)) process.kill(pid, "SIGKILL");
    });
    // Only a command whose exit always wakes its chat, silent success included, is
    // recorded for the restart notice (hasExitWake); AgentPier leaves
    // notifyOnExitEmptySuccess at OpenClaw's default (on since 2026.11.13), so the
    // contract sets nothing about it. A Gateway start compiles AgentPier's own
    // configuration, so each start needs the exec grant again.
    const tools = ["session_status", "exec", "process"];
    const configure = () =>
      gw.configure({
        tools: { allow: tools, exec: { mode: "deny" } },
        agents: {
          entries: { main: { tools: { allow: tools, exec: { mode: "full" } } } },
        },
      });
    await configure();
    let n = 0;
    // Starts `command` in the background in a new chat; resolves once its turn ended
    // and the command's pid is known.
    const background = async (command) => {
      const file = path.join(gw.dataDir, `background-${++n}.pid`);
      const run = await gw.send(`background-${n}`, {
        command: `echo $$ > ${file}; ${command}`,
        yieldMs: 1000,
      });
      assert.match((await gw.settle(run)).result, /Command still running/);
      const pid = Number(
        await eventually(
          () => fs.existsSync(file) && fs.readFileSync(file, "utf8").trim(),
        ),
      );
      assert.ok(pid > 0, "the command started");
      started.push(pid);
      return { pid, key: run.session.key, file: path.basename(file) };
    };
    const seen = (marker) =>
      gw.model.requests.some((request) => JSON.stringify(request).includes(marker));
    // The chat's transcript holds one lost command notice, with the exec provenance,
    // and the run it started answered; the model was asked about it in that chat.
    const noticed = async ({ key, file }, from, step) => {
      const asked = () =>
        gw.model.requests
          .slice(from)
          .filter(
            (r) => JSON.stringify(r).includes(file) && notice.test(JSON.stringify(r)),
          );
      assert.ok(await eventually(() => asked().length > 0, { tries: 300 }), step);
      // The notice turn's reply follows its notice in the transcript.
      let page;
      for (let i = 0; i < 300; i++) {
        page = await gw.client.call("sessions.get", { key, limit: 50 });
        const at = page.messages.findIndex(
          (m) => m.role === "user" && notice.test(JSON.stringify(m.content)),
        );
        if (at >= 0 && page.messages.slice(at + 1).some((m) => m.role === "assistant"))
          break;
        await delay(200);
      }
      const notices = page.messages.filter(
        (m) => m.role === "user" && notice.test(JSON.stringify(m.content)),
      );
      assert.equal(notices.length, 1, `${step}: one notice`);
      assert.equal(notices[0].provenance?.kind, "internal_system", step);
      assert.equal(notices[0].provenance?.sourceTool, "exec", step);
      const reply = page.messages
        .slice(page.messages.indexOf(notices[0]) + 1)
        .find((m) => m.role === "assistant");
      assert.ok(completionRun(page.messages, reply.__openclaw?.runId), step);
    };

    // A command that exits while the Gateway runs wakes its chat with its result.
    await background("sleep 2; echo BACKGROUND_DONE_MARKER");
    assert.ok(
      await eventually(() => seen("BACKGROUND_DONE_MARKER"), { tries: 150 }),
      "the completion starts a turn",
    );
    // Let the completion turn end before the restart.
    await delay(3000);

    // A graceful restart stops a running command; the next start wakes its chat.
    const stopped = await background("exec sleep 300");
    // The Gateway records the command for its restart notice shortly after it went
    // to the background.
    await delay(1500);
    let from = gw.model.requests.length;
    await gw.runtime.restart();
    await admissionDone(gw.client);
    await eventually(() => !alive(stopped.pid), { tries: 50, ms: 100 });
    await noticed(stopped, from, "graceful restart");
    await configure();

    // A crash: the supervisor starts the Gateway again; the start wakes the chat too.
    const lost = await background("exec sleep 300");
    await delay(1500);
    from = gw.model.requests.length;
    const oldPid = gw.runtime.child.pid;
    gw.runtime.child.kill("SIGKILL");
    const deadline = Date.now() + 150000;
    while (
      Date.now() < deadline &&
      (gw.runtime.child?.pid === oldPid || !gw.runtime.client?.ready)
    )
      await delay(100);
    assert.ok(gw.runtime.client?.ready, "the Gateway started again");
    await admissionDone(gw.client);
    await noticed(lost, from, "crash");
  },
);
