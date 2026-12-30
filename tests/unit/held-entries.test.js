import test from "node:test";
import assert from "node:assert/strict";
import {
  compareProfiles,
  entryHashes,
  publicEntry,
  withEntry,
  withTakenOver,
} from "../../server/features/cli-profiles/held-entries.js";
import { keepOwned } from "../../server/features/cli-profiles/shared-profiles.js";
import { fingerprint } from "../../server/features/cli-profiles/synchronization.js";

const names = (list) => list.map((entry) => entry.name);
const compared = (options) => {
  const result = compareProfiles(options);
  // As the account's files are written afterwards (shared-profiles.js `share`).
  return { ...result, values: result.held.reduce(withEntry, options.canonical) };
};
const compare = (account, canonical, last = canonical, extra = {}) =>
  compared({
    account,
    canonical,
    profile: { written: entryHashes(last) },
    tool: "claude",
    ...extra,
  });

test("what only the account changed is held and stays in the account's own file", () => {
  const canonical = { mcpServers: { shared: { command: "a" }, both: { command: "b" } } };
  const account = {
    mcpServers: { shared: { command: "changed" }, both: { command: "b" }, added: {} },
    enabledPlugins: { "x@y": true },
  };
  const { held, values, conflicts } = compare(account, canonical);
  assert.deepEqual(names(held), ["shared", "added", "x@y"]);
  assert.deepEqual(
    held.map((entry) => [entry.kind, entry.replaces]),
    [
      ["mcp", true],
      ["mcp", false],
      ["plugin", false],
    ],
  );
  assert.deepEqual(values, account);
  assert.deepEqual(conflicts, []);
});

test("a removal in the account comes back, one in the shared profile goes through", () => {
  const last = { mcpServers: { kept: { command: "a" }, gone: { command: "b" } } };
  const canonical = { mcpServers: { kept: { command: "a" } } };
  const { held, values } = compare(
    { mcpServers: { gone: { command: "b" } } },
    canonical,
    last,
  );
  assert.deepEqual(held, []);
  assert.deepEqual(values, canonical);
});

test("a change of the shared profile wins over the account's and is reported", () => {
  const canonical = { mcpServers: { s: { command: "new" } } };
  const { held, values, conflicts } = compare(
    { mcpServers: { s: { command: "theirs" } } },
    canonical,
    { mcpServers: { s: { command: "old" } } },
  );
  assert.deepEqual([held, values, conflicts], [[], canonical, ["mcpServers.s"]]);
});

test("key order is no change", () => {
  const canonical = { mcp_servers: { s: { env: { A: "1" }, command: "x" } } };
  const account = { mcp_servers: { s: { command: "x", env: { A: "1" } } } };
  assert.deepEqual(compare(account, canonical).held, []);
});

test("list settings are compared item by item", () => {
  const { held, values } = compare(
    { plugins: ["own", "added", "gone"] },
    { plugins: ["own", "other"] },
    { plugins: ["own", "gone"] },
    { tool: "opencode" },
  );
  assert.deepEqual(names(held), ["added"]);
  assert.deepEqual(values, { plugins: ["own", "other", "added"] });
});

test("the servers of OpenCode 2 are compared one by one", () => {
  const server = { type: "local", command: ["x"] };
  const canonical = { mcp: { servers: { a: server }, timeout: { startup: 1 } } };
  const account = {
    mcp: { servers: { a: server, b: server }, timeout: { startup: 1 }, old: server },
  };
  const { held, values } = compare(account, canonical);
  assert.deepEqual(names(held).sort(), ["b", "old"]);
  assert.deepEqual(values, account);
});

test("AgentPier's own servers are never held", () => {
  const canonical = { mcp: { servers: { own: { command: ["new"] } } } };
  const account = {
    mcp: { servers: { own: { command: ["x"] }, stale: { command: ["y"] } } },
  };
  const { held, values } = compare(account, canonical, canonical, {
    owned: { key: "mcp", names: ["own", "stale"] },
  });
  assert.deepEqual([held, values], [[], canonical]);
});

test("without the last written state, the older baseline tells what changed", () => {
  const tool = "opencode";
  const account = { mcpServers: { a: { command: "old" }, gone: {} }, plugins: ["p"] };
  const profile = { baseline: fingerprint(account) };
  const canonical = { mcpServers: { a: { command: "new" } }, plugins: ["q"] };
  const result = compared({ account, canonical, profile, tool });
  assert.deepEqual([result.held, result.values], [[], canonical]);
});

test("an entry is added to the shared values without touching the others", () => {
  const canonical = { mcp: { servers: { a: {} } }, plugins: ["q"] };
  const { held } = compare(
    { mcp: { servers: { b: { x: 1 } } }, plugins: ["p"] },
    canonical,
    canonical,
    { tool: "opencode" },
  );
  const values = held.reduce(withEntry, canonical);
  assert.deepEqual(values, {
    mcp: { servers: { a: {}, b: { x: 1 } } },
    plugins: ["q", "p"],
  });
  assert.deepEqual(canonical, { mcp: { servers: { a: {} } }, plugins: ["q"] });
});

test("the browser sees what an entry runs, never a value that may be secret", () => {
  const account = {
    mcpServers: {
      s: { command: "npx", args: ["--token=secret-arg"], env: { KEY: "secret-env" } },
      web: { type: "http", url: "https://u:secret-user@x.test/secret-path?k=secret-q" },
    },
    extraKnownMarketplaces: {
      m: {
        source: { source: "git", url: "https://secret-user:x@git.test/a/b?t=secret-q" },
      },
      hub: { source: { source: "github", repo: "owner/repo" } },
    },
    plugins: [["pkg@git+https://secret-user@git.test/p", { token: "secret-option" }]],
  };
  const { held } = compare(account, {}, {}, { tool: "opencode" });
  const entries = held.map((entry) => publicEntry(entry, "claude"));
  assert.equal(JSON.stringify(entries).includes("secret"), false);
  const by = (name) => entries.find((entry) => entry.name.startsWith(name));
  assert.deepEqual([by("s").detail, by("s").argumentCount], ["npx", 1]);
  assert.deepEqual(by("s").environmentKeys, ["KEY"]);
  assert.equal(by("web").detail, "https://x.test");
  assert.equal(by("m").detail, "https://git.test/a/b");
  assert.equal(by("hub").detail, "owner/repo");
  assert.ok(entries.every((entry) => /^[a-f0-9]{32}$/.test(entry.id)));
  assert.ok(entries.every((entry) => /^[a-f0-9]{64}$/.test(entry.hash)));
});

test("an account's copy of AgentPier's own OpenCode 2 server is the shared one", () => {
  const owned = { key: "mcp", names: ["own", "stale"] };
  const current = { mcp: { servers: { own: { command: ["new"] } } } };
  const mine = { command: ["mine"] };
  const incoming = {
    mcp: {
      timeout: { startup: 1 },
      servers: { own: { command: ["x"] }, stale: {}, mine },
    },
  };
  assert.deepEqual(keepOwned(incoming, current, owned), {
    mcp: { timeout: { startup: 1 }, servers: { own: { command: ["new"] }, mine } },
  });
});

// Section, tool, a shared value and the types a session may leave there instead.
const mapped = { command: "x" };
const sections = [
  ["mcpServers", "claude", { own: mapped }],
  ["mcp_servers", "codex", { own: mapped }],
  ["mcp", "opencode", { own: { type: "local", command: ["x"] } }],
  ["enabledPlugins", "claude", { "own@m": true }],
  ["plugins", "codex", { "own@m": { enabled: true } }],
  ["plugins", "opencode", ["own"]],
  ["plugin", "opencode", ["own"]],
  ["tui:plugin", "opencode", ["own"]],
  [
    "extraKnownMarketplaces",
    "claude",
    { m: { source: { source: "github", repo: "a/b" } } },
  ],
  ["marketplaces", "codex", { m: { source: "a/b" } }],
  ["skills", "codex", { config: [{ path: "/x" }] }],
  ["agents", "codex", { own: { description: "x" } }],
  ["agents", "opencode", { own: { prompt: "x" } }],
  ["agent", "opencode", { own: { prompt: "x" } }],
];
for (const [field, tool, shared] of sections)
  test(`${tool}: ${field} of another type is neither held nor kept`, () => {
    const canonical = { [field]: shared };
    const list = Array.isArray(shared);
    for (const wrong of [list ? { x: "y" } : ["x", "y"], "x", 5, true, null])
      for (const ours of [canonical, {}]) {
        const { held, values, conflicts } = compare({ [field]: wrong }, ours, ours, {
          tool,
        });
        assert.deepEqual([held, values, conflicts], [[], ours, [field]]);
      }
    // The other way round, the account keeps what is its own; none of it can be taken
    // over into the shared section.
    for (const wrong of [list ? { x: "y" } : ["x"], "x", null]) {
      const own = { [field]: shared };
      const { held, values, conflicts } = compare(own, { [field]: wrong }, {}, { tool });
      assert.ok(held.length > 0 && held.every((entry) => entry.blocked));
      assert.deepEqual([values, conflicts], [own, []]);
    }
  });

test("opencode: mcp.servers of another type leaves the shared servers alone", () => {
  const server = { type: "local", command: ["x"] };
  const canonical = { mcp: { servers: { own: server } } };
  const tool = "opencode";
  for (const wrong of [["x"], "x", 5, null, server])
    for (const ours of [canonical, {}]) {
      const { held, values, conflicts } = compare(
        { mcp: { servers: wrong } },
        ours,
        ours,
        {
          tool,
        },
      );
      assert.deepEqual([held, values, conflicts], [[], ours, ["mcp.servers"]]);
    }
  const old = { mcp: { servers: server } };
  const result = compare({ mcp: { servers: { added: server } } }, old, old, { tool });
  assert.deepEqual([result.held, result.values], [[], old]);
});

test("opencode: a shared mcp.servers of another type keeps the account's servers", () => {
  const account = { mcp: { servers: { a: { type: "local", command: ["x"] } } } };
  for (const servers of [["x"], "x", null]) {
    const { held, values, conflicts } = compare(
      account,
      { mcp: { servers } },
      {},
      { tool: "opencode" },
    );
    assert.deepEqual(
      held.map(({ name, blocked }) => [name, blocked]),
      [["a", true]],
    );
    assert.deepEqual([values, conflicts], [account, []]);
  }
});

test("a Codex plugin or OpenCode subagent that is no object is not held", () => {
  for (const [tool, field] of [
    ["codex", "plugins"],
    ["opencode", "agent"],
    ["opencode", "agents"],
  ]) {
    const canonical = { [field]: { own: {} } };
    const account = { [field]: { own: {}, wrong: "x", list: [], fine: { a: 1 } } };
    const { held, conflicts } = compare(account, canonical, canonical, { tool });
    assert.deepEqual([names(held), conflicts], [["fine"], [field]], field);
  }
  // Plain values are ordinary there.
  const threads = { agents: { max_threads: 5 } };
  assert.equal(compare(threads, {}, {}, { tool: "codex" }).held.length, 1);
});

test("a server or marketplace that is no object is not held", () => {
  const canonical = { mcpServers: { own: mapped } };
  const account = {
    mcpServers: { own: null, more: 5 },
    extraKnownMarketplaces: { m: "x" },
  };
  const { held, values, conflicts } = compare(account, canonical, canonical, {
    tool: "claude",
  });
  assert.deepEqual([held, values], [[], canonical]);
  // Named by section: a session could otherwise fill the list with names.
  assert.deepEqual(conflicts, ["mcpServers", "extraKnownMarketplaces"]);
});

test("a server that hides the shared one of the other OpenCode format replaces it", () => {
  const server = (command) => ({ type: "local", command: [command] });
  const canonical = { mcp: { foo: server("a") } };
  const account = {
    mcp: { foo: server("a"), servers: { foo: server("b"), bar: server("c") } },
  };
  const { held } = compare(account, canonical, canonical, { tool: "opencode" });
  assert.deepEqual(
    held.map(({ name, replaces }) => [name, replaces]),
    [
      ["foo", true],
      ["bar", false],
    ],
  );
});

test("an old-format server that is taken over replaces the current one", () => {
  const tool = "opencode";
  const old = { type: "local", command: ["b"], enabled: false, timeout: 5000 };
  const canonical = {
    mcp: { timeout: { startup: 1 }, servers: { foo: { type: "local", command: ["a"] } } },
  };
  const { held } = compare({ mcp: { foo: old } }, canonical, canonical, { tool });
  assert.deepEqual(
    held.map(({ name, replaces }) => [name, replaces]),
    [["foo", true]],
  );
  const taken = withTakenOver(canonical, held[0], tool);
  assert.deepEqual(taken, {
    mcp: {
      timeout: { startup: 1 },
      servers: {
        foo: {
          type: "local",
          command: ["b"],
          disabled: true,
          timeout: { startup: 5000, catalog: 5000, execution: 5000 },
        },
      },
    },
  });
  // The account's file still has the old format: no longer a change.
  const after = compare({ mcp: { foo: old } }, taken, canonical, { tool });
  assert.deepEqual([after.held, after.values, after.conflicts], [[], taken, []]);
});

test("a server named like a setting of the mcp section has nothing to replace", () => {
  const server = { type: "local", command: ["x"] };
  const canonical = { mcp: { timeout: { startup: 1 } } };
  const account = { mcp: { timeout: { startup: 1 }, servers: { timeout: server } } };
  const { held } = compare(account, canonical, canonical, { tool: "opencode" });
  assert.deepEqual([held[0].replaces, held[0].otherFormat], [false, false]);
});

test("an entry that names something in the account's folder says so", () => {
  const folder = "/data/profiles/a";
  const inFolder = (value) => {
    const { held } = compare({ mcpServers: { s: value } }, {}, {}, { tool: "claude" });
    return publicEntry(held[0], "claude", [folder]).inAccount;
  };
  assert.equal(inFolder({ command: "/data/profiles/a/bin/x" }), true);
  assert.equal(
    inFolder({ command: "sh", args: ["-c", "exec /data/profiles/a/x"] }),
    true,
  );
  assert.equal(inFolder({ command: "x", env: { HOME: folder } }), true);
  assert.equal(inFolder({ command: "/data/profiles/ab/x" }), false);
  for (const command of ["/data/profiles/./a/x", "/data//profiles/.//./a/x"])
    assert.equal(inFolder({ command }), true, command);
  assert.equal(
    inFolder({ command: "/Data/Profiles/A/x" }),
    process.platform === "darwin",
  );
});
