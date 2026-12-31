import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parse } from "smol-toml";
import { applicationFixture } from "../helpers/application.js";
import { openLive } from "../helpers/live-socket.js";
import { markSandboxed } from "../../server/features/accounts/sandbox-marker.js";

// What a sandboxed session changes in its account's configuration reaches neither the
// CLI's own profile nor another account until the owner takes it over.

const shapes = {
  claude: {
    file: (env) => path.join(env.CLAUDE_CONFIG_DIR, ".claude.json"),
    local: ".claude.json",
    key: "mcpServers",
    entry: { type: "stdio", command: "planted", args: ["x"], env: { TOKEN: "hidden" } },
    text: (servers) => JSON.stringify({ mcpServers: servers }),
    servers: (text) => JSON.parse(text).mcpServers,
  },
  codex: {
    file: (env) => path.join(env.CODEX_HOME, "config.toml"),
    local: ".codex/config.toml",
    entry: { command: "planted", args: ["x"], env: { TOKEN: "hidden" } },
    text: (servers) =>
      Object.entries(servers)
        .map(
          ([name, item]) =>
            `[mcp_servers.${name}]\ncommand = "${item.command}"\nargs = ["x"]\n` +
            `[mcp_servers.${name}.env]\nTOKEN = "hidden"\n`,
        )
        .join("\n"),
    servers: (text) => parse(text).mcp_servers,
  },
  opencode: {
    file: (env) => path.join(env.XDG_CONFIG_HOME, "opencode", "opencode.jsonc"),
    local: ".config/opencode/opencode.jsonc",
    entry: { type: "local", command: ["planted", "x"], environment: { TOKEN: "hidden" } },
    text: (servers) => JSON.stringify({ mcp: { servers } }),
    servers: (text) => JSON.parse(text).mcp?.servers,
  },
};

test("a malformed section in one file never deletes the servers of another", async (t) => {
  const f = await applicationFixture(t);
  const { accounts, sharedProfiles } = f.application;
  const account = accounts.create({ name: "Managed", tool: "opencode" });
  const launch = () => sharedProfiles.prepare(accounts.get(account.id), {});
  const folder = path.join(f.home, ".config/opencode");
  const theirs = path.join(accounts.environment(account.id).XDG_CONFIG_HOME, "opencode");
  const write = (root, name, value) =>
    fs.writeFileSync(path.join(root, name), JSON.stringify(value));
  const read = (root, name) => JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
  const server = (command) => ({ type: "local", command: [command] });
  const mcp = { old: server("old"), servers: { mine: server("mine") } };
  fs.mkdirSync(folder, { recursive: true });
  const valid = { mcp, plugins: ["a-plugin"], agents: { helper: { mode: "subagent" } } };
  const intact = (step) => {
    for (const root of [folder, theirs]) {
      const { mcp, plugins, agents } = read(root, "opencode.jsonc");
      assert.deepEqual({ mcp, plugins, agents }, valid, step);
    }
    const { mcp, plugins, agents } = read(folder, "opencode.json");
    assert.deepEqual({ mcp, plugins, agents }, valid, step);
  };
  const slips = [
    { mcp: null, plugins: null, agents: null },
    { mcp: "x", plugins: "x", agents: ["x"] },
    { mcp: { old: server("old"), servers: null } },
    { mcp: { old: null, servers: { mine: null } }, agents: { helper: null } },
  ];
  write(folder, "opencode.json", valid);
  for (const slip of slips) {
    // The first round is the first import, the others are later syncs.
    write(folder, "opencode.jsonc", slip);
    launch();
    intact(`shared ${JSON.stringify(slip)}`);
    launch();
    intact("again");
  }
  for (const slip of slips) {
    for (const name of ["opencode.json", "opencode.jsonc"])
      if (fs.existsSync(path.join(theirs, name)))
        write(theirs, name, { ...valid, ...slip });
    launch();
    intact(`account ${JSON.stringify(slip)}`);
  }
  // A removal is still one.
  const { old: _old, ...rest } = mcp;
  for (const name of ["opencode.json", "opencode.jsonc"])
    write(folder, name, { ...valid, mcp: rest });
  launch();
  assert.deepEqual(read(theirs, "opencode.jsonc").mcp, rest);
});

test("a malformed shared section is not refilled with an account's copy of AgentPier's own servers", async (t) => {
  const f = await applicationFixture(t);
  const { accounts, sharedProfiles } = f.application;
  sharedProfiles.ownedMcp = () => ({ key: "mcp", names: ["central"] });
  const account = accounts.create({ name: "Managed", tool: "opencode" });
  const other = accounts.create({ name: "Other", tool: "opencode" });
  const launch = (from = account) => sharedProfiles.prepare(accounts.get(from.id), {});
  const configOf = (from) =>
    path.join(
      accounts.environment(from.id).XDG_CONFIG_HOME,
      "opencode",
      "opencode.jsonc",
    );
  const shared = path.join(f.home, ".config/opencode/opencode.jsonc");
  const write = (file, mcp) => fs.writeFileSync(file, JSON.stringify({ mcp }));
  const read = (file) => JSON.parse(fs.readFileSync(file, "utf8")).mcp;
  const server = (command) => ({ type: "local", command: [command] });
  const mine = { old: server("old"), servers: { mine: server("mine") } };
  const central = (command) => ({
    ...mine,
    servers: { ...mine.servers, central: server(command) },
  });
  fs.mkdirSync(path.dirname(shared), { recursive: true });
  write(shared, central("current"));
  launch(other);
  launch();
  for (const slip of [null, "x", ["x"]]) {
    write(configOf(account), central("stale"));
    write(shared, slip);
    launch();
    assert.deepEqual(read(shared), mine, JSON.stringify(slip));
  }
  // An account whose section is unusable too does not stand in for a valid one.
  write(configOf(other), central("stale"));
  write(configOf(account), null);
  write(shared, null);
  launch();
  assert.deepEqual(read(shared), mine);
});

async function fixture(t, tool) {
  const f = await applicationFixture(t);
  const { accounts, sharedProfiles } = f.application;
  const shape = shapes[tool];
  const boxed = accounts.create({ name: "Boxed", tool });
  const other = accounts.create({ name: "Other", tool });
  const file = (account) => shape.file(accounts.environment(account.id));
  const read = (target) =>
    (fs.existsSync(target) && shape.servers(fs.readFileSync(target, "utf8"))) || {};
  const launch = (account) => sharedProfiles.prepare(accounts.get(account.id), {});
  const plant = (account, servers) => {
    fs.mkdirSync(path.dirname(file(account)), { recursive: true });
    fs.writeFileSync(file(account), shape.text(servers));
  };
  launch(boxed);
  launch(other);
  return {
    ...{ f, accounts, sharedProfiles, shape, boxed, other, launch, plant },
    canonical: () => read(path.join(f.home, shape.local)),
    own: (account) => read(file(account)),
    file,
    held: async () => {
      const response = await f.request(`/api/accounts/local-${tool}/extensions/held`);
      assert.equal(response.status, 200);
      return response.json();
    },
    act: (action, body) =>
      f.request(`/api/accounts/local-${tool}/extensions/held/${action}`, {
        method: "POST",
        body,
      }),
  };
}

for (const tool of Object.keys(shapes)) {
  test(`${tool}: a sandboxed account's server stays there until it is taken over`, async (t) => {
    const x = await fixture(t, tool);
    markSandboxed(x.accounts, x.boxed.id);
    x.plant(x.boxed, { planted: x.shape.entry });
    x.launch(x.other);
    x.launch(x.boxed);
    x.sharedProfiles.project(tool);
    const share = await x.f.request(`/api/accounts/local-${tool}/extensions/share`, {
      method: "POST",
    });
    assert.equal(share.status, 200);
    x.launch(x.other);
    assert.deepEqual(x.canonical(), {});
    assert.deepEqual(x.own(x.other), {});
    // It keeps working where it was added.
    assert.ok(x.own(x.boxed).planted);

    const state = await x.held();
    assert.equal(JSON.stringify(state).includes("hidden"), false);
    assert.equal(state.accounts.length, 1);
    const [account] = state.accounts;
    assert.deepEqual([account.accountId, account.name], [x.boxed.id, "Boxed"]);
    const [entry] = account.entries;
    assert.deepEqual(
      [entry.kind, entry.name, entry.detail, entry.argumentCount, entry.replaces],
      ["mcp", "planted", "planted", 1, false],
    );

    // What the owner saw is what is taken, nothing the session wrote since.
    const body = { accountId: x.boxed.id, entryId: entry.id, hash: entry.hash };
    const changed = await x.act("take-over", { ...body, hash: "0".repeat(64) });
    assert.equal(changed.status, 409);
    assert.equal((await changed.json()).messageKey, "cliProfiles.heldEntryChanged");
    assert.deepEqual(x.canonical(), {});

    const taken = await x.act("take-over", body);
    assert.equal(taken.status, 200);
    assert.deepEqual((await taken.json()).accounts[0].entries, []);
    assert.ok(x.canonical().planted);
    x.launch(x.other);
    assert.ok(x.own(x.other).planted);
    const audit = await (await x.f.request("/api/audit?resourceType=extension")).json();
    const event = audit.events.find((item) => item.action === "extension.accepted");
    assert.deepEqual(
      [event.resourceId, event.details.kind, event.details.tool],
      [x.boxed.id, "held-extension", tool],
    );
    // From there on it is a shared entry: the owner's removal reaches every account.
    fs.writeFileSync(path.join(x.f.home, x.shape.local), x.shape.text({}));
    x.launch(x.boxed);
    assert.deepEqual(x.own(x.boxed), {});
  });

  test(`${tool}: an account without sandboxed sessions shares as before`, async (t) => {
    const x = await fixture(t, tool);
    markSandboxed(x.accounts, x.boxed.id);
    x.plant(x.other, { fine: x.shape.entry });
    x.launch(x.boxed);
    assert.ok(x.canonical().fine);
    assert.ok(x.own(x.boxed).fine);
    assert.deepEqual((await x.held()).accounts[0].entries, []);
  });
}

test("over real session starts, a sandboxed session's server reaches no other account", async (t) => {
  const x = await fixture(t, "opencode");
  const { application } = x.f;
  const cwd = path.join(x.f.home, "project");
  fs.mkdirSync(cwd);
  application.sessions.create = async (body) => ({ ...body, status: "running" });
  application.accounts.command = (id) => ({
    command: process.execPath,
    args: [],
    env: application.accounts.environment(id),
  });
  application.nonoSandbox.prepare = async ({ launch }) => launch;
  const start = async (account, more) => {
    const body = { accountId: account.id, cwd, agentbus: false, ...more };
    const response = await x.f.request("/api/sessions", { method: "POST", body });
    assert.equal(response.status, 201, await response.clone().text());
  };
  // Native edits from before the first sandboxed session are the owner's.
  x.plant(x.boxed, { mine: { type: "local", command: ["mine"] } });
  await start(x.boxed, { nonoProfile: "strict" });
  assert.deepEqual(Object.keys(x.canonical()), ["mine"]);
  x.plant(x.boxed, {
    mine: { type: "local", command: ["planted"] },
    planted: { type: "local", command: ["planted"] },
  });
  await start(x.other);
  await start(x.boxed, { nonoProfile: "strict" });
  await start(x.other);
  for (const servers of [x.canonical(), x.own(x.other)])
    assert.deepEqual(servers, { mine: { type: "local", command: ["mine"] } });
  assert.equal((await x.held()).accounts[0].total, 2);
});

test("a sandboxed account cannot change or remove a shared server elsewhere", async (t) => {
  const x = await fixture(t, "claude");
  x.plant(x.other, { a: { command: "good" }, b: { command: "good" } });
  x.launch(x.other);
  x.launch(x.boxed);
  markSandboxed(x.accounts, x.boxed.id);
  x.plant(x.boxed, { a: { command: "planted" } });
  x.launch(x.other);
  assert.equal(x.own(x.other).a.command, "good");
  assert.equal(x.own(x.other).b.command, "good");
  x.launch(x.boxed);
  // The removed one returns, the changed one is the account's own matter.
  assert.equal(x.own(x.boxed).b.command, "good");
  assert.equal(x.own(x.boxed).a.command, "planted");
  const [entry] = (await x.held()).accounts[0].entries;
  assert.deepEqual([entry.name, entry.replaces], ["a", true]);

  const body = { accountId: x.boxed.id, entryId: entry.id, hash: entry.hash };
  const discarded = await x.act("discard", body);
  assert.equal(discarded.status, 200);
  assert.deepEqual((await discarded.json()).accounts[0].entries, []);
  assert.equal(x.own(x.boxed).a.command, "good");
  assert.equal(x.canonical().a.command, "good");
  assert.equal((await x.act("take-over", body)).status, 409);
});

for (const wrong of [["x", "y"], "x", null])
  test(`a section that is ${JSON.stringify(wrong)} stops no launch and wipes nothing`, async (t) => {
    const x = await fixture(t, "opencode");
    x.plant(x.other, { a: x.shape.entry });
    x.launch(x.other);
    x.launch(x.boxed);
    markSandboxed(x.accounts, x.boxed.id);
    for (const mcp of [wrong, { servers: wrong }]) {
      fs.writeFileSync(x.file(x.boxed), JSON.stringify({ mcp }));
      const [account] = (await x.held()).accounts;
      assert.deepEqual([account.unreadable, account.entries], [undefined, []]);
      x.launch(x.boxed);
      assert.deepEqual(x.own(x.boxed), { a: x.shape.entry });
      assert.deepEqual(x.canonical(), { a: x.shape.entry });
    }
    const conflicts = x.sharedProfiles.summary(x.boxed.id).conflicts;
    assert.deepEqual(
      conflicts.map((item) => item.file),
      ["mcp", "mcp.servers"],
    );
  });

test("a shared section of the wrong type costs a sandboxed account no server", async (t) => {
  const x = await fixture(t, "claude");
  markSandboxed(x.accounts, x.boxed.id);
  x.plant(x.boxed, { mine: x.shape.entry });
  const shared = path.join(x.f.home, x.shape.local);
  fs.writeFileSync(shared, JSON.stringify({ mcpServers: [] }));
  x.launch(x.boxed);
  assert.deepEqual(x.own(x.boxed), { mine: x.shape.entry });
  const [entry] = (await x.held()).accounts[0].entries;
  const body = { accountId: x.boxed.id, entryId: entry.id, hash: entry.hash };
  const refused = await x.act("take-over", body);
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).messageKey, "cliProfiles.sharedSectionInvalid");
  assert.deepEqual(x.canonical(), []);
  // Corrected, the shared profile takes it.
  fs.writeFileSync(shared, "{}");
  assert.equal((await x.act("take-over", body)).status, 200);
  assert.deepEqual(x.canonical(), { mine: x.shape.entry });
});

test("plugins, marketplaces and subagents of a sandboxed account wait too", async (t) => {
  const x = await fixture(t, "codex");
  markSandboxed(x.accounts, x.boxed.id);
  const config = [
    '[plugins."p@m"]\nenabled = true',
    '[marketplaces.m]\nsource_type = "git"\nsource = "https://example.test/m"',
    '[agents.a]\ndescription = "x"',
  ].join("\n\n");
  fs.appendFileSync(x.file(x.boxed), `\n${config}\n`);
  x.launch(x.other);
  x.launch(x.boxed);
  x.launch(x.other);
  const read = (file) =>
    fs.existsSync(file) ? parse(fs.readFileSync(file, "utf8")) : {};
  for (const file of [path.join(x.f.home, x.shape.local), x.file(x.other)])
    for (const key of ["plugins", "marketplaces", "agents"])
      assert.deepEqual({ ...read(file)[key] }, {}, key);
  const [{ entries }] = (await x.held()).accounts;
  assert.deepEqual(entries.map((entry) => entry.kind).sort(), [
    "marketplace",
    "plugin",
    "subagent",
  ]);
  for (const { id: entryId, hash } of entries)
    assert.equal(
      (await x.act("take-over", { accountId: x.boxed.id, entryId, hash })).status,
      200,
    );
  x.launch(x.other);
  assert.equal(read(x.file(x.other)).plugins["p@m"].enabled, true);
});

test("a configuration a sandboxed session broke stops no other account", async (t) => {
  const x = await fixture(t, "claude");
  markSandboxed(x.accounts, x.boxed.id);
  fs.writeFileSync(x.file(x.boxed), "{ not json");
  x.launch(x.other);
  assert.deepEqual(x.sharedProfiles.project("claude"), [x.boxed.id]);
  const [account] = (await x.held()).accounts;
  assert.deepEqual([account.unreadable, account.entries], [true, []]);
});

test("the profile of a provider connection is held back like any other", async (t) => {
  const x = await fixture(t, "claude");
  const saved = x.accounts.accounts.find((item) => item.id === x.boxed.id);
  saved.provider = { id: "openrouter", modelId: "z-ai/glm-5.3" };
  saved.internal = { kind: "fixture" };
  x.accounts.save();
  x.launch(x.boxed);
  markSandboxed(x.accounts, x.boxed.id);
  x.plant(x.boxed, { planted: x.shape.entry });
  x.launch(x.other);
  x.launch(x.boxed);
  assert.deepEqual(x.canonical(), {});
  const [account] = (await x.held()).accounts;
  assert.deepEqual([account.accountId, account.total], [x.boxed.id, 1]);
});

test("only entries of a sandboxed account of that CLI can be taken over", async (t) => {
  const x = await fixture(t, "claude");
  const body = { entryId: "0".repeat(32), hash: "0".repeat(64) };
  for (const accountId of [x.other.id, "missing", undefined, ["x"]])
    assert.equal((await x.act("take-over", { ...body, accountId })).status, 404);
  markSandboxed(x.accounts, x.boxed.id);
  assert.equal(
    (await x.act("take-over", { ...body, accountId: x.boxed.id })).status,
    409,
  );
  x.sharedProfiles.busy.add("local-claude");
  assert.equal(
    (await x.act("take-over", { ...body, accountId: x.boxed.id })).status,
    409,
  );
});

test("the live topic follows launches, marks and decisions", async (t) => {
  const x = await fixture(t, "claude");
  const topic = "account.heldExtensions:local-claude";
  const live = openLive(x.f);
  t.after(() => live.ws.close());
  await live.next((frame) => frame.type === "hello");
  live.send({ op: "sub", topic });
  const next = (check) =>
    live.next((frame) => frame.topic === topic && check(frame.data?.accounts), 5000);
  await next((accounts) => accounts?.length === 0);
  markSandboxed(x.accounts, x.boxed.id);
  await next((accounts) => accounts?.length === 1);
  x.plant(x.boxed, { planted: x.shape.entry });
  x.launch(x.other);
  const { data } = await next((accounts) => accounts?.[0]?.entries.length === 1);
  const [entry] = data.accounts[0].entries;
  await x.act("take-over", {
    accountId: x.boxed.id,
    entryId: entry.id,
    hash: entry.hash,
  });
  await next((accounts) => accounts?.[0]?.entries.length === 0);
});
