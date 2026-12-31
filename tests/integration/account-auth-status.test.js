import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { AccountAuthStatus } from "../../server/features/accounts/auth-status.js";
import { applicationFixture } from "../helpers/application.js";

test("Claude login status uses the selected profile and returns no native credential details", async (t) => {
  const f = await applicationFixture(t);
  const account = f.application.accounts.create({ name: "Work", tool: "claude" });
  const binary = path.join(f.root, "claude-status");
  await fs.writeFile(
    binary,
    `#!${process.execPath}\nconst ok=process.env.CLAUDE_CONFIG_DIR===${JSON.stringify(path.join(f.dataDir, "profiles", account.id, "claude"))};console.log(JSON.stringify({loggedIn:ok,authMethod:'claude.ai',email:'private@example.invalid',accessToken:'synthetic-do-not-return'}));process.exitCode=ok?0:1;`,
    { mode: 0o700 },
  );
  f.application.accountAuthStatus.tools = () => [
    { id: "claude", installed: true, path: binary },
  ];
  const response = await f.request(`/api/accounts/${account.id}/auth-status`);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.state, "authenticated");
  assert.ok(result.checkedAt);
  assert.deepEqual(Object.keys(result).sort(), ["checkedAt", "state"]);
  assert.ok(!JSON.stringify(result).includes("private@"));
  assert.ok(!JSON.stringify(result).includes("synthetic-do-not-return"));
});

test("missing CLI and malformed output never claim a successful login", async (t) => {
  const f = await applicationFixture(t);
  const account = f.application.accounts.create({ name: "Work", tool: "claude" });
  f.application.accountAuthStatus.tools = () => [];
  let response = await f.request(`/api/accounts/${account.id}/auth-status`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).state, "unknown");
  response = await f.request("/api/accounts/missing/auth-status");
  assert.equal(response.status, 404);
});

for (const [output, exitCode, expected] of [
  ["not-json", 0, "unknown"],
  ['{"loggedIn":false}', 1, "unauthenticated"],
  ['{"loggedIn":true}', 2, "unknown"],
])
  test(`Claude auth probe handles exit ${exitCode} and ${expected} output`, async (t) => {
    const f = await applicationFixture(t);
    const account = f.application.accounts.create({ name: "Status", tool: "claude" });
    const binary = path.join(f.root, "status-cli");
    await fs.writeFile(
      binary,
      `#!${process.execPath}\nconsole.log(${JSON.stringify(output)});process.exitCode=${exitCode};`,
      { mode: 0o700 },
    );
    f.application.accountAuthStatus.tools = () => [
      { id: "claude", installed: true, path: binary },
    ];
    assert.equal(
      (await (await f.request(`/api/accounts/${account.id}/auth-status`)).json()).state,
      expected,
    );
  });

const openCodeStatus = ["--standalone", "auth", "list", "--format", "json"];
for (const [tool, args, output, exitCode, expected] of [
  ["codex", ["login", "status"], "Logged in using ChatGPT", 0, "authenticated"],
  [
    "codex",
    ["login", "status"],
    "Logged in using an API key - fixture-secret",
    0,
    "authenticated",
  ],
  ["codex", ["login", "status"], "Not logged in", 1, "unauthenticated"],
  ["codex", ["login", "status"], "unexpected output", 0, "unknown"],
  ["codex", ["login", "status"], "Logged in using ChatGPT", 2, "unknown"],
  ["opencode", openCodeStatus, "[]", 0, "unauthenticated"],
  [
    "opencode",
    openCodeStatus,
    '[{"id":"openrouter","connections":[{"type":"credential","method":"key"}]}]',
    0,
    "authenticated",
  ],
  [
    "opencode",
    openCodeStatus,
    '[{"id":"openai","connections":[{"type":"env","name":"OPENAI_API_KEY"}]}]',
    0,
    "unauthenticated",
  ],
  ["opencode", openCodeStatus, "unexpected output", 0, "unknown"],
  ["opencode", openCodeStatus, "[]", 1, "unknown"],
])
  test(`${tool} local status handles exit ${exitCode}: ${output}`, async (t) => {
    const f = await applicationFixture(t);
    const binary = path.join(f.root, "status-cli");
    await fs.writeFile(
      binary,
      `#!${process.execPath}\nconst ok=JSON.stringify(process.argv.slice(2))===${JSON.stringify(JSON.stringify(args))} && process.env.HOME===${JSON.stringify(f.home)}; console.${tool === "opencode" ? "log" : "error"}(${JSON.stringify(output)}); process.exitCode=ok?${exitCode}:3;`,
      { mode: 0o700 },
    );
    f.application.accountAuthStatus.tools = () => [
      { id: tool, installed: true, path: binary },
    ];
    const response = await f.request(`/api/accounts/local-${tool}/auth-status`);
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.state, expected);
    assert.ok(result.checkedAt);
    assert.ok(!JSON.stringify(result).includes("fixture-secret"));
  });

test("managed Codex status probe overrides both credential stores; local Codex does not", async (t) => {
  const f = await applicationFixture(t);
  const account = f.application.accounts.create({ name: "Managed", tool: "codex" });
  const binary = path.join(f.root, "codex-status");
  const expected = [
    "-c",
    'cli_auth_credentials_store="file"',
    "-c",
    'mcp_oauth_credentials_store="file"',
    "login",
    "status",
  ];
  await fs.writeFile(
    binary,
    `#!${process.execPath}\nconst ok=JSON.stringify(process.argv.slice(2))===${JSON.stringify(JSON.stringify(expected))};console.log(ok?"Logged in using ChatGPT":"wrong arguments");`,
    { mode: 0o700 },
  );
  f.application.accountAuthStatus.tools = () => [
    { id: "codex", installed: true, path: binary },
  ];
  const state = async (id) =>
    (await (await f.request(`/api/accounts/${id}/auth-status`)).json()).state;
  assert.equal(await state(account.id), "authenticated");
  assert.equal(await state("local-codex"), "unknown");
});

/**
 * A probe service whose Claude Code never answers and ignores SIGTERM; `wrapped`, only
 * the child of the installed command does, as with an npm launcher. `pid()` resolves
 * with the stubborn process.
 */
async function stubbornProbe(t, { wrapped = false, ...options } = {}) {
  const f = await applicationFixture(t);
  const { id } = f.application.accounts.create({ name: "Work", tool: "claude" });
  const stubborn = path.join(f.root, "stubborn-cli");
  const pidFile = path.join(f.root, "stubborn-pid");
  await fs.writeFile(
    stubborn,
    `#!${process.execPath}\nprocess.on("SIGTERM",()=>{});setInterval(()=>{},1000);require("node:fs").writeFileSync(${JSON.stringify(pidFile)},String(process.pid));`,
    { mode: 0o700 },
  );
  const wrapper = path.join(f.root, "wrapper-cli");
  await fs.writeFile(
    wrapper,
    `#!${process.execPath}\nrequire("node:child_process").spawn(${JSON.stringify(stubborn)},{stdio:"inherit"});`,
    { mode: 0o700 },
  );
  const status = new AccountAuthStatus({
    accounts: f.application.accounts,
    tools: () => [{ id: "claude", installed: true, path: wrapped ? wrapper : stubborn }],
    home: f.home,
    ...options,
  });
  // Read before the fixture's folder is gone, so that a failed test leaves no process.
  let running = null;
  const pid = async () => {
    for (let attempt = 0; attempt < 1000; attempt++) {
      const text = await fs.readFile(pidFile, "utf8").catch(() => "");
      if (text) return (running = Number(text));
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("The stubborn CLI did not start");
  };
  t.after(() => {
    try {
      if (running) process.kill(running, "SIGKILL");
    } catch {}
  });
  return { id, status, pid };
}
const within = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((resolve) => setTimeout(resolve, ms, "late").unref()),
  ]);
/** Waits until `pid` is gone; a killed grandchild is reaped a moment later. */
async function gone(pid) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      assert.equal(error.code, "ESRCH");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("The CLI is still running");
}

for (const wrapped of [false, true])
  test(`a status CLI that ignores SIGTERM is gone soon after the timeout${wrapped ? ", also below a launcher" : ""}`, async (t) => {
    // Long enough for the CLI to start on a busy machine.
    const { id, status, pid } = await stubbornProbe(t, { wrapped, timeout: 3000 });
    const probe = status.get(id);
    const running = await pid();
    const result = await within(probe, 8000);
    assert.equal(result.state, "unknown");
    await gone(running);
  });

test("closing ends a status CLI that ignores SIGTERM and starts no other", async (t) => {
  const { id, status, pid } = await stubbornProbe(t);
  const probe = status.get(id);
  const running = await pid();
  assert.notEqual(await within(status.close(), 4000), "late");
  await gone(running);
  assert.equal((await probe).state, "unknown");
  status.tools = () => assert.fail("a closed service starts no CLI");
  assert.equal((await status.get(id)).state, "unknown");
});
