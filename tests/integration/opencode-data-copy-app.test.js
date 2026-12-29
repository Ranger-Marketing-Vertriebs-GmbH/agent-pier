// The data copies over the app: every run of OpenCode on unmigrated data makes one
// first, and the owner lists and deletes them over the API and the live channel.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applicationFixture } from "../helpers/application.js";
import { signedInUser } from "../helpers/users.js";
import { openLive } from "../helpers/live-socket.js";
import { openCodeCopies } from "../../server/features/clis/opencode/account-copies.js";
import { executePluginCommand } from "../../server/features/plugins/plugin-process.js";
import { updateTool } from "../../server/features/tools/tool-update.js";
import { cliVersions } from "../../server/features/tools/cli-version.js";

function v1Data(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, "opencode.db"));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE session(id TEXT)");
  db.close();
}

function fakeCli(root) {
  const file = path.join(root, "bin", "opencode");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!${process.execPath}\nconsole.log("2.7.0");`, {
    mode: 0o700,
  });
  return file;
}

async function fixture(t) {
  const f = await applicationFixture(t);
  const { accounts } = f.application;
  const account = accounts.create({ name: "Work", tool: "opencode" });
  const dataDir = path.join(accounts.profile(account.id), "data", "opencode");
  v1Data(dataDir);
  const cli = fakeCli(f.root);
  const list = async (id = account.id) =>
    (await (await f.request(`/api/accounts/${id}/opencode-copies`)).json()).copies;
  return { f, accounts, account, dataDir, cli, list };
}

test("the sign-in probe copies before it runs the CLI", async (t) => {
  const { f, account, cli, list } = await fixture(t);
  f.application.accountAuthStatus.tools = () => [
    { id: "opencode", installed: true, path: cli },
  ];
  await f.request(`/api/accounts/${account.id}/auth-status`);
  assert.equal((await list()).length, 1);
});

test("a plugin command copies before it runs the CLI", async (t) => {
  const { accounts, account, cli, list } = await fixture(t);
  let copiesAtRun;
  await executePluginCommand(
    {
      id: account.id,
      tool: "opencode",
      command: cli,
      env: accounts.environment(account.id),
    },
    ["--help"],
    { accounts, runner: async () => (copiesAtRun = (await list()).length) },
  );
  assert.equal(copiesAtRun, 1);
});

test("an update of the CLI copies the local data before it runs", async (t) => {
  const f = await applicationFixture(t);
  const home = path.join(f.root, "update-home");
  const dataDir = path.join(home, ".local", "share", "opencode");
  v1Data(dataDir);
  const binary = fakeCli(f.root);
  const seen = [];
  await updateTool({
    tool: "opencode",
    plan: { binary, install: false, migrate: false },
    home,
    env: { PATH: process.env.PATH },
    signal: new AbortController().signal,
    versions: cliVersions,
    run: async () => {
      seen.push(fs.readdirSync(path.dirname(dataDir)).length);
      return "2.7.0";
    },
  });
  assert.equal(seen[0], 2);
});

test("a reload prepares the data later, not with its launch", async (t) => {
  const { accounts, account, cli, list } = await fixture(t);
  accounts.versions = { read: async () => "2.7.0", peek: async () => ({}) };
  const launch = await accounts.command(account.id, { opencode: cli }, false, "default", {
    cliVersion: "2.7.0",
    dataLater: true,
  });
  assert.deepEqual(await list(), []);
  await accounts.prepareData(account.id, launch.command, launch.env);
  assert.equal((await list()).length, 1);
});

test("copies are listed without paths, pushed when made and deleted", async (t) => {
  const { f, accounts, account, cli, list } = await fixture(t);
  const topic = `account.opencodeCopies:${account.id}`;
  const live = openLive(f);
  t.after(() => live.ws.close());
  await live.next((frame) => frame.type === "hello");
  live.send({ op: "sub", topic });
  const first = await live.next((frame) => frame.topic === topic, 5000);
  assert.deepEqual(first.data, { copies: [] });

  await accounts.runEnvironment(account.id, cli);
  const pushed = await live.next(
    (frame) => frame.topic === topic && frame.type === "state",
    5000,
  );
  const [copy] = pushed.data.copies;
  assert.deepEqual(Object.keys(copy).sort(), ["bytes", "createdAt", "id"]);
  assert.deepEqual(await list(), [copy]);

  const remove = (id, owner = account.id) =>
    f.request(`/api/accounts/${owner}/opencode-copies/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  assert.equal((await remove("../x")).status, 404);
  assert.equal((await remove("opencode")).status, 404);
  assert.equal((await remove(copy.id, "local-opencode")).status, 404);
  assert.equal((await remove(copy.id)).status, 204);
  const gone = await live.next(
    (frame) => frame.topic === topic && frame.type === "state",
    5000,
  );
  assert.deepEqual(gone.data, { copies: [] });
});

test("a generated provider profile's copies are listed with its source", async (t) => {
  const { accounts, account, cli } = await fixture(t);
  const id = "11111111-1111-4111-8111-111111111111";
  accounts.accounts.push({
    id,
    name: "Router profile",
    tool: "opencode",
    kind: "managed",
    internal: { kind: "provider-connection", sourceAccountId: account.id },
  });
  const dataDir = path.join(accounts.profile(id), "data", "opencode");
  v1Data(dataDir);
  await accounts.prepareData(id, cli, { XDG_DATA_HOME: path.dirname(dataDir) });
  const { copies } = openCodeCopies(accounts, account.id);
  assert.equal(copies.length, 1);
  assert.equal(copies[0].account, "Router profile");
  assert.ok(copies[0].id.startsWith(`${id}~`));
  assert.deepEqual(openCodeCopies(accounts, "local-opencode").copies, []);
});

test("only the owner, from AgentPier's own pages, deletes a copy", async (t) => {
  const { f, accounts, account, cli, list } = await fixture(t);
  await accounts.runEnvironment(account.id, cli);
  const [copy] = await list();
  const url = `/api/accounts/${account.id}/opencode-copies`;
  const remove = (options) =>
    f.request(`${url}/${copy.id}`, { method: "DELETE", ...options });
  const { cookie } = await signedInUser(f);
  assert.equal((await remove({ headers: { cookie } })).status, 404);
  assert.equal((await f.request(url, { headers: { cookie } })).status, 404);
  // The request forgery protection of the accounts routes: the Origin header.
  assert.equal((await remove({ origin: null })).status, 403);
  assert.equal((await remove({ origin: "http://evil.example" })).status, 403);
  assert.equal((await remove({ headers: { cookie: "" } })).status, 401);
  assert.equal((await list()).length, 1);
});
