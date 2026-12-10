import test from "node:test";
import assert from "node:assert/strict";
import ssh2 from "ssh2";
import {
  assertAgentReachable,
  HostKeyAgent,
} from "../../server/features/sftp/sftp-key-agent.js";
import { wireString } from "../../server/features/ssh/ssh-agent-protocol.js";
import { keyNotInVault } from "../../server/features/ssh/ssh-errors.js";

const { utils } = ssh2;
const publicLine = (pair) => pair.public.split(/\s+/).slice(0, 2).join(" ");
const ed25519 = publicLine(utils.generateKeyPairSync("ed25519"));
const rsa = publicLine(utils.generateKeyPairSync("rsa", { bits: 2048 }));

const identities = (agent) =>
  new Promise((resolve, reject) =>
    agent.getIdentities((error, keys) => (error ? reject(error) : resolve(keys))),
  );
const signed = (agent, key, data, options) =>
  new Promise((resolve, reject) =>
    agent.sign(key, data, options, (error, signature) =>
      error ? reject(error) : resolve(signature),
    ),
  );

test("lists exactly the given key", async () => {
  const agent = new HostKeyAgent({ publicKey: ed25519, sign: async () => null });
  const keys = await identities(agent);
  assert.equal(keys.length, 1);
  assert.ok(keys[0].getPublicSSH().equals(utils.parseKey(ed25519).getPublicSSH()));
});

test("passes the flags ssh2's OpenSSHAgent uses and strips the algorithm", async () => {
  const calls = [];
  const inner = Buffer.from("raw-signature");
  const sign = async (data, flags) => {
    calls.push({ data: data.toString(), flags });
    return Buffer.concat([wireString("rsa-sha2-256"), wireString(inner)]);
  };
  const agent = new HostKeyAgent({ publicKey: rsa, sign });
  const [key] = await identities(agent);
  const data = Buffer.from("userauth");
  assert.ok((await signed(agent, key, data, { hash: "sha256" })).equals(inner));
  await signed(agent, key, data, { hash: "sha512" });
  await signed(agent, key, data, {});
  await signed(agent, key, data, { hash: "sha1" });
  const ed = new HostKeyAgent({ publicKey: ed25519, sign });
  await signed(ed, (await identities(ed))[0], data, { hash: "sha512" });
  assert.deepEqual(
    calls.map((call) => call.flags),
    [2, 4, 0, 0, 0],
  );
  assert.ok(calls.every((call) => call.data === "userauth"));
});

test("a rejected or malformed signature reaches the callback", async () => {
  const failure = Object.assign(new Error("vault down"), {
    code: "SSH_VAULT_UNREACHABLE",
  });
  const agent = new HostKeyAgent({
    publicKey: ed25519,
    sign: async () => {
      throw failure;
    },
  });
  const [key] = await identities(agent);
  await assert.rejects(signed(agent, key, Buffer.from("x"), {}), (error) => {
    assert.equal(error, failure);
    return true;
  });
  const malformed = new HostKeyAgent({
    publicKey: ed25519,
    sign: async () => Buffer.from([0, 0, 0, 9]),
  });
  await assert.rejects(signed(malformed, key, Buffer.from("x"), {}));
});

test("assertAgentReachable asks the probe, passes a missing key and skips without one", async () => {
  await assertAgentReachable({});
  await assertAgentReachable({ probe: async () => 10 });
  await assert.rejects(
    assertAgentReachable({
      probe: async () => {
        throw new Error("down");
      },
    }),
    { code: "SSH_VAULT_UNREACHABLE", status: 503 },
  );
  await assert.rejects(
    assertAgentReachable({
      probe: async () => {
        throw keyNotInVault();
      },
    }),
    { code: "SSH_KEY_NOT_FOUND", status: 409 },
  );
});
