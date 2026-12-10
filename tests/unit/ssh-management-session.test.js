import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sshManagementFixture } from "../helpers/ssh-management.js";
import { sessionFolder } from "../../server/features/ssh/ssh-session-config.js";
import { writePrivate } from "../../server/lib/storage.js";

/** A management fixture whose store holds `hosts` (metadata only) and session "one". */
async function hostsFixture(t, hosts) {
  const f = await sshManagementFixture(t);
  const one = await f.session("one");
  const rows = [
    { id: "host", name: "Synthetic", host: "example.invalid", privateKey: "SECRET" },
    { id: "other", host: "other.invalid", password: "SECRET" },
    ...hosts,
  ];
  f.management.store.list = () => rows;
  f.management.store.get = (id) => rows.find((row) => row.id === id);
  const grant = (ids, session = one) => f.management.grants.set(session.record, ids);
  await grant(["host"]);
  const aliases = (map, id = "one") => {
    const folder = sessionFolder(f.dataDir, id);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "aliases.json"), JSON.stringify(map));
  };
  const listed = async (session = one) => (await session.call("list_hosts", {})).hosts;
  const byId = async (session = one) =>
    Object.fromEntries((await listed(session)).map((host) => [host.accessId, host]));
  return { f, one, rows, grant, aliases, listed, byId };
}

test("session answers the validated launch folder", async (t) => {
  const f = await sshManagementFixture(t);
  const one = await f.session("one");
  assert.deepEqual(await one.call("session", {}), {
    sessionId: "one",
    generation: one.capability.generation,
    projectId: one.project.projectId,
    launchPath: fs.realpathSync(one.record.cwd),
  });
  await assert.rejects(one.call("session", { sessionId: "two" }), {
    code: "SSH_INVALID_ARGUMENT",
  });
  // Named for later tasks, not answered yet.
  for (const name of ["authorize", "sftp_connection", "sign"])
    await assert.rejects(one.call(name, {}), {
      code: "SSH_INVALID_ARGUMENT",
      message: "Unknown SSH management tool.",
    });
});

test("a stopped session is refused", async (t) => {
  const f = await sshManagementFixture(t);
  const one = await f.session("one");
  writePrivate(path.join(f.dataDir, "sessions", "one.json"), {
    ...one.record,
    status: "stopped",
  });
  for (const name of ["session", "list_hosts"])
    await assert.rejects(one.call(name, {}), {
      status: 403,
      message: "SSH capability revoked or session unavailable.",
    });
  await assert.rejects(
    f.management.call({ ...one.capability, token: "0".repeat(64) }, "session", {}),
    { status: 403 },
  );
});

test("list_hosts lists assigned and inherited hosts with their use", async (t) => {
  const { f, one, rows, grant, listed, byId } = await hostsFixture(t, []);
  const own = one.project.projectId;
  rows.push(
    { id: "mine", name: "Project host", host: "mine.invalid", projectId: own },
    { id: "theirs", name: "Foreign host", host: "theirs.invalid", projectId: "other" },
  );
  const hosts = await byId();
  assert.deepEqual(Object.keys(hosts).sort(), ["host", "mine"]);
  assert.deepEqual(hosts.host.assignment, { project: false, explicit: true });
  assert.deepEqual(hosts.mine.assignment, { project: true, explicit: false });
  assert.equal(JSON.stringify(hosts).includes("SECRET"), false);
  // Another session of another project sees neither this grant nor this project.
  const two = await f.session("two");
  assert.deepEqual(await listed(two), []);
  rows.pop();
  rows.pop();
  await grant([]);
  assert.deepEqual(await listed(), []);
});

test("list_hosts excludes explicit grants revoked during project validation", async (t) => {
  const { f, listed } = await hostsFixture(t, []);
  const grants = f.management.grants;
  const inherited = grants.inherited.bind(grants);
  grants.inherited = async (...args) => {
    const ids = await inherited(...args);
    grants.discard("one");
    return ids;
  };
  assert.deepEqual(await listed(), []);
});

test("list_hosts excludes project hosts reassigned during validation", async (t) => {
  const { f, one, rows, listed } = await hostsFixture(t, []);
  const grants = f.management.grants;
  grants.discard("one");
  rows[0].projectId = one.project.projectId;
  const inherited = grants.inherited.bind(grants);
  grants.inherited = async (...args) => {
    const ids = await inherited(...args);
    rows[0].projectId = "other-project";
    return ids;
  };
  assert.deepEqual(await listed(), []);
});

test("list_hosts reports the host type and keeps SSH hosts typed ssh", async (t) => {
  const { listed } = await hostsFixture(t, []);
  const [host] = await listed();
  assert.equal(host.type, "ssh");
  assert.equal(host.remoteRoot, null);
});

test("list_hosts returns the alias from the session's aliases.json", async (t) => {
  const files = { id: "files", name: "Files", host: "files.invalid", type: "sftp" };
  const { grant, aliases, listed } = await hostsFixture(t, [files]);
  await grant(["host", "files"]);
  // Without an agent folder no host has an alias.
  assert.deepEqual(
    (await listed()).map((host) => host.alias),
    [undefined, undefined],
  );
  aliases({ host: "proxmox-2", files: "files", other: "other" });
  const result = await listed();
  assert.equal(result.find((host) => host.accessId === "host").alias, "proxmox-2");
  assert.deepEqual(result.find((host) => host.accessId === "host").use, {
    via: "ssh",
    command: "ssh proxmox-2",
  });
  // A row without auth "key" is not a native SFTP host: no alias, sftp_* tools.
  assert.equal(result.find((host) => host.accessId === "files").alias, undefined);
  assert.deepEqual(result.find((host) => host.accessId === "files").use, {
    via: "sftp_tools",
  });
  assert.equal(result.length, 2);
});

test("list_hosts says per host which way applies", async (t) => {
  const sftp = { type: "sftp", host: "files.invalid" };
  const { grant, aliases, byId } = await hostsFixture(t, [
    { id: "device", name: "Switch", host: "switch.invalid", interactiveShell: true },
    { id: "keyfiles", name: "Key files", ...sftp, auth: "key", remoteRoot: null },
    { id: "pwfiles", name: "Password files", ...sftp, auth: "password" },
    { id: "rooted", name: "Rooted", ...sftp, auth: "key", remoteRoot: "/www" },
    { id: "plain", name: "Plain", host: "plain.invalid" },
  ]);
  await grant(["host", "device", "keyfiles", "pwfiles", "rooted", "plain"]);
  aliases({ host: "synthetic", keyfiles: "key-files" });
  const hosts = await byId();
  assert.deepEqual(hosts.host.use, { via: "ssh", command: "ssh synthetic" });
  assert.equal(hosts.keyfiles.alias, "key-files");
  assert.deepEqual(hosts.keyfiles.use, { via: "sftp", command: "sftp key-files" });
  assert.deepEqual(hosts.pwfiles.use, { via: "sftp_tools" });
  assert.deepEqual(hosts.rooted.use, { via: "sftp_tools" });
  assert.equal(hosts.device.use.via, "helper");
  assert.match(
    hosts.device.use.command,
    /'--session' 'one' '--access' 'device' -- <remote command>$/,
  );
  assert.equal(hosts.device.alias, undefined);
  // An SSH host without an alias (no agent yet) says so instead of guessing.
  assert.equal(hosts.plain.use.via, "unavailable");
  assert.equal(hosts.plain.alias, undefined);
});

test("list_hosts reports a relayed password host as sftp with its alias", async (t) => {
  const sftp = { type: "sftp", host: "files.invalid", auth: "password" };
  const { grant, aliases, byId } = await hostsFixture(t, [
    { id: "relayed", name: "Webspace", ...sftp, remoteRoot: null },
    { id: "rooted", name: "Rooted", ...sftp, remoteRoot: "/www" },
    { id: "filed", name: "Filed", ...sftp, remoteRoot: null },
  ]);
  await grant(["relayed", "rooted", "filed"]);
  // The session config renders only relayed passwords (in the vault, with a relay); a
  // folder-restricted one never gets an alias, and one still in a file has none.
  aliases({ relayed: "webspace", rooted: "rooted" });
  const hosts = await byId();
  assert.equal(hosts.relayed.alias, "webspace");
  assert.deepEqual(hosts.relayed.use, { via: "sftp", command: "sftp webspace" });
  assert.deepEqual(hosts.rooted.use, { via: "sftp_tools" });
  assert.equal(hosts.rooted.alias, undefined);
  assert.deepEqual(hosts.filed.use, { via: "sftp_tools" });
  assert.equal(hosts.filed.alias, undefined);
});

test("one session cannot exhaust the budget", async (t) => {
  const f = await sshManagementFixture(t);
  const a = await f.session("a"),
    b = await f.session("b");
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const context = f.management.context.bind(f.management);
  f.management.context = async (capability, signal) => {
    if (capability.sessionId === "a") await gate;
    return context(capability, signal);
  };
  const slow = Array.from({ length: 8 }, () => a.call("session", {}));
  await assert.rejects(a.call("session", {}), { code: "SSH_BUSY" });
  assert.equal((await b.call("session", {})).sessionId, "b");
  release();
  for (const answer of await Promise.all(slow)) assert.equal(answer.sessionId, "a");
  // The budget frees again once the calls are done.
  assert.equal((await a.call("session", {})).sessionId, "a");
  assert.equal(f.management.sessionPending.size, 0);
});
