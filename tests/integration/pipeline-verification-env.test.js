import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { VerificationRunner } from "../../server/features/pipelines/verify-runner.js";

// A verification command is authored by an agent; the owner's own SSH agent must not
// reach it, whatever the "sessions may use my own SSH agent" switch says. The runner
// starts the worker with a short allow-list of variables, so the server's
// SSH_AUTH_SOCK never arrives (and the switch needs no wiring here).
test(
  "a verification step never sees the server's SSH_AUTH_SOCK",
  { timeout: 60000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-verify-env-"));
    const previous = process.env.SSH_AUTH_SOCK;
    t.after(() => {
      fs.rmSync(dir, { recursive: true, force: true });
      if (previous === undefined) delete process.env.SSH_AUTH_SOCK;
      else process.env.SSH_AUTH_SOCK = previous;
    });
    process.env.SSH_AUTH_SOCK = "/owner/agent.sock";
    const runner = new VerificationRunner({ directory: dir });
    const job = await runner.start({
      cwd: dir,
      steps: [
        {
          name: "env",
          command: 'printf "[%s][%s]" "${SSH_AUTH_SOCK-ABSENT}" "$HOME"',
          timeoutMs: 5000,
          blocking: true,
        },
      ],
    });
    let result;
    for (;;) {
      result = await runner.inspect(job);
      if (result.status !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(result.status, "pass");
    const output = JSON.stringify(result.steps);
    assert.match(output, /\[ABSENT\]/);
    assert.doesNotMatch(output, /owner\/agent\.sock/);
  },
);
