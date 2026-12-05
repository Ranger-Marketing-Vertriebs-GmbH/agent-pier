import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  MAX_SOCKET_PATH_BYTES,
  parseRelayLogin,
  RELAY_EXIT,
  relayExecRefusal,
  relayFailureLine,
  relayLogin,
  relayProblemCode,
  relaySocketFor,
} from "../../server/features/ssh/vault-relay-wire.js";

const id = randomUUID();
const revision = randomUUID();

test("relaySocketFor derives the relay socket and refuses long paths", () => {
  assert.equal(MAX_SOCKET_PATH_BYTES, 103);
  assert.equal(
    relaySocketFor("/var/run/agentpier-vault/501-a.sock"),
    "/var/run/agentpier-vault/501-a.relay.sock",
  );
  assert.equal(relaySocketFor("/x/501-a"), null);
  assert.equal(relaySocketFor(`/${"d".repeat(95)}/a.sock`), null); // over 103 bytes
  assert.equal(relaySocketFor(undefined), null);
  // Exactly 103 bytes is still a relay socket.
  const fits = `/${"d".repeat(89)}/a.sock`;
  assert.equal(Buffer.byteLength(relaySocketFor(fits)), 103);
});

test("the relay login joins and splits id and revision", () => {
  const login = relayLogin(id, revision);
  assert.equal(login, `${id}.${revision}`);
  assert.deepEqual(parseRelayLogin(login), { accessId: id, revision });
  for (const bad of [
    "",
    id,
    `${id}.`,
    `${id}.${revision}.x`,
    `${id.toUpperCase()}.${revision}`,
  ])
    assert.equal(parseRelayLogin(bad), null);
  assert.equal(parseRelayLogin(undefined), null);
  assert.throws(() => relayLogin("nope", revision), TypeError);
  assert.throws(() => relayLogin(id, `${revision}x`), TypeError);
});

test("exit statuses map to SFTP codes and back", () => {
  for (const [code, status] of Object.entries(RELAY_EXIT))
    assert.equal(relayProblemCode(status), code);
  assert.equal(relayProblemCode(255), "SFTP_FAILED");
  assert.equal(relayProblemCode(undefined), "SFTP_FAILED");
  for (const code of Object.keys(RELAY_EXIT))
    assert.match(
      relayFailureLine(code),
      new RegExp(`^agentpier-vault: ${code}: [^\\r\\n]+\\r\\n$`),
    );
  assert.match(
    relayFailureLine("SFTP_AUTH_FAILED"),
    /^agentpier-vault: SFTP_AUTH_FAILED: .+\r\n$/,
  );
  assert.match(relayFailureLine("NOPE"), /^agentpier-vault: SFTP_FAILED: .+\r\n$/);
  assert.equal(
    relayExecRefusal,
    "agentpier-vault: This access carries SFTP only: use sftp, or scp -s with OpenSSH before 9.0. Remote commands, shells and rsync are not available.\r\n",
  );
  assert.match(relayExecRefusal, /^agentpier-vault: [^\r\n]+\r\n$/);
});
