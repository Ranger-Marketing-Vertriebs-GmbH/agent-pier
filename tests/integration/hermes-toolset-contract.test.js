import test from "node:test";
import assert from "node:assert/strict";
import { contractTimeout } from "../helpers/contract-timeout.js";
import { startFakeModel } from "../helpers/hermes-fake-model.js";
import {
  collectEvents,
  endsRun,
  hermesSandbox,
  hermesSkip,
  startHermes,
} from "../helpers/hermes-native.js";

// The tools the pinned Hermes (AGENTPIER_HERMES_CONTRACT_RUNTIME) offers the model of
// an agent with full shell access and memory, name by name. A Hermes release may
// start offering a tool AgentPier has no setting for: v1.0 dropped the account check
// in front of `manage_connections` (tools/connectors/tool.py), which installs MCP
// servers into the agent's home past the ones AgentPier assigns, so its toolset is
// off for every agent (hermes-config/tools.js). A new name here is a decision to
// make (which setting grants it, or which toolset switches it off), not a list to
// extend.
const options = { skip: hermesSkip, timeout: contractTimeout(600000) };
const agentId = "hermes-agent";

const offered = [
  "clarify",
  "delegate_task",
  "execute_code",
  "memory",
  "patch",
  "read_file",
  "search_files",
  "skill_manage",
  "skill_view",
  "skills_list",
  "terminal",
  "tool_call",
  "tool_describe",
  "tool_search",
  "write_file",
];

test(
  "Hermes contract: an agent's model is offered the tools its settings allow, no others",
  options,
  async (t) => {
    const model = await startFakeModel();
    t.after(() => model.close());
    const dirs = hermesSandbox(t);
    const { sessions, events } = await startHermes(t, dirs, {
      agentId,
      model,
      shell: "full",
    });
    const seen = collectEvents(events);
    t.after(() => seen.unsubscribe());
    const { key } = await sessions.create({ agentId, label: "Main chat" });
    const { runId } = await sessions.send({ key, turn: { message: "hello" } });
    assert.equal((await seen.until(endsRun(runId), 180000)).kind, "finished");
    const names = new Set(
      model.requests.flatMap((request) =>
        (request.body.tools || []).map((tool) => tool.function?.name),
      ),
    );
    assert.deepEqual([...names].sort(), offered);
  },
);
