import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse } from "smol-toml";
import {
  ownerReviewedArgs,
  remoteLaunchArgs,
} from "../../server/features/requests/codex-launch-args.js";
import { appServerArgs } from "../../server/features/requests/codex-launch.js";
import { OUTER_SANDBOX_VARIABLE } from "../../server/lib/sandbox.js";

async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ap-codex-args-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  return { env: { CODEX_HOME: home }, cwd: home };
}
for (const resume of [false, true]) {
  test(`remote Codex moves attachment grants to the server (resume: ${resume})`, async (t) => {
    const options = await fixture(t);
    const directory = path.join(options.cwd, 'attachments "quoted"');
    const before = [
      "-c",
      'sandbox_mode="workspace-write"',
      "--add-dir",
      directory,
      ...(resume ? ["resume", "thread-id"] : []),
    ];
    const result = remoteLaunchArgs(before, options);
    assert.deepEqual(result.terminal, [
      ...(!resume ? ["-c", 'sandbox_mode="workspace-write"'] : []),
      ...(resume ? ["resume", "thread-id"] : []),
    ]);
    const server = appServerArgs([...result.terminal, ...result.overrides]);
    assert.equal(server.includes("--add-dir"), false);
    const roots = result.overrides.find((arg) =>
      arg.startsWith("sandbox_workspace_write.writable_roots="),
    );
    assert.deepEqual(parse(roots).sandbox_workspace_write.writable_roots, [directory]);
    assert.ok(server.includes(roots));
    assert.ok(server.includes('sandbox_mode="workspace-write"'));
    assert.ok(before.includes("--add-dir"));
  });
}
test("existing configured roots and explicit root overrides survive additional grants", async (t) => {
  const options = await fixture(t);
  await fs.writeFile(
    path.join(options.env.CODEX_HOME, "config.toml"),
    '[sandbox_workspace_write]\nwritable_roots=["/existing"]\nnetwork_access=false\n',
  );
  let result = remoteLaunchArgs(
    ["--add-dir=relative", "--add-dir", "relative", "-c", "model=unquoted-model"],
    options,
  );
  assert.deepEqual(parse(result.overrides[1]).sandbox_workspace_write.writable_roots, [
    "/existing",
    path.join(options.cwd, "relative"),
  ]);
  result = remoteLaunchArgs(
    [
      '--config=sandbox_workspace_write.writable_roots=["/override"]',
      "--add-dir",
      "/extra",
    ],
    options,
  );
  assert.deepEqual(parse(result.overrides[1]).sandbox_workspace_write.writable_roots, [
    "/override",
    "/extra",
  ]);
});
for (const bypass of ["--yolo", "--dangerously-bypass-approvals-and-sandbox"])
  test(`remote resume preserves YOLO on the server without passing ${bypass} to the TUI`, async (t) => {
    const options = await fixture(t);
    const args = [bypass, "--model", "chosen-model", "resume", "thread-id"];
    assert.deepEqual(remoteLaunchArgs(args, options), {
      terminal: ["--model", "chosen-model", "resume", "thread-id"],
      overrides: [
        "-c",
        'approval_policy="never"',
        "-c",
        'sandbox_mode="danger-full-access"',
      ],
    });
    assert.equal(args[0], bypass, "the original launch is not changed");
  });
test("remote resume keeps permission configuration on the owned server and other settings on the TUI", async (t) => {
  const options = await fixture(t);
  const permissions = [
    "approval_policy",
    "approvals_reviewer",
    "sandbox_mode",
    "default_permissions",
    "permissions.fixture.network.enabled",
    "network.enabled",
    "sandbox_workspace_write.network_access",
  ];
  for (const key of permissions) {
    for (const configArgs of [["-c", `${key}=true`], [`--config=${key}=true`]]) {
      const modelArgs = ["--config", 'model_reasoning_effort="high"'];
      const result = remoteLaunchArgs(
        [...configArgs, ...modelArgs, "resume", "thread-id"],
        options,
      );
      assert.deepEqual(result.terminal, [...modelArgs, "resume", "thread-id"]);
      assert.deepEqual(result.overrides, configArgs);
      assert.deepEqual(appServerArgs([...result.terminal, ...result.overrides]), [
        ...modelArgs,
        ...configArgs,
        "app-server",
        "--stdio",
      ]);
    }
  }
});
test("resume detection ignores option values and literal prompt arguments", async (t) => {
  const options = await fixture(t);
  for (const suffix of [
    ["--model", "resume"],
    ["--", "resume", "thread-id"],
  ]) {
    const args = ["--yolo", ...suffix];
    assert.deepEqual(remoteLaunchArgs(args, options), { terminal: args, overrides: [] });
  }
  const args = ["--model", "--yolo", "resume", "thread-id", "--", "--yolo"];
  assert.deepEqual(remoteLaunchArgs(args, options), { terminal: args, overrides: [] });
});
test("launches without grants and literal prompts retain their existing arguments", async (t) => {
  const options = await fixture(t);
  const args = [
    "--dangerously-bypass-approvals-and-sandbox",
    "--model",
    "--add-dir",
    "--",
    "--add-dir",
    "literal prompt",
  ];
  assert.deepEqual(remoteLaunchArgs(args, options), { terminal: args, overrides: [] });
  assert.throws(() => remoteLaunchArgs(["--add-dir"], options), /Missing/);
});
// AGENTPIER-402: Codex cannot apply its own Seatbelt sandbox inside nono
// ("sandbox-exec: sandbox_apply: Operation not permitted", exit 71), so nono is the
// boundary and Codex's sandbox is off; the approval policy stays untouched.
for (const resume of [false, true]) {
  test(`inside nono Codex runs without a sandbox of its own (resume: ${resume})`, async (t) => {
    const options = await fixture(t);
    options.env[OUTER_SANDBOX_VARIABLE] = "nono";
    const result = remoteLaunchArgs(
      [
        "-c",
        'sandbox_mode="workspace-write"',
        "--add-dir",
        path.join(options.cwd, "attachments"),
        ...(resume ? ["resume", "thread-id"] : ["--", "-c prompt"]),
      ],
      options,
    );
    const server = appServerArgs([...result.terminal, ...result.overrides]);
    for (const args of [server, resume ? result.overrides : result.terminal]) {
      assert.ok(args.includes('sandbox_mode="danger-full-access"'));
      assert.equal(args.includes('sandbox_mode="workspace-write"'), false);
    }
    assert.equal(
      [...result.terminal, ...result.overrides].some((arg) =>
        String(arg).startsWith("approval_policy"),
      ),
      false,
    );
    if (resume) assert.deepEqual(result.terminal, ["resume", "thread-id"]);
    // The pin comes before the prompt, never after `--`.
    else assert.deepEqual(result.terminal.slice(-2), ["--", "-c prompt"]);
  });
}
test("without nono the launch keeps Codex's own sandbox", async (t) => {
  const options = await fixture(t);
  const result = remoteLaunchArgs([], options);
  assert.deepEqual(result, { terminal: [], overrides: [] });
});

test("Codex approvals stay with the person unless a reviewer is configured", async (t) => {
  const options = await fixture(t);
  const pinned = ["-c", 'approvals_reviewer="user"'];
  assert.deepEqual(ownerReviewedArgs(["--no-alt-screen"], options), [
    "--no-alt-screen",
    ...pinned,
  ]);
  // A resumed TUI rejects permission settings: the pin moves to the owned server.
  assert.deepEqual(
    remoteLaunchArgs(ownerReviewedArgs(["resume", "thread-id"], options), options),
    { terminal: ["resume", "thread-id"], overrides: pinned },
  );
  for (const chosen of [
    ["-c", 'approvals_reviewer="auto_review"'],
    ["--config", "approvals_reviewer = 'auto_review'"],
    ['--config=approvals_reviewer="auto_review"'],
  ])
    assert.deepEqual(ownerReviewedArgs(chosen, options), chosen);
  // A prompt that only mentions the key is not an override.
  const prompt = ["--", "-c", "approvals_reviewer=x"];
  assert.deepEqual(ownerReviewedArgs(prompt, options), [...pinned, ...prompt]);
  assert.deepEqual(ownerReviewedArgs(["--yolo", ...prompt], options), [
    "--yolo",
    ...pinned,
    ...prompt,
  ]);
  await fs.writeFile(path.join(options.cwd, "config.toml"), "model = 'x'\n");
  assert.deepEqual(ownerReviewedArgs([], options), pinned);
  await fs.writeFile(
    path.join(options.cwd, "config.toml"),
    "approvals_reviewer = 'auto_review'\n",
  );
  assert.deepEqual(ownerReviewedArgs([], options), []);
  await fs.rm(path.join(options.cwd, "config.toml"));
  const project = path.join(options.cwd, "project");
  await fs.mkdir(path.join(project, ".codex"), { recursive: true });
  await fs.writeFile(
    path.join(project, ".codex", "config.toml"),
    'approvals_reviewer = "user"\n',
  );
  assert.deepEqual(ownerReviewedArgs([], { ...options, cwd: project }), []);
});
