// Opt-in: reads the plan limits of the installed CLIs' own signed-in accounts. CI has no
// login and skips it; plan-limits-read.test.js covers the reads with fake binaries.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { detectTools } from "../../server/features/accounts/account-store.js";
import {
  parseClaudeUsage,
  requestClaudeUsage,
} from "../../server/features/clis/claude/plan-limits.js";
import { cliDriver } from "../../server/features/clis/drivers.js";

async function installed(t, id) {
  const command = detectTools().find((tool) => tool.id === id)?.path;
  assert.ok(command, `${id} is not installed`);
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "plan-limits-native-"));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  return { command, args: [], env: process.env, cwd };
}

function assertWindows(windows) {
  assert.ok(windows.length > 0, "at least one limit");
  for (const { usedPercent } of windows)
    assert.ok(usedPercent >= 0 && usedPercent <= 100, `${usedPercent}%`);
}

test(
  "installed Claude Code reports plan limits without a model turn",
  { skip: process.env.AGENTPIER_TEST_CLAUDE_LIMITS !== "1", timeout: 45000 },
  async (t) => {
    const answer = await requestClaudeUsage(await installed(t, "claude"));
    assert.equal(answer.num_turns, 0);
    assert.equal(answer.total_cost_usd, 0);
    assertWindows(parseClaudeUsage(answer.result, Date.now()));
  },
);

test(
  "installed Codex reports plan limits",
  { skip: process.env.AGENTPIER_TEST_CODEX_LIMITS !== "1", timeout: 45000 },
  async (t) => {
    const options = await installed(t, "codex");
    assertWindows(
      await cliDriver("codex").planLimits.read({ ...options, now: Date.now() }),
    );
  },
);
