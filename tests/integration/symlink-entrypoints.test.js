import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-main-entry-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const alias = path.join(root, "current"),
    dataDir = path.join(root, "data");
  await fs.symlink(project, alias);
  await fs.mkdir(dataDir);
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: root,
    AGENTPIER_DATA_DIR: dataDir,
    AGENTPIER_TAILSCALE_SOCKET: "invalid-relative-socket",
  };
  return { root, alias, env };
}
async function execute(t, args, env) {
  const result = promisify(execFile)(process.execPath, args, {
    env,
    encoding: "utf8",
    signal: t.signal,
    killSignal: "SIGKILL",
  });
  // execFile rejects immediately on abort; wait for the process to close before
  // fixture cleanup so a test deadline cannot leave a child using its directory.
  const closed = new Promise((resolve) => result.child.once("close", resolve));
  try {
    return await result;
  } catch (error) {
    throw new Error(`Entrypoint ${args.join(" ")} failed: ${error.message}`, {
      cause: error,
    });
  } finally {
    await closed;
  }
}
test("CLI entrypoints execute through symlinked release paths with inert invalid arguments", async (t) => {
  const { alias, root, env } = await fixture(t);
  for (const [file, args, pattern] of [
    ["scripts/release-install.mjs", ["--invalid"], /Invalid installer option/],
    ["scripts/service.mjs", ["invalid"], /install|status|stop/],
    ["scripts/tailscale.mjs", [], /socket must be an absolute path/],
    [
      "scripts/release-package.mjs",
      [path.join(root, "missing/output.aprelease")],
      /ENOENT/,
    ],
    ["scripts/release-manifest.mjs", [root], /No packaged releases/],
    [
      "server/features/operations/release-helper.js",
      [path.join(root, "absent.json")],
      /runReleaseHelper/,
    ],
    [
      "server/features/requests/codex-launch.js",
      [path.join(root, "absent.json")],
      /Unable to start/,
    ],
  ]) {
    const child = spawnSync(process.execPath, [path.join(alias, file), ...args], {
      env,
      encoding: "utf8",
      timeout: 5000,
    });
    assert.notEqual(child.status, 0, `${file} must execute its main function`);
    assert.match(child.stderr, pattern, file);
  }
});
test("operations doctor runs through a symlink without starting a service", async (t) => {
  const { alias, root, env } = await fixture(t);
  // Doctor runs the CLIs it finds: none of the host's may be among them.
  const preload = path.join(root, "hide-host-clis.mjs");
  const helper = pathToFileURL(path.join(project, "tests/helpers/host-clis.js"));
  await fs.writeFile(
    preload,
    `import { hideHostClis } from "${helper}";\nhideHostClis("/nowhere");\n`,
  );
  const child = spawnSync(
    process.execPath,
    ["--import", preload, path.join(alias, "scripts/operations.mjs"), "doctor"],
    {
      env: { ...env, PATH: root },
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 1024 * 1024,
    },
  );
  const report = JSON.parse(child.stdout);
  assert.ok(report.checks.some((check) => check.id === "platform"));
  assert.ok(report.checks.some((check) => check.id === "listener"));
  const clis = report.checks.filter((check) => check.id.startsWith("cli."));
  assert.ok(clis.length);
  assert.ok(clis.every((check) => check.summaryId === "toolMissing"));
});
test("native hook entrypoints keep their stdin protocol active through a symlink", async (t) => {
  const { alias, env } = await fixture(t);
  for (const [file, args] of [
    ["server/native-session-binding.js", ["--record"]],
    ["server/features/sessions/native-session-binding.js", ["--record"]],
    ["server/github-credentials.js", ["--git-credential", "get"]],
    ["server/features/repositories/github-credentials.js", ["--git-credential", "get"]],
    ["server/features/requests/claude-hook.js", []],
  ]) {
    const child = spawn(process.execPath, [path.join(alias, file), ...args], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    t.after(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    });
    child.stdout.resume();
    child.stderr.resume();
    child.stdin.on("error", () => {});
    const completed = once(child, "exit");
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(child.exitCode, null, `${file} must wait for its native stdin payload`);
    child.stdin.end(
      file.includes("github-credentials") ? "protocol=http\nhost=invalid\n\n" : "{}",
    );
    assert.equal((await completed)[0], 0, file);
  }
});
test(
  "importing symlinked executable modules remains inert and extra helper flags stay required",
  { timeout: 30000 },
  async (t) => {
    const { alias, env } = await fixture(t);
    const files = [
      "scripts/release-install.mjs",
      "scripts/release-package.mjs",
      "scripts/release-manifest.mjs",
      "scripts/operations.mjs",
      "scripts/service.mjs",
      "scripts/tailscale.mjs",
      "server/native-session-binding.js",
      "server/github-credentials.js",
      "server/features/sessions/native-session-binding.js",
      "server/features/repositories/github-credentials.js",
      "server/features/requests/claude-hook.js",
      "server/features/requests/codex-launch.js",
      "server/features/operations/release-helper.js",
    ];
    const code =
      files
        .map(
          (file) =>
            `await import(${JSON.stringify(pathToFileURL(path.join(alias, file)).href)});`,
        )
        .join("\n") + '\nconsole.log("imports-only");';
    const child = await execute(t, ["--input-type=module", "-e", code], env);
    // Node may print runtime warnings during these imports.
    // Successful exit and the exact marker prove import-only execution.
    assert.equal(child.stdout, "imports-only\n");
    for (const file of [
      "server/native-session-binding.js",
      "server/github-credentials.js",
    ]) {
      const inert = await execute(t, [path.join(alias, file)], env);
      assert.equal(inert.stdout, "");
      assert.equal(inert.stderr, "");
    }
  },
);

test(
  "an aborted entrypoint closes before its fixture can be removed",
  { timeout: 30000 },
  async (t) => {
    const { root, env } = await fixture(t);
    const pidFile = path.join(root, "child.pid");
    const controller = new AbortController();
    t.after(() => controller.abort());
    const pending = execute(
      { signal: controller.signal },
      [
        "-e",
        `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`,
      ],
      env,
    );
    const rejected = assert.rejects(
      pending,
      (error) => error.cause?.code === "ABORT_ERR",
    );
    let pid;
    while (!pid) {
      pid = await fs.readFile(pidFile, "utf8").catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (!pid) await delay(10, undefined, { signal: t.signal });
    }
    controller.abort();
    await rejected;
    assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
  },
);
