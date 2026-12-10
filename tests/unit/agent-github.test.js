import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  githubAccessInput,
  githubServerArgs,
  githubServerEnv,
  githubServerName,
  memberGithub,
  missingScopes,
} from "../../server/features/assistants/agent-github.js";
import {
  assertWithinLead,
  grantInput,
  grantedKeys,
  memberInheritance,
  mergeGrants,
  removeGrants,
} from "../../server/features/assistants/member-grants.js";
import {
  mcpSections,
  mcpSnapshot,
} from "../../server/features/assistants/runtimes/openclaw/openclaw-config/mcp-servers.js";
import { assistantBootstrap } from "../../server/features/assistants/assistant-bootstrap.js";
import { execShellScript } from "../../server/features/assistants/exec-shell.js";
import { githubShellVariables } from "../../server/features/assistants/agent-github-shell.js";
import {
  GithubCredentials,
  readOnlyHelperFile,
  readOnlyPushMessage,
} from "../../server/features/repositories/github-credentials.js";
import {
  githubChoice,
  githubScopeGap,
} from "../../web/features/assistants/settings/agent-github-fields.js";

test("each level runs the GitHub MCP server with its own toolsets", () => {
  assert.deepEqual(githubServerArgs("read"), [
    "stdio",
    "--toolsets",
    "repos,issues,pull_requests,actions",
    "--read-only",
  ]);
  // Read and write gets every tool of its toolsets: no exclusions (AGENTPIER-134).
  assert.deepEqual(githubServerArgs("write"), [
    "stdio",
    "--toolsets",
    "repos,issues,pull_requests,actions",
  ]);
  assert.throws(() => githubServerArgs("admin"));
});

test("server names are stable tool prefixes per profile and level", () => {
  const read = githubServerName("profile-1", "read");
  assert.equal(read, githubServerName("profile-1", "read"));
  assert.notEqual(read, githubServerName("profile-1", "write"));
  assert.notEqual(read, githubServerName("profile-2", "read"));
  for (const name of [read, githubServerName("x", "write")])
    assert.match(name, /^github_r[ow]_[0-9a-f]{8}$/);
});

test("the token goes into the server's environment, the host only for Enterprise", () => {
  assert.deepEqual(githubServerEnv("https://github.com", "ghp_secret"), {
    GITHUB_PERSONAL_ACCESS_TOKEN: "ghp_secret",
  });
  assert.deepEqual(githubServerEnv("https://ghe.example.com", "t"), {
    GITHUB_PERSONAL_ACCESS_TOKEN: "t",
    GITHUB_HOST: "https://ghe.example.com",
  });
});

test("with the broker, the server takes its MCP door as host for every host kind", () => {
  const brokerUrl = "http://127.0.0.1:4567";
  for (const host of [
    "https://github.com",
    "https://acme.ghe.com",
    "https://ghe.example.com",
    undefined,
  ])
    assert.deepEqual(githubServerEnv(host, "access", { brokerUrl }), {
      GITHUB_PERSONAL_ACCESS_TOKEN: "access",
      GITHUB_HOST: brokerUrl,
    });
});

test("an access names a known profile and a level", () => {
  const credentials = [{ id: "p1" }];
  assert.equal(githubAccessInput(null, credentials), null);
  assert.deepEqual(
    githubAccessInput({ credentialId: "p1", level: "write" }, credentials),
    {
      credentialId: "p1",
      level: "write",
    },
  );
  for (const bad of [
    {},
    { credentialId: "p1" },
    { credentialId: "p1", level: "admin" },
    { credentialId: "p1", level: "read", token: "x" },
    [],
    "read",
  ])
    assert.throws(() => githubAccessInput(bad, credentials), { status: 400 });
  assert.throws(
    () => githubAccessInput({ credentialId: "gone", level: "read" }, credentials),
    {
      status: 409,
      key: "githubProfileUnavailable",
    },
  );
});

test("a member's GitHub access never exceeds its lead's live level", () => {
  const lead = {
    id: "lead",
    capabilities: {},
    shell: "off",
  };
  assert.deepEqual(grantInput({ github: "read" }), { github: "read" });
  assert.deepEqual(grantInput({ github: "none" }), {});
  assert.throws(() => grantInput({ github: "admin" }), { status: 400 });
  assert.deepEqual(memberGithub("write", { credentialId: "p", level: "read" }), {
    credentialId: "p",
    level: "read",
  });
  assert.deepEqual(memberGithub("read", { credentialId: "p", level: "write" }), {
    credentialId: "p",
    level: "read",
  });
  assert.equal(memberGithub("read", null), null);
  assert.equal(memberGithub(undefined, { credentialId: "p", level: "write" }), null);
  // The lead's ceiling: nothing without its own access, never above its level.
  assert.throws(() => assertWithinLead(lead, { github: "read" }, {}), {
    key: "teamGrantNotHeld",
  });
  assert.throws(
    () =>
      assertWithinLead(
        lead,
        { github: "write" },
        {
          github: { credentialId: "p", level: "read" },
        },
      ),
    { key: "teamGrantNotHeld" },
  );
  assertWithinLead(
    lead,
    { github: "read" },
    {
      github: { credentialId: "p", level: "write" },
    },
  );
  // Resolved live: the lead's current access decides, an ineligible lead grants none.
  const held = { credentialId: "p", level: "write" };
  assert.deepEqual(
    memberInheritance(lead, { github: "write" }, false, {}, held).github,
    held,
  );
  assert.equal(
    memberInheritance(lead, { github: "write" }, false, {}, null).github,
    null,
  );
  assert.equal(
    memberInheritance({ ...lead, archivedAt: "x" }, { github: "read" }, false, {}, held)
      .github,
    null,
  );
  assert.deepEqual(mergeGrants({ github: "read" }, { github: "write" }), {
    github: "write",
  });
  assert.deepEqual(mergeGrants({ github: "write" }, { github: "read" }), {
    github: "write",
  });
  assert.deepEqual(removeGrants({ github: "write", memory: true }, { github: "read" }), {
    memory: true,
  });
  assert.deepEqual(grantedKeys({ github: "read" }), ["github"]);
});

test("compiled servers carry the token only in their environment", () => {
  const token = "ghp_never_in_the_model";
  const server = {
    id: "github:p:read",
    name: githubServerName("p", "read"),
    transport: "stdio",
    command: "/opt/clis/github-mcp-server",
    args: githubServerArgs("read"),
  };
  const sections = mcpSections({
    profiles: [{ id: "a1", runtimeAgentId: "agent-a1" }],
    servers: [server],
    bindings: { a1: [server.id] },
    secrets: {
      [server.id]: { headers: {}, env: githubServerEnv("https://github.com", token) },
    },
  });
  const compiled = sections.servers[server.name];
  assert.equal(compiled.env.GITHUB_PERSONAL_ACCESS_TOKEN, token);
  assert.doesNotMatch(JSON.stringify(compiled.args), new RegExp(token));
  assert.deepEqual(sections.agentTools, { "agent-a1": [`${server.name}__*`] });
  // What AgentPier keeps about a start and the agent's instructions never hold it.
  assert.doesNotMatch(JSON.stringify(mcpSnapshot(sections)), new RegExp(token));
  const instructions = assistantBootstrap(
    { id: "a1", instructions: "" },
    {},
    {
      github: {
        profile: "Work",
        host: "https://github.com",
        level: "read",
        server: server.name,
        shell: true,
      },
    },
  );
  assert.match(instructions, /## GitHub/);
  assert.match(instructions, new RegExp(`${server.name}__\\*`));
  assert.match(instructions, /read-only/);
  assert.match(instructions, /gh and git use the same profile/);
  assert.match(instructions, /refuses git push/);
  assert.doesNotMatch(instructions, new RegExp(token));
  // Read and write names everything it can do, deleting repositories included.
  const write = assistantBootstrap(
    { id: "a1", instructions: "" },
    {},
    {
      github: {
        profile: "Work",
        host: "https://github.com",
        level: "write",
        server: server.name,
        shell: false,
      },
    },
  );
  assert.match(write, /read and write/);
  assert.match(write, /start workflows/);
  assert.match(write, /create, fork and delete repositories/);
  assert.doesNotMatch(write, /you cannot/);
  assert.doesNotMatch(write, /refuses git push/);
});

test("missing scopes are named only when the token's scopes are known", () => {
  assert.equal(missingScopes(null, "read"), null);
  assert.equal(missingScopes([], "read"), null);
  assert.deepEqual(missingScopes(["read:org"], "write"), ["repo"]);
  assert.deepEqual(missingScopes(["repo", "workflow"], "write"), []);
  assert.deepEqual(githubScopeGap({ scopes: ["gist"] }, "read"), ["repo"]);
  assert.equal(githubScopeGap({}, "read"), null);
});

test("the Work tab prefills the default profile for agents", () => {
  const profiles = [
    { id: "ghe", host: "https://ghe.example.com", agentDefault: true },
    { id: "other", host: "https://github.com", agentDefault: false },
    { id: "main", host: "https://github.com", agentDefault: true },
  ];
  assert.deepEqual(githubChoice(null, profiles), {
    level: null,
    credentialId: "main",
    profile: profiles[2],
    missing: false,
  });
  assert.equal(
    githubChoice({ credentialId: "other", level: "read" }, profiles).profile,
    profiles[1],
  );
  assert.equal(
    githubChoice({ credentialId: "gone", level: "read" }, profiles).missing,
    true,
  );
});

test("the exec wrapper sources only an agent's GitHub folder on its exec PATH", (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-github-sh-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  const folder = path.join(dir, "github-sessions", "agent-a1");
  fs.mkdirSync(path.join(folder, "bin"), { recursive: true });
  fs.writeFileSync(
    path.join(folder, "shell-env.sh"),
    `export GH_CONFIG_DIR='${folder}'\nunset GH_TOKEN\n`,
  );
  const wrapper = path.join(dir, "sh");
  fs.writeFileSync(wrapper, execShellScript(home), { mode: 0o700 });
  const probe = 'printf "%s|%s|%s" "$GH_CONFIG_DIR" "$GH_TOKEN" "$HOME"';
  // The wrapper as /bin/sh runs it, and under dash (Linux's /bin/sh) where present,
  // which splits words differently from bash (macOS's /bin/sh).
  const shells = [
    [wrapper],
    ...(fs.existsSync("/bin/dash") ? [["/bin/dash", wrapper]] : []),
  ];
  const run = (PATH, extra = {}, command = probe) => {
    const outputs = shells.map(([file, ...args]) =>
      execFileSync(file, [...args, "-c", command], {
        env: { PATH, GH_TOKEN: "owner-token", ...extra },
        encoding: "utf8",
      }),
    );
    for (const output of outputs) assert.equal(output, outputs[0]);
    return outputs[0];
  };
  assert.equal(run(`${path.join(folder, "bin")}:/usr/bin:/bin`), `${folder}||${home}`);
  // OpenClaw 2026.10.3 starts the shell without its pathPrepend entries on PATH and
  // exports them from OPENCLAW_PREPEND_PATH inside the command (fact d).
  const openclaw =
    'export PATH="${OPENCLAW_PREPEND_PATH}${PATH:+:$PATH}"; ' +
    `unset OPENCLAW_PREPEND_PATH; ${probe}`;
  assert.equal(
    run("/usr/bin:/bin", { OPENCLAW_PREPEND_PATH: path.join(folder, "bin") }, openclaw),
    `${folder}||${home}`,
  );
  // Without the folder on PATH nothing changes: the owner's environment stays.
  assert.equal(run("/usr/bin:/bin"), `|owner-token|${home}`);
  // A folder without its environment file is skipped.
  fs.rmSync(path.join(folder, "shell-env.sh"));
  assert.equal(run(`${path.join(folder, "bin")}:/usr/bin:/bin`), `|owner-token|${home}`);
});

test("an agent's shell environment refuses pushes to its host only for Read", async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-github-ro-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const github = new GithubCredentials({
    dataDir: dir,
    repositories: {
      listCredentials: () => [{ id: "p1", host: "https://ghe.example.com" }],
      listProjects: () => [],
      secretFile: () => path.join(dir, "missing.json"),
    },
    helperLocation: () => ({ node: "/node", script: "/helper.js", reads: [] }),
  });
  const shellEnv = async (level) => {
    const marker = await github.prepareAgent("a1", "p1", level);
    return {
      env: fs.readFileSync(path.join(path.dirname(marker), "shell-env.sh"), "utf8"),
      helper: path.join(marker, readOnlyHelperFile),
    };
  };
  const rewrites = [
    "https://ghe.example.com/",
    "git@ghe.example.com:",
    "ssh://git@ghe.example.com/",
  ];
  const read = await shellEnv("read");
  // Six credential entries, then the push rewrites, counted after them.
  assert.match(read.env, /^export GIT_CONFIG_COUNT=10$/m);
  rewrites.forEach((prefix, index) => {
    assert.match(
      read.env,
      new RegExp(
        `^export GIT_CONFIG_KEY_${6 + index}='url\\.agentpier-read-only://ghe\\.example\\.com/\\.pushInsteadOf'$`,
        "m",
      ),
    );
    assert.ok(read.env.includes(`GIT_CONFIG_VALUE_${6 + index}='${prefix}'\n`));
  });
  assert.ok(read.env.includes("GIT_CONFIG_VALUE_9='https://gist.ghe.example.com/'\n"));
  // The remote helper git runs for the rewritten URL names the reason and fails.
  assert.equal(fs.statSync(read.helper).mode & 0o777, 0o700);
  assert.throws(
    () => execFileSync(read.helper, [], { stdio: ["ignore", "ignore", "pipe"] }),
    (error) =>
      error.status === 1 && error.stderr.toString().trim() === readOnlyPushMessage,
  );
  // Read and write: no rewrite, no helper; switching back restores both.
  const write = await shellEnv("write");
  assert.doesNotMatch(write.env, /pushInsteadOf/);
  assert.match(write.env, /^export GIT_CONFIG_COUNT=6$/m);
  assert.equal(fs.existsSync(write.helper), false);
  assert.equal((await shellEnv("read")).env, read.env);
  assert.ok(fs.existsSync(read.helper));
});

test("a runtime without the exec wrapper reads the GitHub shell-env.sh as variables", async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-gh-vars-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, "github-sessions", "agent-a1");
  fs.mkdirSync(path.join(folder, "bin"), { recursive: true });
  const file = path.join(folder, "shell-env.sh");
  fs.writeFileSync(
    file,
    [
      "# comment",
      "export GH_CONFIG_DIR='/a b/c'",
      "export GH_NO_UPDATE_NOTIFIER=1 GIT_TERMINAL_PROMPT=0",
      "unset GH_TOKEN GH_HOST",
      "export GIT_CONFIG_VALUE_0='!'\\''/node'\\'' --x'",
      "export GIT_CONFIG_VALUE_1=''",
      "",
    ].join("\n"),
  );
  const marker = path.join(folder, "bin");
  assert.deepEqual(githubShellVariables(["/usr/local/bin", marker]), {
    GH_CONFIG_DIR: "/a b/c",
    GH_NO_UPDATE_NOTIFIER: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_VALUE_0: "!'/node' --x",
    GIT_CONFIG_VALUE_1: "",
  });
  // Only an agent's GitHub folder counts; a line of another form gives nothing.
  assert.deepEqual(githubShellVariables([path.join(dir, "bin")]), {});
  assert.deepEqual(githubShellVariables([]), {});
  fs.appendFileSync(file, "export X=$(id)\n");
  assert.deepEqual(githubShellVariables([marker]), {});
  fs.rmSync(file);
  assert.deepEqual(githubShellVariables([marker]), {});
});

test("an agent's shell files follow no link planted at their temporary names", async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-github-ln-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const github = new GithubCredentials({
    dataDir: dir,
    repositories: {
      listCredentials: () => [{ id: "p1", host: "https://ghe.example.com" }],
      listProjects: () => [],
      secretFile: () => path.join(dir, "missing.json"),
    },
    helperLocation: () => ({ node: "/node", script: "/helper.js", reads: [] }),
  });
  const folder = path.dirname(await github.prepareAgent("a1", "p1", "write"));
  const planted = [
    path.join(folder, "shell-env.sh"),
    path.join(folder, "bin", readOnlyHelperFile),
  ];
  const targets = planted.map((file, index) => {
    const target = path.join(dir, `owner-${index}.txt`);
    fs.writeFileSync(target, `kept-${index}`);
    fs.chmodSync(target, 0o644);
    fs.symlinkSync(target, `${file}.${process.pid}.tmp`);
    return target;
  });
  await github.prepareAgent("a1", "p1", "read");
  targets.forEach((target, index) => {
    assert.equal(fs.readFileSync(target, "utf8"), `kept-${index}`);
    assert.equal(fs.statSync(target).mode & 0o777, 0o644);
  });
  for (const file of planted) assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
});
