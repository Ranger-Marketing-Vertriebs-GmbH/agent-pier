import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ssh2 from "ssh2";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { publicKeyBlob } from "../../server/features/ssh/ssh-agent-keys.js";

const { utils } = ssh2;

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-key-backend-"));
process.on("exit", () => fs.rmSync(folder, { recursive: true, force: true }));
const dataDir = path.join(folder, "data");

const ids = {
  ed25519: "11111111-1111-4111-8111-111111111111",
  ecdsa: "22222222-2222-4222-8222-222222222222",
  rsa: "33333333-3333-4333-8333-333333333333",
};
const pairs = {};
for (const [type, extra] of [
  ["ed25519", []],
  ["ecdsa", ["-b", "256"]],
  ["rsa", ["-b", "2048"]],
]) {
  const file = path.join(folder, type);
  execFileSync("ssh-keygen", ["-q", "-N", "", "-t", type, ...extra, "-f", file]);
  pairs[type] = {
    privateText: fs.readFileSync(file, "utf8"),
    publicLine: fs.readFileSync(`${file}.pub`, "utf8").trim(),
  };
  const keyFolder = path.join(dataDir, "ssh", "identities", ids[type]);
  fs.mkdirSync(keyFolder, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(keyFolder, "identity"), pairs[type].privateText, {
    mode: 0o600,
  });
}

const data = Buffer.from("userauth request bytes");

function sshString(buffer, index) {
  let offset = 0;
  for (let current = 0; ; current += 1) {
    const length = buffer.readUInt32BE(offset);
    if (current === index) return buffer.subarray(offset + 4, offset + 4 + length);
    offset += 4 + length;
  }
}

test("the file backend describes itself and refuses to create keys", async () => {
  const backend = createKeyBackend({ dataDir });
  assert.equal(backend.mode, "file");
  assert.equal(backend.agentSocket, null);
  await assert.rejects(backend.generate());
  await assert.rejects(backend.import("key"));
  assert.equal(await backend.has({ id: ids.ed25519 }), true);
  assert.equal(await backend.has({ id: "99999999-1111-2222-3333-444444444444" }), false);
  assert.equal(await backend.has({ id: "../x" }), false);
  assert.equal(await backend.remove({ id: ids.ed25519 }), undefined);
  assert.equal(await backend.has({ id: ids.ed25519 }), true);
});

test("file backend signs like signUserauth for ed25519, ecdsa and rsa", async () => {
  const backend = createKeyBackend({ dataDir });
  for (const type of ["ed25519", "ecdsa", "rsa"]) {
    const keyBlob = publicKeyBlob(pairs[type].publicLine);
    const signature = await backend.sign(
      { id: ids[type] },
      data,
      type === "rsa" ? 4 : 0,
      {
        keyBlob,
      },
    );
    assert.ok(Buffer.isBuffer(signature), type);
    const algorithm = sshString(signature, 0).toString();
    assert.match(algorithm, type === "rsa" ? /^rsa-sha2-512$/ : new RegExp(`^.*${type}`));
    if (type === "ed25519")
      assert.equal(
        utils.parseKey(pairs[type].publicLine).verify(data, sshString(signature, 1)),
        true,
      );
  }
  const rsaBlob = publicKeyBlob(pairs.rsa.publicLine);
  await assert.rejects(backend.sign({ id: ids.rsa }, data, 0, { keyBlob: rsaBlob }), {
    code: "SSH_AGENT_LEGACY",
  });
  const legacy = await backend.sign({ id: ids.rsa }, data, 0, {
    allowSha1: true,
    keyBlob: rsaBlob,
  });
  assert.equal(sshString(legacy, 0).toString(), "ssh-rsa");
});

test("file backend refuses a key file whose public half differs from keyBlob", async () => {
  const backend = createKeyBackend({ dataDir });
  await assert.rejects(
    backend.sign({ id: ids.ed25519 }, data, 0, {
      keyBlob: publicKeyBlob(pairs.ecdsa.publicLine),
    }),
    { code: "SSH_AGENT_KEY_UNSUPPORTED" },
  );
});

test("file backend refuses an invalid key id and a linked identity", async () => {
  const backend = createKeyBackend({ dataDir });
  for (const bad of ["../x", "", `${ids.ed25519}/..`, null, undefined])
    await assert.rejects(backend.sign({ id: bad }, data, 0, {}), {
      code: "SSH_AGENT_KEY_UNSUPPORTED",
    });
  const other = "99999999-1111-2222-3333-444444444444";
  const keyFolder = path.join(dataDir, "ssh", "identities", other);
  fs.mkdirSync(keyFolder, { mode: 0o700 });
  fs.symlinkSync(path.join(folder, "ed25519"), path.join(keyFolder, "identity"));
  await assert.rejects(backend.sign({ id: other }, data, 0, {}));
});
