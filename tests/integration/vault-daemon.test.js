import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test, { after } from "node:test";
import { agentMessage } from "../../server/features/ssh/ssh-agent-protocol.js";
import { exchange, extension } from "../helpers/vault-agent-client.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";

const { base, layout, start, cleanup } = createVaultDaemonFixture();
after(cleanup);

const identities = async (socket) => {
  const { frames } = await exchange(socket, [
    Buffer.from([agentMessage.REQUEST_IDENTITIES]),
  ]);
  return frames[0].readUInt32BE(1);
};

test("serves each instance from its own socket and key folder", async () => {
  const l = layout([{ instanceId: "a" }, { instanceId: "b" }]);
  const d = start(l);
  await d.ready;
  const [a, b] = l.entries.map((entry) => entry.socket);
  assert.equal(fs.statSync(a).mode & 0o777, 0o600);
  const { frames } = await exchange(a, [extension("generate@agentpier.dev")]);
  assert.equal(frames[0][0], 29);
  assert.equal(await identities(a), 1);
  assert.equal(await identities(b), 0);
  // Besides key files, each folder holds the "mail", "passwords", "relay" and "tokens"
  // folders.
  const keys = (id) =>
    fs.readdirSync(path.join(l.state, "501", id)).filter((name) => name.endsWith(".key"));
  assert.equal(keys("a").length, 1);
  assert.equal(keys("b").length, 0);
  assert.deepEqual(fs.readdirSync(path.join(l.state, "501", "b")).sort(), [
    "mail",
    "passwords",
    "relay",
    "tokens",
  ]);
  assert.ok(fs.existsSync(path.join(l.state, "audit.log")));
  d.child.kill("SIGTERM");
  assert.equal(await d.exited, 0);
  assert.equal(fs.existsSync(a), false);
  assert.equal(fs.existsSync(b), false);
});

test("the audit log is reachable through the state root, the key folders are private", async () => {
  const l = layout([{ instanceId: "a" }]);
  // Folders left with wider modes (an earlier run, a hand-made folder) are corrected.
  fs.mkdirSync(path.join(l.state, "501", "a"), { recursive: true, mode: 0o755 });
  fs.chmodSync(l.state, 0o755);
  fs.chmodSync(path.join(l.state, "501"), 0o755);
  fs.chmodSync(path.join(l.state, "501", "a"), 0o755);
  const d = start(l);
  await d.ready;
  const mode = (...parts) => fs.statSync(path.join(l.state, ...parts)).mode & 0o777;
  assert.equal(mode(), 0o711);
  assert.equal(mode("501"), 0o700);
  assert.equal(mode("501", "a"), 0o700);
  assert.equal(mode("audit.log"), 0o644);
  d.child.kill("SIGTERM");
  assert.equal(await d.exited, 0);
});

test("exits 0 on SIGHUP", async () => {
  const l = layout([{ instanceId: "a" }]);
  const d = start(l);
  await d.ready;
  d.child.kill("SIGHUP");
  assert.equal(await d.exited, 0);
});

test("replaces a stale socket file of a previous run", async () => {
  const l = layout([{ instanceId: "a" }]);
  fs.mkdirSync(l.runDir, { recursive: true });
  const stale = net.createServer();
  await new Promise((resolve) => stale.listen(l.entries[0].socket, resolve));
  stale.unref();
  stale.close();
  const d = start(l);
  await d.ready;
  assert.equal(await identities(l.entries[0].socket), 0);
  d.child.kill("SIGTERM");
  await d.exited;
});

test("replaces a stale relay socket of a previous run", async () => {
  const l = layout([{ instanceId: "a" }]);
  fs.mkdirSync(l.runDir, { recursive: true });
  const relay = l.entries[0].socket.replace(/\.sock$/, ".relay.sock");
  // Still bound, so the file stays (closing a server removes its socket file).
  const stale = net.createServer();
  await new Promise((resolve) => stale.listen(relay, resolve));
  stale.unref();
  const before = fs.statSync(relay).ino;
  const d = start(l);
  await d.ready;
  assert.notEqual(fs.statSync(relay).ino, before);
  assert.equal(fs.statSync(relay).mode & 0o777, 0o600);
  assert.doesNotMatch(d.stderr(), /cannot bind the relay socket/);
  d.child.kill("SIGTERM");
  assert.equal(await d.exited, 0);
  assert.equal(fs.existsSync(relay), false);
  stale.close();
});

test("skips an instance whose socket lies outside the run directory or is malformed", async () => {
  const l = layout([
    { instanceId: "good" },
    { instanceId: "far", socket: path.join(base, "elsewhere.sock") },
    { instanceId: "../escape" },
    { instanceId: "nouid", uid: "x" },
  ]);
  const d = start(l);
  await d.ready;
  assert.equal(await identities(l.entries[0].socket), 0);
  assert.equal(fs.existsSync(path.join(base, "elsewhere.sock")), false);
  assert.match(
    d.stderr(),
    /skipping instance 1: invalid socket outside the run directory/,
  );
  assert.match(d.stderr(), /skipping instance 2: invalid instanceId/);
  assert.match(d.stderr(), /skipping instance 3: invalid uid/);
  d.child.kill("SIGTERM");
  await d.exited;
});

test("a missing or malformed enrollment file is a one-line non-zero exit", async () => {
  for (const raw of ["not json", JSON.stringify({ version: 2, instances: [] })]) {
    const d = start(layout([], { raw }), { waitFor: /never/ });
    assert.notEqual(await d.exited, 0);
    assert.equal(d.stderr().trim().split("\n").length, 1);
  }
  const l = layout([]);
  fs.rmSync(l.enrollment);
  const d = start(l, { waitFor: /never/ });
  assert.notEqual(await d.exited, 0);
  assert.match(d.stderr(), /cannot read the enrollment file/);
});

test("without valid instances the daemon stays up and idle", async () => {
  const l = layout([]);
  const d = start(l);
  await d.ready;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(d.child.exitCode, null);
  d.child.kill("SIGTERM");
  assert.equal(await d.exited, 0);
});

test("logs only the error code when a request fails", async () => {
  const l = layout([{ instanceId: "a" }]);
  const d = start(l);
  await d.ready;
  const { frames } = await exchange(l.entries[0].socket, [
    extension("import@agentpier.dev", "SECRET-NOT-A-KEY"),
  ]);
  assert.equal(frames[0][0], 5);
  assert.match(d.stderr(), /request failed: VAULT_KEY_UNSUPPORTED/);
  assert.doesNotMatch(d.stderr(), /SECRET/);
  d.child.kill("SIGTERM");
  await d.exited;
});

test("refuses a symlinked audit log and leaves its target untouched", async () => {
  const l = layout([{ instanceId: "a" }]);
  const target = path.join(l.dir, "secret");
  fs.writeFileSync(target, "private", { mode: 0o600 });
  fs.mkdirSync(l.state, { recursive: true });
  fs.symlinkSync(target, path.join(l.state, "audit.log"));
  const d = start(l, { waitFor: /never/ });
  assert.notEqual(await d.exited, 0);
  assert.match(d.stderr(), /cannot use the audit log/);
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(target, "utf8"), "private");
});

test("does not create key folders behind a planted symlink", async () => {
  const l = layout([{ instanceId: "a" }, { instanceId: "b", uid: 502 }]);
  const elsewhere = path.join(l.dir, "elsewhere");
  fs.mkdirSync(elsewhere);
  fs.mkdirSync(l.state, { recursive: true });
  fs.symlinkSync(elsewhere, path.join(l.state, "501"));
  const d = start(l);
  await d.ready;
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  assert.match(d.stderr(), /cannot use the key folder of instance a/);
  assert.equal(fs.existsSync(l.entries[0].socket), false);
  assert.equal(await identities(l.entries[1].socket), 0);
  d.child.kill("SIGTERM");
  assert.equal(await d.exited, 0);
});
