import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  HELPER_FILE,
  helperHosts,
  readHelperFile,
  renderHelperFile,
  renderHelperKnownHosts,
} from "../../server/features/ssh/ssh-helper-file.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier ssh helper file "));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function publicLine() {
  const file = path.join(root, `key-${randomUUID()}`);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file]);
  return fs.readFileSync(`${file}.pub`, "utf8").trim().split(" ").slice(0, 2).join(" ");
}
const userKey = publicLine();
const hostKey = publicLine();

function host(fields = {}) {
  return {
    accessId: randomUUID(),
    type: "ssh",
    host: "192.0.2.5",
    port: 2200,
    username: "deploy",
    keyId: randomUUID(),
    publicKey: userKey,
    hostKey,
    legacy: false,
    interactive: false,
    ...fields,
  };
}

function folderWith(name, text) {
  const folder = fs.mkdtempSync(path.join(root, "f-"));
  if (text !== undefined) fs.writeFileSync(path.join(folder, name), text);
  return folder;
}

test("written helper files read back as the SSH hosts, without keys", () => {
  const ordinary = host();
  const device = host({ interactive: true, legacy: true });
  const sftp = host({ type: "sftp" });
  const relay = host({ relay: { login: "x" } });
  const rows = helperHosts([ordinary, device, sftp, relay, { accessId: "broken" }]);
  const text = renderHelperFile(rows);
  assert.equal(text.includes(userKey), false);
  assert.equal(text.includes(hostKey), false);
  const folder = folderWith(HELPER_FILE, text);
  const pick = ({
    accessId,
    host: name,
    port,
    username,
    keyId,
    legacy,
    interactive,
  }) => ({
    accessId,
    host: name,
    port,
    username,
    keyId,
    legacy,
    interactive,
  });
  assert.deepEqual(readHelperFile(folder), { hosts: [pick(ordinary), pick(device)] });
  assert.equal(
    renderHelperKnownHosts(rows),
    `agentpier-helper-${ordinary.accessId} ${hostKey}\n` +
      `agentpier-helper-${device.accessId} ${hostKey}\n`,
  );
});

test("a planted symlink is not followed", () => {
  const target = folderWith(HELPER_FILE, renderHelperFile(helperHosts([host()])));
  const folder = folderWith(HELPER_FILE);
  fs.symlinkSync(path.join(target, HELPER_FILE), path.join(folder, HELPER_FILE));
  assert.equal(readHelperFile(folder), null);
});

test("a missing, oversized or malformed file reads as null", () => {
  const valid = JSON.parse(renderHelperFile(helperHosts([host()])));
  const bad = (change) =>
    JSON.stringify({ ...valid, hosts: [{ ...valid.hosts[0], ...change }] });
  for (const text of [
    undefined,
    "not json",
    "null",
    "[]",
    JSON.stringify({ ...valid, version: 2 }),
    JSON.stringify({ version: 1, hosts: {} }),
    bad({ host: "bad host\nProxyCommand x" }),
    bad({ port: "22" }),
    bad({ port: 0 }),
    bad({ username: "-oProxyCommand=x" }),
    bad({ username: undefined }),
    bad({ username: "" }),
    bad({ keyId: "../../escape" }),
    bad({ accessId: "../x" }),
    bad({ legacy: "yes" }),
    bad({ interactive: undefined }),
    " ".repeat(256 * 1024 + 1),
  ])
    assert.equal(readHelperFile(folderWith(HELPER_FILE, text)), null, String(text));
});
