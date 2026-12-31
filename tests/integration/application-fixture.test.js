import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const helper = new URL("../helpers/application.js", import.meta.url).href;

/** Runs one test that times out in its fixture, in a process of its own. */
function timedOut(timeout, prepareMs) {
  const script = `
    import test from "node:test";
    import { setTimeout as wait } from "node:timers/promises";
    import { applicationFixture } from ${JSON.stringify(helper)};
    test("slow fixture", { timeout: ${timeout} }, async (t) => {
      await applicationFixture(t, { prepareDataDir: () => wait(${prepareMs}) });
      await wait(60000, null, { ref: false });
    });`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  return new Promise((resolve) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), 45000);
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, output });
    });
  });
}

// A test that times out while its application still starts used to leave that
// application running, so the test process never ended.
for (const [when, timeout, prepareMs] of [
  ["before its folders exist", 1, 0],
  ["before its application starts", 200, 1500],
  ["while its application starts", 60, 0],
])
  test(`a fixture whose test times out ${when} leaves nothing running`, async () => {
    const { code, signal, output } = await timedOut(timeout, prepareMs);
    assert.equal(signal, null, output);
    assert.equal(code, 1, output);
    assert.match(output, /timed out after/);
  });
