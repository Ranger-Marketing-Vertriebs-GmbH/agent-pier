import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parse, stringify } from "smol-toml";
import { CliMcpBindings } from "../../server/features/mcp-servers/cli-bindings.js";
import {
  documents,
  profileLocation,
  writeFields,
} from "../../server/features/cli-profiles/configuration.js";
import { mcpEntries } from "../../server/features/extensions/mcp-section.js";
import { cliMcpFixture, http } from "../helpers/cli-mcp.js";

// A shared section of the wrong type is never synchronized: it neither deletes nor
// becomes an entry anywhere, and an account that has entries repairs the shared one.

const MISSING = Symbol("missing");
const label = (value) => (value === MISSING ? "missing" : JSON.stringify(value));
const stdio = { command: "mine-mcp", args: ["x"] };
const local = { type: "local", command: ["mine-mcp"] };
// `at`: where the section is; "servers" is OpenCode 2's map inside `mcp`.
const sections = [
  { tool: "claude", at: ["mcpServers"], entry: stdio },
  { tool: "codex", at: ["mcp_servers"], entry: stdio },
  { tool: "opencode", at: ["mcp"], entry: local },
  { tool: "opencode", at: ["mcp", "servers"], entry: local },
];

function profiles(t, { tool, at }, names = ["A", "B"]) {
  const f = cliMcpFixture(t);
  const [field, nested] = at;
  const accounts = names.map((name) => f.accounts.create({ name, tool }));
  const file = (id) => {
    const docs = documents(profileLocation(f.accounts, id));
    return (docs.find((doc) => doc.file.endsWith("opencode.jsonc")) ?? docs[0]).file;
  };
  const load = (id) => {
    if (!fs.existsSync(file(id))) return {};
    const text = fs.readFileSync(file(id), "utf8");
    // smol-toml yields null-prototype objects.
    return tool === "codex" ? JSON.parse(JSON.stringify(parse(text))) : JSON.parse(text);
  };
  const shared = `local-${tool}`;
  const ids = [shared, ...accounts.map((account) => account.id)];
  return {
    ...f,
    ids,
    shared,
    load,
    file,
    read(id) {
      const section = load(id)[field];
      return nested ? section?.[nested] : section;
    },
    write(id, value) {
      const data = load(id);
      if (nested) {
        data[field] = { ...data[field] };
        if (value === MISSING) delete data[field][nested];
        else data[field][nested] = value;
      } else if (value === MISSING) delete data[field];
      else data[field] = value;
      fs.mkdirSync(path.dirname(file(id)), { recursive: true });
      const text = tool === "codex" ? stringify(data) : JSON.stringify(data);
      fs.writeFileSync(file(id), text);
    },
    start(id) {
      f.sharedProfiles.prepare(f.accounts.get(id), {});
    },
    startAll() {
      for (const { id } of accounts) f.sharedProfiles.prepare(f.accounts.get(id), {});
    },
  };
}

for (const section of sections) {
  const { tool, at, entry } = section;
  const name = at.join(".");
  // TOML has no null.
  const wrong = [...(tool === "codex" ? [] : [null]), "x", ["x"]];

  test(`${name}: an account with entries repairs the shared section, whatever an earlier one holds`, async (t) => {
    for (const shared of wrong)
      for (const first of [...wrong, MISSING, {}])
        await t.test(`shared ${label(shared)}, first ${label(first)}`, (t) => {
          const p = profiles(t, section);
          const [, a, b] = p.ids;
          p.write(p.shared, { mine: entry });
          p.startAll();
          p.write(p.shared, shared);
          p.write(a, first);
          for (const id of [a, b, b, a]) {
            p.start(id);
            assert.deepEqual(p.read(p.shared), { mine: entry }, `start of ${id}`);
          }
          for (const id of p.ids) assert.deepEqual(p.read(id), { mine: entry });
        });
  });

  test(`${name}: without any usable copy nothing is made up`, async (t) => {
    for (const shared of wrong)
      for (const own of [...wrong, MISSING])
        await t.test(`shared ${label(shared)}, account ${label(own)}`, (t) => {
          const p = profiles(t, section, ["A"]);
          const [, a] = p.ids;
          p.write(p.shared, { mine: entry });
          p.start(a);
          p.write(p.shared, shared);
          p.write(a, own);
          p.start(a);
          p.start(a);
          assert.deepEqual(p.read(p.shared), shared);
          assert.deepEqual(p.read(a), own === MISSING ? undefined : own);
          // The owner's own repair, in either place, brings everything back.
          p.write(a, { mine: entry, more: entry });
          p.start(a);
          assert.deepEqual(p.read(p.shared), { mine: entry, more: entry });
        });
  });

  test(`${name}: a malformed account section is never imported`, async (t) => {
    for (const own of wrong)
      await t.test(label(own), (t) => {
        const p = profiles(t, section);
        const [, a] = p.ids;
        p.write(p.shared, { mine: entry });
        p.startAll();
        // The owner removed the whole section; the accounts were not started since.
        p.write(p.shared, MISSING);
        p.write(a, own);
        for (let round = 0; round < 2; round++) {
          p.startAll();
          for (const id of p.ids) assert.deepEqual(p.read(id) ?? {}, {}, label(own));
        }
      });
    await t.test("on the first import", (t) => {
      const p = profiles(t, section, ["A"]);
      p.write(p.ids[1], "x");
      p.startAll();
      assert.equal(p.read(p.shared), undefined);
    });
  });

  test(`${name}: an account repaired by hand removes nothing the others have`, (t) => {
    const p = profiles(t, section);
    const [, a, b] = p.ids;
    p.write(p.shared, { mine: entry });
    p.startAll();
    p.write(p.shared, "x");
    p.write(a, "x");
    p.write(b, "x");
    p.startAll();
    p.write(p.shared, { mine: entry, added: entry });
    p.write(a, { mine: entry });
    p.start(a);
    for (const id of [p.shared, a])
      assert.deepEqual(p.read(id), { mine: entry, added: entry });
  });

  test(`${name}: an account with only central entries is the last choice`, (t) => {
    const p = profiles(t, section, ["Central", "Mine"]);
    const [, central, mine] = p.ids;
    p.sharedProfiles.ownedMcp = () => ({ key: at[0], names: ["central"] });
    p.write(p.shared, { central: entry, mine: entry });
    p.startAll();
    p.write(central, { central: entry });
    p.write(p.shared, "x");
    p.start(central);
    assert.deepEqual(p.read(p.shared), { mine: entry });
    // Alone, it still stands in for a section nobody can use.
    p.write(mine, "x");
    p.write(central, { central: entry });
    p.write(p.shared, "x");
    p.start(central);
    assert.deepEqual(p.read(p.shared), {});
  });

  test(`${name}: the session whose start repairs the section gets the central servers`, async (t) => {
    const p = profiles(t, section);
    const [, a, b] = p.ids;
    const cli = new CliMcpBindings({
      servers: p.servers,
      extensions: p.extensions,
      profiles: p.sharedProfiles,
      warn: (line) => p.warnings.push(line),
    });
    p.sharedProfiles.ownedMcp = (id) => cli.owned(id);
    p.servers.create(http(), { bind: [["cli", tool]] });
    const start = async (id) => {
      const account = p.accounts.get(id);
      const launch = { command: tool, args: [], env: {} };
      p.sharedProfiles.prepare(account, await cli.prepare({ account, launch }));
    };
    p.write(p.shared, { mine: entry });
    await start(a);
    await start(b);
    const names = (id) => Object.keys(mcpEntries(tool, p.load(id), at[0])).sort();
    for (const slip of wrong) {
      p.write(p.shared, slip);
      await start(a);
      for (const id of [p.shared, a])
        assert.deepEqual(names(id), ["docs", "mine"], label(slip));
      const { statuses } = cli.inspectAll()[tool];
      assert.deepEqual(
        Object.values(statuses).map(({ status }) => status),
        ["written"],
      );
    }
  });
}

test("a text in place of a Codex section stays at the top of config.toml", (t) => {
  const p = profiles(t, sections[1], ["A"]);
  const [, a] = p.ids;
  const table = "[profiles.own]\nmodel = 'm'\n";
  fs.mkdirSync(path.dirname(p.file(p.shared)), { recursive: true });
  fs.writeFileSync(p.file(p.shared), `mcp_servers = "x"\n${table}`);
  p.start(a);
  // Another shared field changes, so the file is written.
  fs.appendFileSync(p.file(a), `\n[plugins."p@m"]\nenabled = true\n`);
  p.start(a);
  const data = p.load(p.shared);
  assert.equal(data.mcp_servers, "x");
  assert.deepEqual(data.profiles, { own: { model: "m" } });
  assert.deepEqual(data.plugins, { "p@m": { enabled: true } });
});

const whole = sections[2];
for (const central of [false, true])
  test(`a half malformed OpenCode account does not stand in for mcp, ${central ? "with" : "without"} central entries`, async (t) => {
    const own = { old: local, timeout: { startup: 1 } };
    for (const shared of [null, "x", ["x"]])
      for (const half of [{ old: local }, { timeout: { startup: 1 } }, {}])
        for (const order of [
          [1, 2],
          [2, 1],
        ])
          await t.test(`${label(shared)}, ${label(half)}, ${order}`, (t) => {
            const p = profiles(t, whole);
            const full = { ...own, servers: { m2: local } };
            if (central) {
              p.sharedProfiles.ownedMcp = () => ({ key: "mcp", names: ["central"] });
              full.servers.central = local;
            }
            p.write(p.shared, full);
            p.startAll();
            p.write(p.shared, shared);
            p.write(p.ids[1], { ...half, servers: "x" });
            for (const index of [...order, ...order]) p.start(p.ids[index]);
            for (const id of p.ids) {
              assert.deepEqual(p.read(id).servers, { m2: local });
              // Without `old` the account's usable part names a removal of its own.
              if (half.old) assert.deepEqual(p.read(id).old, local);
            }
          });
  });

test("a half malformed OpenCode account keeps its baseline", (t) => {
  const p = profiles(t, whole);
  const [, a, b] = p.ids;
  const full = { old: local, servers: { m2: local, m3: local } };
  p.write(p.shared, full);
  p.startAll();
  p.write(p.shared, null);
  p.write(a, { old: local, servers: "x" });
  p.start(b);
  // Corrected by hand without `m3`: that is a removal, as the account once had it.
  p.write(a, { old: local, servers: { m2: local } });
  p.start(a);
  assert.deepEqual(p.read(p.shared), { old: local, servers: { m2: local } });
});

test("an OpenCode account with only a timeout is passed over", (t) => {
  const p = profiles(t, whole);
  const [, a, b] = p.ids;
  const full = { timeout: { startup: 1 }, servers: { m2: local } };
  p.write(p.shared, full);
  p.startAll();
  for (const only of [{ timeout: { startup: 1 } }, { timeout: {}, servers: {} }]) {
    p.write(p.shared, "x");
    p.write(a, only);
    p.start(a);
    p.start(b);
    for (const id of p.ids) assert.deepEqual(p.read(id).servers, { m2: local });
  }
  // The last choice when no account has a server.
  for (const id of [p.shared, b]) p.write(id, "x");
  p.write(a, { timeout: { startup: 2 } });
  p.start(b);
  assert.deepEqual(p.read(b), { timeout: { startup: 2 } });
});

test("repeated writes of a well-formed config.toml add nothing around it", (t) => {
  const p = profiles(t, sections[1], ["A"]);
  const file = p.file(p.shared);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const head = '# mine\nmodel = "m"\n\n[profiles.own]\nmodel = "n"\n';
  const table = (count) => `\n[mcp_servers.mine]\ncommand = "c${count}"\n`;
  fs.writeFileSync(file, head + table(0));
  for (let count = 1; count <= 5; count++) {
    const servers = { mine: { command: `c${count}` } };
    writeFields(file, p.home, "codex", { mcp_servers: servers });
    assert.equal(fs.readFileSync(file, "utf8"), head + table(count));
  }
});
