import test from "node:test";
import assert from "node:assert/strict";
import {
  compareProfiles,
  entryHashes,
  publicEntry,
  withEntry,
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
  compared({ account, canonical, profile: { written: entryHashes(last) }, ...extra });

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
  const account = { mcpServers: { a: { command: "old" }, gone: {} }, plugins: ["p"] };
  const profile = { baseline: fingerprint(account) };
  const canonical = { mcpServers: { a: { command: "new" } }, plugins: ["q"] };
  const result = compared({ account, canonical, profile });
  assert.deepEqual([result.held, result.values], [[], canonical]);
});

test("an entry is added to the shared values without touching the others", () => {
  const canonical = { mcp: { servers: { a: {} } }, plugins: ["q"] };
  const { held } = compare(
    { mcp: { servers: { b: { x: 1 } } }, plugins: ["p"] },
    canonical,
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
      odd: null,
    },
    extraKnownMarketplaces: {
      m: {
        source: { source: "git", url: "https://secret-user:x@git.test/a/b?t=secret-q" },
      },
      hub: { source: { source: "github", repo: "owner/repo" } },
    },
    plugins: [["pkg@git+https://secret-user@git.test/p", { token: "secret-option" }]],
  };
  const entries = compare(account, {}).held.map((entry) => publicEntry(entry, "claude"));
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
