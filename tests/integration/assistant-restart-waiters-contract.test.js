import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { contractTimeout } from "../helpers/contract-timeout.js";
import { e2eGraph, turnOf } from "../helpers/assistant-e2e-graph.js";

// A Gateway restart or crash while an agent works for someone who waits: a member's
// team task, a lead's request to its member, a coding session's ask. OpenClaw takes
// each interrupted turn up again after the start ("The Gateway restarted while you
// were working…"), AgentPier adopts that run into the turn (resume-adoption.js), and
// every waiter gets the turn's real result exactly once, never a failure after a
// review (docs/assistant-gateway.md "Interrupted turns after a restart"). The
// production assistant graph runs on the pinned runtime with a scripted model.
const installed = process.env.AGENTPIER_E2E_CONTRACT_RUNTIME;
const resumeText = "The Gateway restarted while you were working";

test(
  "a restart during a member task, a lead request and a session ask delivers each result once",
  {
    skip: !installed && "set AGENTPIER_E2E_CONTRACT_RUNTIME",
    timeout: contractTimeout(900000),
  },
  async (t) => {
    // The coding session that asks the lead (session talk reads it from the host).
    const session = {
      id: "restart-session",
      status: "running",
      name: "Site deploy",
      tool: "codex",
      accountId: "local-codex",
      createdAt: "2026-12-02T10:00:00.000Z",
      sshTools: { project: { projectId: null } },
    };
    const h = await e2eGraph(t, installed, {
      prefix: "agentpier-restart-waiters-",
      services: {
        sessions: {
          get: async (id) => {
            if (id !== session.id) throw Object.assign(Error("gone"), { status: 404 });
            return session;
          },
          list: async () => [session],
        },
      },
    });
    const folder = path.join(h.dataDir, "site");
    fs.mkdirSync(folder);
    const project = await h.memory.register(folder);
    session.cwd = folder;
    session.sshTools.project.projectId = project.id;
    const connection = h.connection();
    await h.start();
    const ids = { member: null };
    const content = (c) => (typeof c === "string" ? c : JSON.stringify(c));
    // OpenClaw's resume of an interrupted turn: its input is the request's last turn,
    // or OpenClaw replays the interrupted input itself after its note.
    const resumed = (request) => turnOf(request).user.includes(resumeText);
    // The held turn a request belongs to: the newest user message naming one, before
    // OpenClaw's resume input when it resumes.
    const markers = ["E2E_ASSIGNMENT", "E2E_TASK", "E2E_TALK"];
    const markerOf = (request) => {
      if (!resumed(request)) return markers.find((m) => turnOf(request).user.includes(m));
      const users = (request.messages || []).filter((m) => m.role === "user");
      for (const m of users.reverse()) {
        const found = markers.find((marker) => content(m.content).includes(marker));
        if (found) return found;
      }
      return undefined;
    };
    // The model requests of the turn named `marker`.
    const asked = (marker) => h.model.requests.filter((r) => markerOf(r) === marker);
    // The first request of each such turn never answers (the Gateway's end drops it);
    // the resumed run's request is answered.
    const held = new Set();
    // How many requests of each held turn the model answered (or held).
    const served = {};
    const hold = () => new Promise(() => {});
    h.model.reply = async (request) => {
      const turn = turnOf(request);
      const call = (name, args) => ({ tool: { name, arguments: args } });
      if (turn.user.includes("Follow-up for the owner"))
        return { text: "E2E_LEAD_SUMMARY the member reported." };
      if (turn.user.includes("E2E_PROPOSE"))
        return turn.results.length
          ? { text: "Proposed a team." }
          : call("agentpier_team_propose", {
              objective: "Keep the site checked",
              members: [
                {
                  name: "Checker",
                  role: "Reviewer",
                  assignment: "Say that you are ready. E2E_ASSIGNMENT",
                },
              ],
            });
      if (turn.user.includes("E2E_DELEGATE"))
        return turn.results.length
          ? { text: "Delegated to Checker." }
          : call("agentpier_team_delegate", {
              memberId: ids.member,
              task: "Check the site. E2E_TASK",
            });
      if (turn.user.includes("E2E_MEMBER_READY"))
        return { text: "E2E_TEAM_SUMMARY Checker is ready." };
      // The interrupted turns: held until the restart, answered once resumed.
      const answers = {
        E2E_ASSIGNMENT: "E2E_MEMBER_READY",
        E2E_TASK: "E2E_MEMBER_RESULT the site is fine.",
        E2E_TALK: "E2E_TALK_ANSWER 10.0.0.9",
      };
      const marker = markerOf(request);
      if (marker) served[marker] = (served[marker] ?? 0) + 1;
      if (marker && !held.has(marker)) {
        held.add(marker);
        return hold();
      }
      if (marker) return { text: answers[marker] };
      return { text: "Okay." };
    };

    const lead = await h.http("POST", "/assistants", {
      name: "Lead",
      instructions: "Lead a team.",
      model: { connectionId: connection.id, modelId: "fixture-model" },
    });
    const access = await h.http("GET", `/assistants/${lead.id}/access`);
    await h.http("PUT", `/assistants/${lead.id}/access`, {
      revision: access.revision,
      projectIds: [project.id],
      pipelineIds: [],
      talkProjectIds: [project.id],
      memoryWrite: false,
      autonomous: false,
      publish: false,
    });
    const chat = await h.http("POST", `/assistants/${lead.id}/conversations`);
    const say = (text) =>
      h.until(
        () =>
          h
            .http("POST", `/assistant-conversations/${chat.id}/messages`, {
              clientRequestId: crypto.randomUUID(),
              text,
            })
            .catch((error) => {
              if (/ answered 409: .*"key":"active"/.test(error.message)) return null;
              throw error;
            }),
        `the lead's chat accepts: ${text}`,
      );
    const ledger = h.graph.assistants.ledger;
    const idle = (conversationId) =>
      h.until(
        () =>
          !ledger
            .pending()
            .some(
              (a) => ledger.getRequest(a.requestId).conversationId === conversationId,
            ),
        "the chat is idle",
        { timeoutMs: 240000 },
      );
    // The turn whose request named `marker` reached the model, before the restart.
    const reached = (marker) =>
      h.until(() => asked(marker).length > 0, `${marker} reached the model`);
    const restart = async (label) => {
      await h.runtime.restart();
      await h.until(
        () => h.runtime.status().availability === "ready",
        `${label}: the Gateway is ready again`,
        { timeoutMs: 180000 },
      );
      h.note(`${label}: Gateway restarted`);
    };
    const crash = async (label) => {
      const pid = h.runtime.child.pid;
      h.runtime.child.kill("SIGKILL");
      await h.until(
        () => h.runtime.child?.pid !== pid && h.runtime.status().availability === "ready",
        `${label}: the Gateway started again`,
        { timeoutMs: 180000 },
      );
      h.note(`${label}: Gateway crashed and started again`);
    };
    // Each interrupted turn was sent once by AgentPier (one ledger request in its
    // chat) and reached the model twice: held, then resumed by OpenClaw.
    const once = (marker, conversationId) => {
      assert.equal(
        ledger.requests(conversationId).filter((r) => r.text.includes(marker)).length,
        1,
        `${marker}: not sent again`,
      );
      assert.equal(served[marker], 2, `${marker}: resumed once`);
    };
    // The lead's turns that carried `text`, OpenClaw's resumes of them aside.
    const leadTurns = (text) =>
      h.model.requests.filter((r) => turnOf(r).user.includes(text) && !resumed(r));

    // (a) A member's team task: the restart hits the member's assignment turn.
    await say("Build a small team for the site. E2E_PROPOSE");
    const proposal = await h.until(async () => {
      const listed = await h.http("GET", "/assistant-teams");
      return listed.teams.find((x) => x.phase === "awaiting_approval");
    }, "team proposal");
    await h.http("POST", `/assistant-team-proposals/${proposal.id}/decision`, {
      revision: proposal.revision,
      decision: "approve",
      lifetime: "permanent",
    });
    await reached("E2E_ASSIGNMENT");
    await restart("member task");
    const team = await h.until(
      async () => {
        const listed = await h.http("GET", "/assistant-teams");
        const found = listed.teams.find((x) => x.id === proposal.id);
        return ["completed", "failed", "cancelled"].includes(found?.phase) && found;
      },
      "team ended",
      { timeoutMs: 240000 },
    );
    const [member] = h.graph.assistantTeams.store.members(team.id);
    assert.equal(team.phase, "completed", JSON.stringify(team));
    assert.equal(member.phase, "completed", JSON.stringify(member));
    ids.member = member.id;
    once("E2E_ASSIGNMENT", member.conversationId);
    const memberTurn = ledger.attemptFor(
      ledger.requests(member.conversationId).at(-1).id,
    );
    assert.deepEqual(
      [memberTurn.state, memberTurn.reviewedAt],
      ["completed", null],
      "the member's turn ended with its resumed run",
    );
    await h.until(
      () => leadTurns("E2E_MEMBER_READY").length > 0,
      "the team result reached the lead",
    );
    await idle(chat.id);
    assert.equal(leadTurns("E2E_MEMBER_READY").length, 1, "the team result, once");
    h.note("member task delivered after the restart");

    // (b) A lead's request: the restart hits the member's task turn.
    await say("Ask Checker to check the site. E2E_DELEGATE");
    const request = await h.until(
      () =>
        h.graph.assistantTeams.requests.store
          .list(lead.id)
          .find((r) => r.type === "task"),
      "delegated task",
    );
    await reached("E2E_TASK");
    await restart("lead request");
    const done = await h.until(
      () => {
        const r = h.graph.assistantTeams.requests.store.get(request.id);
        return r.resultAttemptId && r.resultState === "completed" && r;
      },
      "the member's result reached the lead",
      { timeoutMs: 240000 },
    );
    assert.equal(done.phase, "completed", JSON.stringify(done));
    assert.match(done.answer, /E2E_MEMBER_RESULT the site is fine/);
    once("E2E_TASK", member.conversationId);
    await idle(chat.id);
    assert.equal(
      leadTurns("E2E_MEMBER_RESULT").length,
      1,
      "the member's result reached the lead once",
    );
    assert.equal(
      h.model.requests.some((r) => /marked failed|OUTCOME_REVIEWED/.test(turnOf(r).user)),
      false,
      "no failure after a review reached any agent",
    );
    h.note("lead request delivered after the restart");

    // (c) A coding session's ask: a crash hits the lead's answering turn.
    const talk = h.graph.assistantWorkflows.sessions.talk;
    talk.waitMs = 420000;
    const answer = talk.ask(session.id, {
      agentId: lead.id,
      question: "Which IP is free? E2E_TALK",
    });
    await reached("E2E_TALK");
    await crash("session ask");
    const result = await answer;
    assert.equal(result.status, "answered", JSON.stringify(result));
    assert.match(result.answer, /E2E_TALK_ANSWER 10\.0\.0\.9/);
    once("E2E_TALK", chat.id);
    h.note("session ask answered after the crash");
    t.diagnostic(`events=${JSON.stringify(h.events)}`);
  },
);
