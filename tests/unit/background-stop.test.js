import test from "node:test";
import assert from "node:assert/strict";
import { stopBackgroundCommands } from "../../server/features/assistants/runtimes/openclaw/background-stop.js";

// A Gateway double of OpenClaw 2026.12.18's process interface: sessions.list pages
// with each row's backgroundProcessCount, sessions.processes.list with at most `cap`
// rows (running ones first) and sessions.processes.stop, which ends the command
// `endAfter` list reads later.
function gateway(sessions, { cap = 50, page = 100, endAfter = 1, refuse = [] } = {}) {
  const calls = [];
  const running = (s) => s.processes.filter((p) => p.status === "running");
  const call = async (method, params) => {
    calls.push([method, params]);
    if (method === "sessions.list") {
      assert.equal(params.archived, "all");
      const own = sessions.filter((s) => s.agentId === params.agentId);
      const rows = own.slice(params.offset, params.offset + page);
      const next = params.offset + rows.length;
      return {
        sessions: rows.map((s) => ({
          key: s.key,
          agentId: s.agentId,
          backgroundProcessCount: running(s).length,
        })),
        hasMore: next < own.length,
        nextOffset: next < own.length ? next : null,
      };
    }
    const session = sessions.find((s) => s.key === params.key);
    if (!session) throw Object.assign(Error("gone"), { code: "INVALID_REQUEST" });
    if (method === "sessions.processes.list") {
      for (const p of session.processes)
        if (p.stopping && --p.stopping === 0) p.status = "killed";
      const sorted = [
        ...running(session),
        ...session.processes.filter((p) => p.status !== "running"),
      ];
      return {
        sessionId: session.sessionId,
        processes: sorted.slice(0, cap).map((p) => ({
          processId: p.id,
          instanceId: `i-${p.id}`,
          status: p.status,
          canStop: p.status === "running" && !p.stopping && !refuse.includes(p.id),
        })),
        truncated: sorted.length > cap,
      };
    }
    if (method === "sessions.processes.stop") {
      assert.equal(params.sessionId, session.sessionId);
      const p = session.processes.find((x) => `i-${x.id}` === params.instanceId);
      assert.equal(p.id, params.processId);
      if (refuse.includes(p.id)) return { requested: false };
      p.stopping = endAfter;
      return { requested: true };
    }
    assert.fail(method);
  };
  return { call, calls };
}
const session = (agentId, n, statuses) => ({
  key: `agent:${agentId}:dashboard:${n}`,
  agentId,
  sessionId: `sid-${n}`,
  processes: statuses.map((status, i) => ({ id: `p${n}-${i}`, status })),
});
const clock = () => {
  let at = 0;
  return { now: () => at, sleep: async (ms) => void (at += ms) };
};

test("every running background command of the agent's sessions is stopped", async () => {
  const sessions = [
    session("ap-a", 1, ["running", "completed"]),
    session("ap-a", 2, []),
    session("ap-a", 3, ["running", "running"]),
    session("ap-b", 4, ["running"]),
  ];
  const gw = gateway(sessions);
  assert.deepEqual(await stopBackgroundCommands(gw.call, "ap-a", clock()), {
    stopped: 3,
    left: 0,
  });
  // Another agent's command and a session without one are never asked about.
  assert.equal(sessions[3].processes[0].status, "running");
  const asked = gw.calls.filter(([m]) => m !== "sessions.list").map(([, p]) => p.key);
  assert.deepEqual([...new Set(asked)], [sessions[0].key, sessions[2].key]);
  assert.deepEqual(
    gw.calls.filter(([m]) => m === "sessions.processes.stop").map(([, p]) => p),
    ["p1-0", "p3-0", "p3-1"].map((id, i) => ({
      key: sessions[i ? 2 : 0].key,
      agentId: "ap-a",
      sessionId: i ? "sid-3" : "sid-1",
      processId: id,
      instanceId: `i-${id}`,
    })),
  );
});

test("sessions come in pages and a long process list in rounds", async () => {
  const sessions = [
    ...Array.from({ length: 5 }, (_, n) => session("ap-a", n, ["running"])),
    session("ap-a", 9, Array(7).fill("running")),
  ];
  const gw = gateway(sessions, { page: 2, cap: 3 });
  assert.deepEqual(await stopBackgroundCommands(gw.call, "ap-a", clock()), {
    stopped: 12,
    left: 0,
  });
  assert.deepEqual(
    gw.calls.filter(([m]) => m === "sessions.list").map(([, p]) => p.offset),
    [0, 2, 4],
  );
});

test("a command that does not end, or cannot be stopped, is reported as left", async () => {
  const slow = gateway([session("ap-a", 1, ["running", "running"])], { endAfter: 1e6 });
  assert.deepEqual(await stopBackgroundCommands(slow.call, "ap-a", clock()), {
    stopped: 0,
    left: 2,
  });
  // Each is asked to stop once only.
  assert.equal(slow.calls.filter(([m]) => m === "sessions.processes.stop").length, 2);
  const refused = gateway([session("ap-a", 1, ["running", "running"])], {
    refuse: ["p1-0"],
  });
  assert.deepEqual(await stopBackgroundCommands(refused.call, "ap-a", clock()), {
    stopped: 1,
    left: 1,
  });
});

test("a session that went meanwhile counts as left; an unlisted agent rejects", async () => {
  const sessions = [session("ap-a", 1, ["running"]), session("ap-a", 2, ["running"])];
  const gw = gateway(sessions);
  const call = (method, params) => {
    if (method === "sessions.processes.list" && params.key === sessions[0].key)
      throw Object.assign(Error("Session changed"), { code: "INVALID_REQUEST" });
    return gw.call(method, params);
  };
  assert.deepEqual(await stopBackgroundCommands(call, "ap-a", clock()), {
    stopped: 1,
    left: 1,
  });
  await assert.rejects(
    stopBackgroundCommands(async () => {
      throw Object.assign(Error("down"), { code: "UNAVAILABLE" });
    }, "ap-a"),
    { code: "UNAVAILABLE" },
  );
});
