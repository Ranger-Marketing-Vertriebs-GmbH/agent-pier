import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test, { after } from "node:test";
import { accessForSocket } from "../../server/features/ssh/vault-access.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import {
  mailRelayRequest,
  mailSocketFor,
} from "../../server/features/ssh/vault-mail-wire.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { ask, closedPort, mailRecord, word } from "../helpers/vault-mail-fixture.js";

const { layout, start, cleanup } = createVaultDaemonFixture();
after(cleanup);

test("the daemon serves the mail relay socket of an instance", async (t) => {
  const l = layout([{ instanceId: "a" }]);
  const [entry] = l.entries;
  const mailSocket = mailSocketFor(entry.socket);
  // A stale mail socket of a previous run, still bound so its file stays.
  fs.mkdirSync(l.runDir, { recursive: true });
  const stale = net.createServer();
  await new Promise((resolve) => stale.listen(mailSocket, resolve));
  stale.unref();
  t.after(() => stale.close());
  const before = fs.statSync(mailSocket).ino;

  const d = start(l);
  t.after(async () => {
    if (d.child.exitCode === null) d.child.kill("SIGTERM");
    await d.exited;
  });
  await d.ready;
  assert.notEqual(fs.statSync(mailSocket).ino, before);
  assert.equal(fs.statSync(mailSocket).mode & 0o777, 0o600);
  assert.doesNotMatch(d.stderr(), /mail relay/);

  const client = new VaultClient({
    socket: entry.socket,
    access: accessForSocket(entry.socket),
  });
  const info = await client.versionInfo();
  assert.equal(info.version, 10);
  assert.equal(info.mailSocket, mailSocket);
  assert.equal(info.mailPasswords, 0);

  const { password, ...binding } = mailRecord({
    smtp: { host: "127.0.0.1", port: await closedPort(), security: "tls" },
  });
  await client.putMail(binding, password);
  assert.equal((await client.versionInfo()).mailPasswords, 1);

  const keyWord = `${l.accessKey} `;
  const unknown = await ask(
    mailSocket,
    keyWord + mailRelayRequest(randomUUID(), randomUUID(), "imap"),
  );
  assert.equal(await unknown.closed, "* BYE [ALERT] agentpier unknown-record\r\n");
  const closed = await ask(
    mailSocket,
    keyWord + mailRelayRequest(binding.accountId, binding.revision, "smtp"),
  );
  assert.equal(await closed.closed, "554 agentpier unreachable\r\n");
  // Without the key the relay names no record and opens no connection.
  const unkeyed = await ask(
    mailSocket,
    mailRelayRequest(binding.accountId, binding.revision, "smtp"),
  );
  assert.equal(await unkeyed.closed, "554 agentpier access-denied\r\n");

  d.child.kill("SIGTERM");
  assert.equal(await d.exited, 0);
  assert.equal(fs.existsSync(mailSocket), false);
  const audit = fs.readFileSync(path.join(l.state, "audit.log"), "utf8");
  assert.match(audit, /"action":"mail-relay".*"outcome":"unreachable"/);
  assert.match(audit, /"action":"access-denied".*"kind":"mail"/);
  assert.equal(audit.includes(l.accessKey), false);
  for (const text of [audit, d.stderr()]) {
    assert.ok(!text.includes(word));
    assert.doesNotMatch(text, /127\.0\.0\.1|owner@example\.com/);
  }
});

test("the daemon never names a transport: TLS options are the relay's own", () => {
  assert.doesNotMatch(fs.readFileSync("vault/main.mjs", "utf8"), /transport/);
});
