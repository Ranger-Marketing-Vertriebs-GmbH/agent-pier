// `driver.planLimits.read` against fake CLI binaries; the real CLIs are covered by the
// opt-in plan-limits-native.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
const SUBSCRIPTION =
  "You are currently using your subscription to power your Claude Code usage";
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
  // What Claude Code answers offline: a plan, but none of its limits.
  const offline = `${SUBSCRIPTION}\n\nWhat's contributing to your usage?\n ${SECRET}`;
  await assert.rejects(read(print({ is_error: false, result: offline })), withoutSecret);
  // Limits in words the parser does not know are an unreadable answer, not a failed read.
  const reworded = `${SUBSCRIPTION}\n\nThis week, all models: 77% used, new on Friday`;
  assert.deepEqual(await read(print({ is_error: false, result: reworded })), []);
  const limit = `${SUBSCRIPTION}\n\nCurrent session: 5% used`;
  assert.equal((await read(print({ is_error: false, result: limit }))).length, 1);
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

test("Claude Code: an answer that took a model turn rejects and says so", async (t) => {
  const answer = { num_turns: 1, result: `Current session: 5% used ${SECRET}` };
  for (const [is_error, exitCode] of [
    [false, 0],
    [true, 1],
  ]) {
    const body = `console.log(${JSON.stringify(JSON.stringify({ ...answer, is_error }))});
process.exitCode = ${exitCode};`;
    await assert.rejects(
      cliDriver("claude").planLimits.read((await fakeCli(t, body)).options),
      (error) => withoutSecret(error) && error.usedPlan === true,
    );
  }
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
  const provider = ["-c", 'model_provider="openai"'];
  assert.deepEqual(args, [
    "-c",
    "a=1",
    ...provider,
    "app-server",
    "--listen",
    "stdio://",
  ]);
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

/**
 * A `codex` as npm installs it: a launcher that ends on SIGTERM, and below it, on the
 * same pipes, a process running `body` that does not. `inner()` resolves with its pid.
 */
async function launcher(t, body, { detached = false, after = "" } = {}) {
  const source = `process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
${body}
require("node:fs").writeFileSync("inner.tmp", String(process.pid));
require("node:fs").renameSync("inner.tmp", "inner.pid");`;
  const cli = await fakeCli(
    t,
    `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(source)}],
  { stdio: "inherit", detached: ${detached} });
${after}`,
  );
  const inner = async () => {
    for (let attempt = 0; attempt < 500; attempt++) {
      const text = await fs
        .readFile(path.join(cli.dir, "inner.pid"), "utf8")
        .catch(() => "");
      if (text) {
        const pid = Number(text);
        t.after(() => {
          try {
            process.kill(pid, "SIGKILL");
          } catch {}
        });
        return pid;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("The launched process did not start");
  };
  return { ...cli, inner };
}
const inTime = (promise, ms = 4000) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("still waiting")), ms).unref(),
    ),
  ]);

test("Codex: an abort ends what a launcher started, though it ignores SIGTERM", async (t) => {
  const { options, inner } = await launcher(t, "");
  const controller = new AbortController();
  const rejected = assert.rejects(
    cliDriver("codex").planLimits.read({ ...options, signal: controller.signal }),
    { name: "AbortError" },
  );
  const pid = await inner();
  controller.abort();
  await inTime(rejected);
  await ended(pid);
});

test("Codex: an answer is not held up by what a launcher started", async (t) => {
  const primary = { usedPercent: 3, windowDurationMins: 300, resetsAt: null };
  const { options, inner } = await launcher(
    t,
    appServer(`send({ id, result: ${JSON.stringify({ rateLimits: { primary } })} });`),
  );
  const [limit] = await inTime(cliDriver("codex").planLimits.read(options), 8000);
  assert.equal(limit.usedPercent, 3);
  await ended(await inner());
});

test("Codex: a process that left the group does not hold a read up", async (t) => {
  const { options, inner } = await launcher(t, "", { detached: true });
  const controller = new AbortController();
  const rejected = assert.rejects(
    cliDriver("codex").planLimits.read({ ...options, signal: controller.signal }),
    { name: "AbortError" },
  );
  await inner();
  controller.abort();
  await inTime(rejected);
});

test("Codex: a launcher that ends by itself leaves no process behind", async (t) => {
  const { options, inner } = await launcher(t, "", {
    after: `setInterval(() => fs.existsSync("inner.pid") && process.exit(1), 10);`,
  });
  await inTime(assert.rejects(cliDriver("codex").planLimits.read(options)), 8000);
  await ended(await inner());
});

test("Codex: an app-server ends with the process that started it", async (t) => {
  const { dir, options, inner } = await launcher(t, "");
  const client = new URL(
    "../../server/features/clis/codex/history-client.js",
    import.meta.url,
  );
  const owner = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import fs from "node:fs";
import { CodexHistoryClient } from ${JSON.stringify(client.href)};
new CodexHistoryClient(${JSON.stringify(options.command)}, process.env, ${JSON.stringify(dir)});
// Like the forced exit of a shutdown that takes too long (server/index.js).
setInterval(() => fs.existsSync(${JSON.stringify(path.join(dir, "inner.pid"))}) && process.exit(1), 10);`,
    ],
    { stdio: "ignore" },
  );
  t.after(() => owner.kill("SIGKILL"));
  const exited = new Promise((resolve) => owner.once("exit", resolve));
  const pid = await inner();
  assert.equal(await inTime(exited), 1);
  await ended(pid);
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
