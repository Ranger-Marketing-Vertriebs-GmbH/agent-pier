import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import React from "react";
import { renderToString } from "react-dom/server";
import { applicationFixture } from "../helpers/application.js";
import { issue, connect, selection } from "../helpers/session-mcp.js";
import { approveShown, running, writeDraft } from "../helpers/mods.js";
import { MOD_PERMISSIONS } from "../../server/features/mods/mod-manifest.js";
import {
  callModTool,
  isModTool,
  modAuthorTools,
} from "../../server/features/mods/mod-session-tools.js";
import { createModApi } from "../../web/lib/mods/mod-api.js";
import { createRegistry } from "../../web/lib/mods/registry.js";
import { iconPaths } from "../../web/components/icon-paths.js";
import { topicInfo } from "../../web/lib/live/live-topics.js";
import { modNames } from "../../scripts/build-mod-names.mjs";
import { createGuideTopics } from "../../server/features/mods/mod-guide-topics.js";

const timeout = 60000;
const isMod = (name) => /^mods?_/.test(name);
const AUTHOR = [
  "mod_guide",
  "mod_create",
  "mod_check",
  "mod_install",
  "mod_reload",
  "mods_list",
  "mod_logs",
  "mod_disable",
];
const HOST_METHODS = [
  "notify.send",
  "sessions.list",
  "sessions.send",
  "sessions.start",
  "storage.get",
  "storage.set",
  "storage.delete",
  "storage.list",
];
const resultOf = (result) => {
  assert.equal(result.isError, undefined, JSON.stringify(result));
  return result.structuredContent ?? JSON.parse(result.content[0].text);
};
const errorOf = (result) => {
  assert.equal(result.isError, true, JSON.stringify(result));
  return JSON.parse(result.content[0].text);
};

const author = (tool = "claude") => ({
  tool,
  choices: {
    ...selection(["catalog:read", "mods:author"]),
    accountIds: [`local-${tool}`],
  },
});
const plain = (tool = "claude") => ({
  tool,
  choices: { ...selection(["catalog:read"]), accountIds: [`local-${tool}`] },
});
// The context the MCP endpoint builds for a session's own grant.
const contextOf = (issued) => ({ sessionId: issued.session.id });

test(
  "mods: authoring tools need the mods:author scope; none without mods",
  { timeout },
  async (t) => {
    const f = await applicationFixture(t);
    const a = f.application;
    const without = await connect(t, f, await issue(f, plain()));
    const names = (await without.listTools()).tools.map((tool) => tool.name);
    assert.ok(names.includes("notify"));
    assert.deepEqual(
      names.filter((name) => isMod(name)),
      [],
    );
    const withScope = await connect(t, f, await issue(f, author()));
    const listed = (await withScope.listTools()).tools;
    assert.deepEqual(
      listed.map((tool) => tool.name).filter((name) => isMod(name)),
      AUTHOR,
    );
    assert.match(
      listed.find((tool) => tool.name === "mod_guide").description,
      /read this before writing an AgentPier mod/i,
    );
    // "Mod" alone collides with the CLIs' own plugin authoring (Claude Code's "Make a mod").
    for (const name of [
      "mod_guide",
      "mod_create",
      "mod_check",
      "mod_install",
      "mod_reload",
    ])
      assert.match(
        listed.find((tool) => tool.name === name).description,
        /AgentPier mod/,
        name,
      );
    assert.deepEqual(Object.keys(modAuthorTools), AUTHOR);
    assert.ok(AUTHOR.every(isModTool) && isModTool("mod__x__y") && !isModTool("notify"));

    // AGENTPIER_MODS=off: no tool at all.
    const issued = await issue(f, author());
    const grant = a.sessionMcp.grantFor(issued.session.id);
    const off = { ...a, mods: { ...a.mods, enabledGlobally: false } };
    assert.deepEqual(
      a.mcpTools.list
        .call({ services: off }, grant, contextOf(issued))
        .map(([name]) => name)
        .filter((name) => isMod(name)),
      [],
    );
    await assert.rejects(callModTool(off, "mods_list", {}, contextOf(issued)), {
      code: "MOD_UNAVAILABLE",
    });
  },
);

test(
  "mods: create, check, install, approve, then a new session calls the scaffold's tool",
  { timeout },
  async (t) => {
    const f = await applicationFixture(t);
    const a = f.application;
    const client = await connect(t, f, await issue(f, author()));
    const call = (name, args) => client.callTool({ name, arguments: args });

    const listedTools = (await client.listTools()).tools;
    const listed = (name) => listedTools.find((tool) => tool.name === name).description;
    const listedCreate = listed("mod_create");
    const guide = resultOf(await call("mod_guide", { topic: "all" })).guide;
    assert.match(
      guide.split("\n").slice(0, 5).join(" "),
      /not a plugin.*\.claude-plugin.*mod_create/,
    );
    for (const word of [...MOD_PERMISSIONS, ...HOST_METHODS, "AGENTPIER_MODS=off"])
      assert.ok(guide.includes(word), `the guide names ${word}`);

    // Where the draft goes: AgentPier runs its own copy; the draft stays out of commits.
    for (const text of [guide, listedCreate])
      assert.match(text, /not commit/i, "the draft folder is left uncommitted");
    assert.match(guide, /own copy/);
    const created = resultOf(
      await call("mod_create", { id: "hello-mod", name: "Hello", dir: "mods/hello" }),
    );
    assert.deepEqual(created.files.sort(), [
      "README.md",
      "agentpier-mod.mjs",
      "mod.json",
      "server.mjs",
    ]);
    // The texts sessions read name the files the scaffold writes.
    const createText = listedCreate + " " + created.next;
    for (const file of created.files.filter((name) => name.endsWith(".mjs")))
      assert.ok(createText.includes(file), `mod_create names ${file}`);
    assert.ok(!/server\.js\b|agentpier-mod\.js\b/.test(createText));
    const folder = path.join(f.project, "mods/hello");
    assert.equal(
      await fs.readFile(path.join(folder, "agentpier-mod.mjs"), "utf8"),
      await fs.readFile(
        new URL("../../server/features/mods/client/agentpier-mod.mjs", import.meta.url),
        "utf8",
      ),
    );
    assert.equal(
      errorOf(
        await call("mod_create", { id: "hello-mod", name: "Hello", dir: "mods/hello" }),
      ).code,
      "MOD_DIR_NOT_EMPTY",
    );
    assert.equal(
      errorOf(await call("mod_create", { id: "out-mod", name: "Out", dir: "../out" }))
        .code,
      "MOD_DIR_OUTSIDE",
    );
    assert.deepEqual(resultOf(await call("mod_check", { dir: "mods/hello" })), {
      ok: true,
      issues: [],
    });
    assert.equal(
      errorOf(await call("mod_reload", { dir: "mods/hello" })).code,
      "MOD_NOT_INSTALLED",
    );

    const installed = resultOf(await call("mod_install", { dir: "mods/hello" }));
    assert.equal(installed.outcome, "pending");
    assert.match(installed.next, /owner must approve/);
    // A running session gets the tools after the owner reloads it; nothing else replaces them.
    for (const text of [
      installed.next,
      listed("mod_install"),
      listed("mod_reload"),
      guide,
    ])
      assert.match(text, /Reload & resume/);
    assert.match(installed.next, /instead of falling back to another scheduler/);
    // mod_reload republishes files; it is not the session's Reload & resume.
    for (const text of [listed("mod_reload"), guide])
      assert.match(
        text,
        /republishes the mod's files; it does not reload this session|republishes the mod's files and does not reload this session/,
      );
    assert.deepEqual(resultOf(await call("mods_list", {})).mods, [
      {
        id: "hello-mod",
        name: "Hello",
        version: "0.1.0",
        status: "stopped",
        enabled: false,
        pending: true,
        tools: [],
        hooks: [],
        hookNotes: [],
      },
    ]);
    await approveShown(a.mods, "hello-mod");
    await a.mods.setEnabled("hello-mod", true);
    await running(a.mods, "hello-mod");

    const issued = await issue(f, author("codex"));
    const fresh = await connect(t, f, issued);
    const tool = (await fresh.listTools()).tools.find(
      (entry) => entry.name === "mod__hello_mod__hello",
    );
    assert.ok(tool, "the new session lists the mod's tool");
    assert.deepEqual(tool.inputSchema.required, ["name"]);
    let calls = 0;
    const callTool = a.mods.callTool;
    a.mods.callTool = (...args) => {
      calls += 1;
      return callTool(...args);
    };
    const answer = resultOf(
      await fresh.callTool({ name: "mod__hello_mod__hello", arguments: { name: "Ada" } }),
    );
    assert.deepEqual(answer, {
      greeting: "Hello, Ada!",
      session: {
        id: issued.session.id,
        cli: "codex",
        projectId: a.sessionMcp.grantFor(issued.session.id).projectIds[0] ?? null,
      },
    });
    assert.equal(calls, 1);
    const wrong = await fresh.callTool({
      name: "mod__hello_mod__hello",
      arguments: { name: 7 },
    });
    assert.equal(wrong.isError, true);
    assert.equal(calls, 1, "wrong input never reaches the mod");

    // A broken manifest is reported, the folder is never run.
    await fs.writeFile(path.join(folder, "mod.json"), JSON.stringify({ id: "X" }));
    const broken = resultOf(await call("mod_check", { dir: "mods/hello" }));
    assert.equal(broken.ok, false);
    assert.ok(broken.issues.some((issue) => issue.startsWith("id:")));
  },
);

test("mods: check reports syntax errors and a missing server entry", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f, author());
  const call = (name, input) =>
    callModTool(f.application, name, input, contextOf(issued));
  await call("mod_create", { id: "syn", name: "Syn", dir: "syn" });
  const server = path.join(f.project, "syn", "server.mjs");
  await fs.writeFile(server, "export const = ;\n");
  const result = await call("mod_check", { dir: "syn" });
  assert.equal(result.ok, false);
  assert.match(result.issues[0], /^server: .*SyntaxError/s);
  await fs.rm(server);
  assert.deepEqual(await call("mod_check", { dir: "syn" }), {
    ok: false,
    issues: ["server: server.mjs does not exist"],
  });
});

test("mods: check reports a hook written for another version of its point", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f, author());
  const call = (name, input) =>
    callModTool(f.application, name, input, contextOf(issued));
  await call("mod_create", { id: "old-hook", name: "Old hook", dir: "old-hook" });
  const file = path.join(f.project, "old-hook", "mod.json");
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  const write = (version) =>
    fs.writeFile(
      file,
      JSON.stringify({
        ...manifest,
        hooks: [{ point: "notification.beforeSend", version }],
      }),
    );
  await write(1);
  assert.deepEqual(await call("mod_check", { dir: "old-hook" }), {
    ok: true,
    issues: [],
  });
  await write(2);
  const result = await call("mod_check", { dir: "old-hook" });
  assert.equal(result.ok, false);
  assert.deepEqual(result.issues, [
    "hooks: notification.beforeSend is written for version 2, but this AgentPier offers version 1; the hook would never run",
  ]);
});

test("mods: the template checks clean inside a commonjs project", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f, author());
  const call = (name, input) =>
    callModTool(f.application, name, input, contextOf(issued));
  await fs.mkdir(path.join(f.project, "cjs"));
  await fs.writeFile(
    path.join(f.project, "cjs", "package.json"),
    JSON.stringify({ type: "commonjs" }),
  );
  await call("mod_create", { id: "cjs-mod", name: "Cjs", dir: "cjs/mod" });
  assert.deepEqual(await call("mod_check", { dir: "cjs/mod" }), { ok: true, issues: [] });
});

test("mods: a session disables only the mods it submitted", async (t) => {
  const f = await applicationFixture(t);
  const a = f.application;
  const mine = await issue(f, author());
  const other = await issue(f, author());
  const call = (issued, name, input) => callModTool(a, name, input, contextOf(issued));
  await writeDraft(f.project, "echo");
  await call(mine, "mod_install", { dir: "echo" });
  await assert.rejects(call(other, "mod_disable", { id: "echo" }), {
    code: "MOD_NOT_YOURS",
    status: 403,
  });
  await approveShown(a.mods, "echo");
  await a.mods.setEnabled("echo", true);
  // After approval the active revision still names its submitter.
  assert.deepEqual(await call(mine, "mod_disable", { id: "echo" }), {
    id: "echo",
    enabled: false,
    status: "stopped",
  });
  await assert.rejects(call(other, "mod_disable", { id: "echo" }), {
    code: "MOD_NOT_YOURS",
  });
  const logs = await call(mine, "mod_logs", { id: "echo", tail: 5 });
  assert.equal(logs.id, "echo");
  // Text lines with who wrote them in a fixed field: "<time> agentpier: …" or "… mod: …".
  assert.ok(logs.lines.length > 0);
  for (const line of logs.lines)
    assert.match(line, /^(\d{4}-\d\d-\d\dT[\d:.]+Z|-) (agentpier|mod): /);
  assert.ok(logs.lines.some((line) => / agentpier: Started revision /.test(line)));
  await assert.rejects(call(mine, "mod_logs", { id: "echo", tail: 501 }), {
    code: "MOD_INVALID",
    status: 400,
  });
});

test("mods: a tool whose schema zod cannot read is skipped and logged", async (t) => {
  const f = await applicationFixture(t);
  const a = f.application;
  const issued = await issue(f, author());
  await writeDraft(f.project, "echo", {
    manifest: {
      tools: [
        { name: "good", description: "Good", inputSchema: { type: "object" } },
        {
          name: "bad",
          description: "Bad",
          inputSchema: { type: "object", if: {}, then: {} },
        },
      ],
    },
  });
  await callModTool(a, "mod_install", { dir: "echo" }, contextOf(issued));
  await approveShown(a.mods, "echo");
  await a.mods.setEnabled("echo", true);
  await running(a.mods, "echo");
  const grant = a.sessionMcp.grantFor(issued.session.id);
  const names = a.mcpTools.list(grant, contextOf(issued)).map(([name]) => name);
  assert.ok(names.includes("mod__echo__good"));
  assert.ok(!names.includes("mod__echo__bad"));
  assert.ok(
    a.mods
      .logs("echo")
      .some(
        (line) =>
          line.source === "agentpier" && line.text.includes("Tool bad is not offered"),
      ),
  );
  await assert.rejects(callModTool(a, "mod__echo__bad", {}, contextOf(issued)), {
    code: "MOD_TOOL_UNKNOWN",
    status: 404,
  });
  assert.deepEqual(
    (await callModTool(a, "mod__echo__good", { x: 1 }, contextOf(issued))).echo.input,
    { x: 1 },
  );
});

test("mods: an unreadable mod index leaves a session's other tools in place", async (t) => {
  const f = await applicationFixture(t);
  const a = f.application;
  await fs.mkdir(path.join(f.dataDir, "mods"), { recursive: true });
  await fs.writeFile(path.join(f.dataDir, "mods", "index.json"), "{ not json");
  const issued = await issue(f, author());
  const client = await connect(t, f, issued);
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  assert.ok(names.includes("notify"), "the non-mod tools stay");
  assert.deepEqual(
    names.filter((name) => isMod(name)),
    AUTHOR,
  );
  const result = await client.callTool({ name: "mods_list", arguments: {} });
  assert.equal(errorOf(result).code, "MOD_INDEX_UNREADABLE");
  // The owner's page still learns of the problem.
  const response = await f.request("/api/mods");
  assert.equal(response.status, 500);
  assert.equal((await response.json()).code, "MOD_INDEX_UNREADABLE");
  assert.ok(a.mods);
});

test("mods: a session an Autopilot order or a ticket sequence holds gets no mod tools", async (t) => {
  const f = await applicationFixture(t);
  const a = f.application;
  await writeDraft(f.project, "echo");
  const owner = await issue(f, author());
  await callModTool(a, "mod_install", { dir: "echo" }, contextOf(owner));
  await approveShown(a.mods, "echo");
  await a.mods.setEnabled("echo", true);
  await running(a.mods, "echo");
  const ticket = { source: "github", key: "o/r#1", title: "T", url: "" };
  const attached = await issue(f, author());
  const sequence = await issue(f, author());
  const byHand = await issue(f, { ...author(), session: { ticket } });
  const grants = new Map(
    [attached, sequence, byHand].map((issued) => [
      issued,
      a.sessionMcp.grantFor(issued.session.id),
    ]),
  );
  const sessionOrder = a.autopilot.sessionOrder;
  a.autopilot.sessionOrder = (id) =>
    id === attached.session.id ? { id: "order" } : sessionOrder(id);
  t.after(() => (a.autopilot.sessionOrder = sessionOrder));
  const { items } = a.ticketSequenceStore.append("p-seq", f.project, [
    {
      ...ticket,
      kind: "session",
      options: { session: { tool: "claude" }, allowMerge: false },
    },
  ]);
  a.ticketSequenceStore.patch("p-seq", items[0].id, {
    state: "running",
    sessionId: sequence.session.id,
  });
  const listed = (issued) =>
    a.mcpTools
      .list(grants.get(issued), contextOf(issued))
      .map(([name]) => name)
      .filter((name) => isMod(name));
  for (const held of [attached, sequence]) {
    assert.deepEqual(listed(held), []);
    await assert.rejects(callModTool(a, "mods_list", {}, contextOf(held)), {
      code: "MOD_UNAVAILABLE",
    });
    await assert.rejects(callModTool(a, "mod__echo__say", {}, contextOf(held)), {
      code: "MOD_UNAVAILABLE",
    });
  }
  // A session the owner started from a ticket by hand keeps them.
  assert.deepEqual(listed(byHand), [...AUTHOR, "mod__echo__say"]);
  assert.ok(
    Array.isArray((await callModTool(a, "mods_list", {}, contextOf(byHand))).mods),
  );
});

test("mods: a pending request under another mod's id does not let a session disable it", async (t) => {
  const f = await applicationFixture(t);
  const a = f.application;
  const owner = await issue(f, author());
  const intruder = await issue(f, author());
  const call = (issued, name, input) => callModTool(a, name, input, contextOf(issued));
  await writeDraft(f.project, "echo");
  await call(owner, "mod_install", { dir: "echo" });
  await approveShown(a.mods, "echo");
  await a.mods.setEnabled("echo", true);
  // The intruder submits a draft under the same id: it waits for the owner.
  await writeDraft(f.project, "echo", { name: "copy", version: "X" });
  assert.equal((await call(intruder, "mod_reload", { dir: "copy" })).outcome, "pending");
  assert.equal(a.mods.get("echo").pending.sessionId, intruder.session.id);
  await assert.rejects(call(intruder, "mod_disable", { id: "echo" }), {
    code: "MOD_NOT_YOURS",
    status: 403,
  });
  assert.equal(a.mods.get("echo").enabled, true);
});

// ---- The web part: scaffold, check and the guide's chapter ----

const ROOT = new URL("../../", import.meta.url);
const GUIDE_FILE = new URL("server/features/mods/guide/mod-guide.md", ROOT);

// The `api` members a web part receives, read from the real object (mod-api.js) with the
// host's `api.ui` component names (useModsRuntime.js): "api.routes.add", "api.ui.Button", …
async function apiMembers() {
  const runtime = await fs.readFile(
    new URL("web/lib/mods/useModsRuntime.js", ROOT),
    "utf8",
  );
  const uiNames = [...runtime.match(/const ui = \{([^}]*)\}/)[1].matchAll(/\w+/g)].map(
    (match) => match[0],
  );
  assert.ok(uiNames.includes("Button"));
  const api = createModApi({
    mod: { id: "x", version: "1.0.0" },
    registry: createRegistry(),
    React,
    navigate() {},
    request: async () => null,
    language: () => "en",
    useLanguage: () => "en",
    useTopic: () => ({}),
    ui: Object.fromEntries(uiNames.map((name) => [name, () => null])),
  });
  const names = [];
  const walk = (value, prefix) => {
    for (const [key, member] of Object.entries(value)) {
      const name = `${prefix}.${key}`;
      if (member && typeof member === "object" && key !== "React") walk(member, name);
      else names.push(name);
    }
  };
  walk(api, "api");
  return names;
}

// The files of the guide's complete example: fences tagged with a file name
// (```json mod.json, ```js server.mjs, ```js web/main.mjs).
function guideExample(guide) {
  const files = new Map();
  for (const match of guide.matchAll(/^```(?:json|js) ([\w./-]+)\n([\s\S]*?)^```$/gm))
    files.set(match[1], match[2]);
  return files;
}

// Activates a web entry in Node with the real api and registry; returns both.
async function activateWeb(file, { topic = {} } = {}) {
  const registry = createRegistry();
  const navigated = [];
  const api = createModApi({
    mod: { id: "demo", version: "1.0.0", name: "Demo" },
    registry,
    React,
    navigate: (route) => navigated.push(route),
    request: async () => null,
    language: () => "en",
    useLanguage: () => "en",
    useTopic: () => topic,
    ui: { Button: (props) => React.createElement("button", props) },
  });
  const module = await import(`${pathToFileURL(file).href}?${Date.now()}`);
  const dispose = await module.activate(api);
  return { registry, dispose, navigated };
}

test("mods: a web scaffold checks clean, imports nothing and adds a page and a menu entry", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f, author());
  const call = (name, input) =>
    callModTool(f.application, name, input, contextOf(issued));
  const created = await call("mod_create", {
    id: "web-mod",
    name: 'Web\'s "mod"',
    dir: "webmod",
    web: true,
  });
  assert.ok(created.files.includes("web/main.mjs"));
  const folder = path.join(f.project, "webmod");
  const manifest = JSON.parse(await fs.readFile(path.join(folder, "mod.json"), "utf8"));
  assert.equal(manifest.web, "web/main.mjs");
  const source = await fs.readFile(path.join(folder, "web/main.mjs"), "utf8");
  assert.doesNotMatch(
    source,
    /^\s*import\b|\bimport\s*\(/m,
    "the scaffold imports nothing",
  );
  assert.deepEqual(await call("mod_check", { dir: "webmod" }), { ok: true, issues: [] });
  const { registry } = await activateWeb(path.join(folder, "web/main.mjs"));
  assert.deepEqual(
    registry.list("route").map((item) => item.path),
    [""],
  );
  assert.equal(registry.list("menu").length, 1);
  const Page = registry.list("route")[0].component;
  assert.match(
    renderToString(React.createElement(Page, { path: "" })),
    /Hello from the mod demo/,
  );
  // Without `web` the scaffold stays as before.
  await call("mod_create", { id: "plain-mod", name: "Plain", dir: "plain" });
  await assert.rejects(fs.stat(path.join(f.project, "plain/web")));
});

test("mods: a web-only scaffold has no server, client or tools, checks clean and installs", async (t) => {
  const f = await applicationFixture(t);
  const a = f.application;
  const issued = await issue(f, author());
  const call = (name, input) => callModTool(a, name, input, contextOf(issued));
  const created = await call("mod_create", {
    id: "view-only",
    name: "View only",
    dir: "viewonly",
    web: true,
    server: false,
  });
  assert.deepEqual(created.files.sort(), ["README.md", "mod.json", "web/main.mjs"]);
  assert.match(created.next, /web/);
  assert.doesNotMatch(created.next, /server\.mjs/);
  const folder = path.join(f.project, "viewonly");
  const manifest = JSON.parse(await fs.readFile(path.join(folder, "mod.json"), "utf8"));
  assert.equal(manifest.server, undefined);
  assert.equal(manifest.tools, undefined);
  assert.deepEqual(manifest.permissions, []);
  assert.equal(manifest.web, "web/main.mjs");
  const readme = await fs.readFile(path.join(folder, "README.md"), "utf8");
  assert.doesNotMatch(readme, /server\.mjs|agentpier-mod\.mjs/);
  assert.match(readme, /web\/main\.mjs/);
  await assert.rejects(fs.stat(path.join(folder, "server.mjs")));
  await assert.rejects(fs.stat(path.join(folder, "agentpier-mod.mjs")));
  assert.deepEqual(await call("mod_check", { dir: "viewonly" }), {
    ok: true,
    issues: [],
  });
  // It installs as it is: submitted, approved and enabled without a process.
  assert.equal((await call("mod_install", { dir: "viewonly" })).outcome, "pending");
  await approveShown(a.mods, "view-only");
  await a.mods.setEnabled("view-only", true);
  assert.equal(a.mods.get("view-only").enabled, true);
  // server: true is the default; server: false needs the web part.
  const full = await call("mod_create", { id: "full-mod", name: "Full", dir: "full" });
  assert.ok(full.files.includes("server.mjs"));
  for (const input of [
    { id: "no-web", name: "No web", dir: "nw", server: false },
    { id: "no-web", name: "No web", dir: "nw", server: false, web: false },
  ])
    await assert.rejects(call("mod_create", input), (error) => {
      assert.equal(error.code, "MOD_INVALID");
      assert.match(error.message, /server: false needs web: true/);
      return true;
    });
  await assert.rejects(fs.stat(path.join(f.project, "nw")));
});

test("mods: check refuses package imports, JSX, imports leaving web/, a missing activate and unserved files", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f, author());
  const call = (name, input) =>
    callModTool(f.application, name, input, contextOf(issued));
  await call("mod_create", { id: "web-mod", name: "Web", dir: "w", web: true });
  const web = (file) => path.join(f.project, "w", "web", file);
  const scaffold = await fs.readFile(web("main.mjs"), "utf8");
  const check = () => call("mod_check", { dir: "w" });
  const issuesWith = async (pattern) => {
    const result = await check();
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.ok(
      result.issues.some((item) => pattern.test(item)),
      `${pattern} in ${JSON.stringify(result.issues)}`,
    );
  };

  await fs.writeFile(web("main.mjs"), `import React from "react";\n${scaffold}`);
  await issuesWith(/web\/main\.mjs.*"react"/);

  await fs.writeFile(
    web("main.mjs"),
    `${scaffold}\nexport const view = <div>hi</div>;\n`,
  );
  await issuesWith(/web\/main\.mjs.*JSX/);

  await fs.writeFile(web("helper.mjs"), `import "../server.mjs";\nexport const a = 1;\n`);
  await fs.writeFile(web("main.mjs"), `import { a } from "./helper.mjs";\n${scaffold}`);
  await issuesWith(/web\/helper\.mjs.*"\.\.\/server\.mjs"/);
  await fs.rm(web("helper.mjs"));

  await fs.writeFile(
    web("main.mjs"),
    `${scaffold}\nexport const load = () => import("https://example.com/x.mjs");\n`,
  );
  await issuesWith(/web\/main\.mjs.*"https:\/\/example\.com\/x\.mjs"/);
  await fs.writeFile(web("main.mjs"), `${scaffold}\nexport * from "/api/x.mjs";\n`);
  await issuesWith(/web\/main\.mjs.*"\/api\/x\.mjs"/);

  await fs.writeFile(web("style.css"), "p { color: red; }\n");
  await fs.writeFile(web("main.mjs"), `import "./style.css";\n${scaffold}`);
  await issuesWith(/web\/main\.mjs.*"\.\/style\.css".*import\.meta\.url/);

  for (const source of [
    "export function start(api) {}\n",
    "export const activate = 5;\n",
    "const a = 1;\nexport { a as activate };\n",
  ]) {
    await fs.writeFile(web("main.mjs"), source);
    await issuesWith(/web\/main\.mjs.*activate/);
  }
  for (const source of [
    "export const activate = async (api) => {};\n",
    "function start(api) {}\nexport { start as activate };\n",
  ]) {
    await fs.writeFile(web("main.mjs"), source);
    assert.deepEqual(await check(), { ok: true, issues: [] }, source);
  }

  // Imports inside web/, and the words in strings and comments, pass.
  await fs.writeFile(
    web("parts.mjs"),
    "export const label = 'import x from \"react\"';\n",
  );
  await fs.writeFile(
    web("main.mjs"),
    `// import React from "react";\nimport { label } from "./parts.mjs";\nconst re = /"/;\n${scaffold}`,
  );
  await fs.writeFile(web("notes.txt"), "x");
  await issuesWith(/web\/notes\.txt.*will not be served/);
  await fs.rm(web("notes.txt"));
  assert.deepEqual(await check(), { ok: true, issues: [] });

  await fs.rm(web("main.mjs"));
  await issuesWith(/^web: web\/main\.mjs does not exist/);

  // web/ itself may not be a symbolic link.
  await fs.rename(path.join(f.project, "w", "web"), path.join(f.project, "elsewhere"));
  await fs.symlink(path.join(f.project, "elsewhere"), path.join(f.project, "w", "web"));
  await issuesWith(/^web: web is a symbolic link/);
});

test("mods: the guide's web part chapter names every api member and its example works", async (t) => {
  const guide = await fs.readFile(GUIDE_FILE, "utf8");
  const chapter = guide.slice(guide.indexOf("\n## The web part"));
  // The title and every chapter occur once (no pasted duplicates).
  const headings = guide.split("\n").filter((line) => /^##? /.test(line));
  assert.equal(headings[0], "# AgentPier mod guide (API version 1)");
  assert.deepEqual(headings, [...new Set(headings)], "every heading occurs once");
  assert.equal(guide.split("# AgentPier mod guide").length, 2);
  assert.ok(guide.includes("\n## The web part\n"), "the chapter exists");
  // Icon names a mod may use (menu entries, api.icons.replace), all listed.
  for (const name of Object.keys(iconPaths))
    assert.ok(chapter.includes(`\`${name}\``), `the chapter lists the icon ${name}`);
  for (const name of await apiMembers())
    assert.ok(chapter.includes(name), `the web part chapter names ${name}`);
  for (const word of [
    "composer.toolbar",
    "session.header",
    "sidebar",
    "settings",
    "?mods=off",
    "/m/",
    "MOD_TIMEOUT",
    "MOD_NOT_RUNNING",
    "host.live.signal",
    "connect({",
    ".woff2",
    // Found by the quick-notes example: mod dialogs open outside the area's markup, a
    // command cannot render, there is no text field component.
    "open above the page, outside the markup",
    "cannot render anything",
    "There is no text field component",
  ])
    assert.ok(chapter.includes(word), `the chapter names ${word}`);

  // The example: checked, installed, its route and live topic answer, its web part runs.
  const files = guideExample(chapter);
  assert.deepEqual([...files.keys()].sort(), ["mod.json", "server.mjs", "web/main.mjs"]);
  const f = await applicationFixture(t);
  const a = f.application;
  const issued = await issue(f, author());
  const call = (name, input) => callModTool(a, name, input, contextOf(issued));
  const folder = path.join(f.project, "example");
  await fs.mkdir(path.join(folder, "web"), { recursive: true });
  for (const [file, content] of files)
    await fs.writeFile(path.join(folder, file), content);
  await fs.copyFile(
    new URL("server/features/mods/client/agentpier-mod.mjs", ROOT),
    path.join(folder, "agentpier-mod.mjs"),
  );
  assert.deepEqual(await call("mod_check", { dir: "example" }), { ok: true, issues: [] });
  const { id } = JSON.parse(files.get("mod.json"));
  await call("mod_install", { dir: "example" });
  await approveShown(a.mods, id);
  await a.mods.setEnabled(id, true);
  await running(a.mods, id);
  const added = await a.mods.callRoute(id, {
    method: "POST",
    path: "/notes",
    body: { text: "Buy milk" },
  });
  assert.equal(added.status, 200, JSON.stringify(added));
  const empty = await a.mods.callRoute(id, { method: "POST", path: "/notes", body: {} });
  assert.equal(empty.status, 400);
  const live = await a.mods.readLive(id, "notes");
  assert.deepEqual(
    live.notes.map((note) => note.text),
    ["Buy milk"],
  );

  const { registry } = await activateWeb(path.join(folder, "web/main.mjs"), {
    topic: { data: live, error: null, loading: false },
  });
  assert.equal(registry.list("route").length, 1);
  assert.equal(registry.list("menu").length, 1);
  const [area] = registry.list("area");
  assert.equal(area.area, "composer.toolbar");
  const Page = registry.list("route")[0].component;
  assert.match(renderToString(React.createElement(Page, { path: "" })), /Buy milk/);
  renderToString(
    React.createElement(area.component, { session: { id: "s1", cli: "claude" } }),
  );
  // useTopic's error is a message string; the page shows it next to the kept data.
  const failed = await activateWeb(path.join(folder, "web/main.mjs"), {
    topic: { data: live, error: "The mod is not running.", loading: false },
  });
  const FailedPage = failed.registry.list("route")[0].component;
  const html = renderToString(React.createElement(FailedPage, { path: "" }));
  assert.match(html, /The mod is not running\./);
  assert.match(html, /Buy milk/);
  // Without the socket the topic is read from the mod's live address.
  assert.equal(topicInfo(`mod.${id}.notes`).path(), `/mods/${id}/live/notes`);
});

test("mods: mod_guide looks up tokens, icons and texts by topic", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f, author());
  const names = await modNames();
  const services = {
    ...f.application,
    modGuideTopics: createGuideTopics({ load: () => names }),
  };
  const call = (input) => callModTool(services, "mod_guide", input, contextOf(issued));
  const tokens = await call({ topic: "tokens" });
  assert.ok(tokens.tokens.accent.includes("--accent"));
  assert.deepEqual((await call({ topic: "icons" })).icons, Object.keys(iconPaths));
  const texts = await call({ topic: "texts", query: "modsCopy.title" });
  assert.ok(texts.texts.some((row) => row.key === "modsCopy.title"));
  await assert.rejects(call({ topic: "texts" }), { code: "MOD_INVALID", status: 400 });
  await assert.rejects(call({ query: "x" }), { code: "MOD_INVALID" });
  // An unknown topic answers with the topics instead of failing.
  const unknown = await call({ topic: "colors" });
  assert.match(unknown.error, /Unknown topic colors/);
  assert.ok(unknown.topics.some((entry) => entry.topic === "web"));
  assert.ok(unknown.topics.some((entry) => entry.topic === "tokens"));
  // Without a topic: the guide, which points to the topics.
  const { guide } = await call({});
  for (const word of ['topic: "tokens"', '{ topic: "icons" }', 'topic: "texts", query'])
    assert.ok(guide.includes(word), word);
  // The tool lists its arguments.
  const client = await connect(t, f, issued);
  const listed = (await client.listTools()).tools.find(
    (tool) => tool.name === "mod_guide",
  );
  assert.deepEqual(Object.keys(listed.inputSchema.properties).sort(), ["query", "topic"]);
});
