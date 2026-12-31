// `driver.planLimits.read` against fake CLI binaries; the real CLIs are covered by the
// opt-in plan-limits-native.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cliDriver } from "../../server/features/clis/drivers.js";
import { requestClaudeUsage } from "../../server/features/clis/claude/plan-limits.js";

const now = Date.parse("2026-12-31T12:00:00Z");
const SECRET = "owner@example.com";

/** A fake CLI: records its pid and arguments, then runs `body`. */
async function fakeCli(t, body) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plan-limits-"));
  const command = path.join(dir, "cli");
  await fs.writeFile(
    command,
    `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync("started.tmp", JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }));
fs.renameSync("started.tmp", "started.json");
${body}
`,
    { mode: 0o700 },
  );
  const started = async () => {
    for (let attempt = 0; attempt < 500; attempt++) {
      try {
        return JSON.parse(await fs.readFile(path.join(dir, "started.json"), "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("The fake CLI did not start");
  };
  t.after(async () => {
    const file = await fs
      .readFile(path.join(dir, "started.json"), "utf8")
      .catch(() => "");
    try {
      if (file) process.kill(JSON.parse(file).pid, "SIGKILL");
    } catch {}
    await fs.rm(dir, { recursive: true, force: true });
  });
  const options = { command, args: [], env: { PATH: process.env.PATH }, cwd: dir, now };
  return { dir, options, started };
}

const gone = (pid) => assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
/** An orphan is reaped by init, shortly after its signal. */
async function ended(pid) {
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      process.kill(pid, 0);
    } catch {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  gone(pid);
}
const withoutSecret = (error) => {
  assert.ok(error instanceof Error);
  assert.doesNotMatch(`${error.stack}${JSON.stringify(error)}`, /owner@example/);
  return true;
};
const HANG = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";

/** An app-server that answers `initialize` and handles the limits request with `body`. */
const appServer = (body) => `
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (method === "initialize") send({ id, result: {} });
  if (method === "account/rateLimits/read") { ${body} }
});`;

test("Claude Code: read runs /usage without hooks, MCP servers or a saved session", async (t) => {
  const answer = {
    is_error: false,
    num_turns: 0,
    total_cost_usd: 0,
    result:
      "Current week (all models): 77% used · resets Jan 1, 2027 at 4pm (Europe/Berlin)",
  };
  const { options, started } = await fakeCli(
    t,
    `process.stderr.write("a warning");
// Ends only when stdin is closed.
process.stdin.resume().on("end", () => console.log(${JSON.stringify(JSON.stringify(answer))}));`,
  );
  assert.deepEqual(
    await cliDriver("claude").planLimits.read({ ...options, args: ["--account"] }),
    [
      {
        id: "week",
        kind: "week",
        model: null,
        windowMinutes: 10080,
        usedPercent: 77,
        resetsAt: Date.parse("2027-01-01T15:00:00Z"),
      },
    ],
  );
  assert.deepEqual((await started()).args, [
    "--account",
    "-p",
    "/usage",
    "--output-format",
    "json",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--settings",
    '{"disableAllHooks":true}',
  ]);
});

test("Claude Code: an answer without a limit is empty, a failure rejects without output", async (t) => {
  const read = async (body) =>
    cliDriver("claude").planLimits.read((await fakeCli(t, body)).options);
  const print = (value) => `console.log(${JSON.stringify(JSON.stringify(value))});`;
  assert.deepEqual(await read(print({ is_error: false, result: "API usage" })), []);
  assert.deepEqual(await read(print({ is_error: false })), []);
  await assert.rejects(read(print({ is_error: true, result: SECRET })), withoutSecret);
  await assert.rejects(read(`console.log("${SECRET}");`), withoutSecret);
  await assert.rejects(
    read(`console.error("${SECRET}"); process.exitCode = 1;`),
    withoutSecret,
  );
  const { options } = await fakeCli(t, "");
  await assert.rejects(
    cliDriver("claude").planLimits.read({
      ...options,
      command: path.join(options.cwd, "missing"),
    }),
  );
});

test("Claude Code: the event list of a verbose profile is read by its last result", async (t) => {
  const read = async (events) =>
    cliDriver("claude").planLimits.read(
      (await fakeCli(t, `console.log(${JSON.stringify(JSON.stringify(events))});`))
        .options,
    );
  const result = (percent, is_error = false) => ({
    type: "result",
    is_error,
    result: `Current session: ${percent}% used`,
  });
  const system = { type: "system", result: "Current session: 1% used" };
  const limits = await read([system, result(2), { type: "assistant" }, result(3)]);
  assert.deepEqual(
    limits.map(({ usedPercent }) => usedPercent),
    [3],
  );
  await assert.rejects(read([system, result(2, true)]), /plan limits/);
  await assert.rejects(read([system, { type: "assistant" }]), /plan limits/);
  await assert.rejects(read([]), /plan limits/);
});

test("Claude Code: a background child holding stdout neither delays nor loses the answer", async (t) => {
  for (const detached of [false, true]) {
    const { dir, options } = await fakeCli(
      t,
      `const child = require("node:child_process").spawn(process.execPath,
  ["-e", "setTimeout(() => {}, 15000)"], { stdio: ["ignore", "inherit", "ignore"], detached: ${detached} });
fs.writeFileSync("child.pid", String(child.pid));
child.unref();
console.log(JSON.stringify({ is_error: false, result: "Current session: 4% used" }));`,
    );
    const answer = await requestClaudeUsage(options, 5000);
    const pid = Number(await fs.readFile(path.join(dir, "child.pid"), "utf8"));
    assert.equal(answer.result, "Current session: 4% used");
    // One that left the process group is out of reach, but does not hold the answer up.
    if (detached) process.kill(pid, "SIGKILL");
    else await ended(pid);
  }
});

test("Claude Code: an abort or a timeout ends a process that ignores SIGTERM", async (t) => {
  const aborted = await fakeCli(t, HANG);
  const controller = new AbortController();
  const rejected = assert.rejects(
    cliDriver("claude").planLimits.read({
      ...aborted.options,
      signal: controller.signal,
    }),
    { name: "AbortError" },
  );
  const { pid } = await aborted.started();
  controller.abort();
  await rejected;
  gone(pid);

  const slow = await fakeCli(t, HANG);
  // Long enough for the fake to start and record its pid.
  await assert.rejects(requestClaudeUsage(slow.options, 2000), /too long/);
  gone((await slow.started()).pid);
});

test("Codex: read asks the app-server for the limits and closes it", async (t) => {
  const result = {
    accountId: SECRET,
    rateLimits: {
      limitId: "codex",
      primary: { usedPercent: 1, windowDurationMins: 10080, resetsAt: 1799200811 },
      secondary: null,
    },
  };
  const { options, started } = await fakeCli(
    t,
    appServer(`send({ id, result: ${JSON.stringify(result)} });`),
  );
  assert.deepEqual(
    await cliDriver("codex").planLimits.read({ ...options, args: ["-c", "a=1"] }),
    [
      {
        id: "codex:10080",
        kind: "week",
        model: null,
        windowMinutes: 10080,
        usedPercent: 1,
        resetsAt: 1799200811000,
      },
    ],
  );
  const { pid, args } = await started();
  assert.deepEqual(args, ["-c", "a=1", "app-server", "--listen", "stdio://"]);
  gone(pid);
});

test("Codex: a refused request and a crash reject without output", async (t) => {
  const refused = await fakeCli(
    t,
    appServer(`send({ id, error: { code: -32600, message: "${SECRET}" } });`),
  );
  const neutral = (error) =>
    withoutSecret(error) && error.message === "Codex failed to report its plan limits";
  await assert.rejects(cliDriver("codex").planLimits.read(refused.options), neutral);
  gone((await refused.started()).pid);
  const crashed = await fakeCli(t, `console.error("${SECRET}"); process.exitCode = 1;`);
  await assert.rejects(cliDriver("codex").planLimits.read(crashed.options), neutral);
  const command = path.join(crashed.dir, "missing");
  await assert.rejects(
    cliDriver("codex").planLimits.read({ ...crashed.options, command }),
    neutral,
  );
});

test("Codex: an abort ends an app-server that ignores SIGTERM", async (t) => {
  const { options, started } = await fakeCli(t, HANG);
  const controller = new AbortController();
  const rejected = assert.rejects(
    cliDriver("codex").planLimits.read({ ...options, signal: controller.signal }),
    { name: "AbortError" },
  );
  const { pid } = await started();
  controller.abort();
  await rejected;
  gone(pid);
});

test("an aborted signal starts no process", async (t) => {
  for (const id of ["claude", "codex"]) {
    const { dir, options } = await fakeCli(t, HANG);
    await assert.rejects(
      cliDriver(id).planLimits.read({ ...options, signal: AbortSignal.abort() }),
      { name: "AbortError" },
    );
    assert.deepEqual(await fs.readdir(dir), ["cli"], id);
  }
});
