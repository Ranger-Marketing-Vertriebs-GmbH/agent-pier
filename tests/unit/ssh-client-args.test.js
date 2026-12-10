import test from "node:test";
import assert from "node:assert/strict";
import { sshClientArgs } from "../../server/features/ssh/ssh-client-args.js";
import { serverMessages } from "../../server/lib/i18n/de.js";

// The argv SshAccessStore.connection built inline before sshClientArgs existed, with
// `extra` (legacy, interactive) before `-i`.
function formerArgs({ agent, extra = [], keyFile, port, username, host }) {
  return [
    "-F",
    "/dev/null",
    ...[
      agent,
      "IdentitiesOnly=yes",
      "BatchMode=yes",
      "StrictHostKeyChecking=yes",
      "UserKnownHostsFile=known_hosts",
      "GlobalKnownHostsFile=/dev/null",
      "ForwardAgent=no",
      "ControlMaster=no",
      "ControlPath=none",
      "PasswordAuthentication=no",
      "KbdInteractiveAuthentication=no",
      "PreferredAuthentications=publickey",
      "ConnectTimeout=10",
      "ConnectionAttempts=1",
      "UpdateHostKeys=no",
    ].flatMap((option) => ["-o", option]),
    ...extra,
    "-i",
    keyFile,
    "-p",
    String(port),
    "-l",
    username,
    "--",
    host,
  ];
}

const server = {
  host: "192.0.2.10",
  port: 2222,
  username: "deploy",
  knownHostsFile: "known_hosts",
  identityFile: "../../identities/k1/identity",
  identityAgent: "none",
};
const former = {
  agent: "IdentityAgent=none",
  keyFile: "../../identities/k1/identity",
  port: 2222,
  username: "deploy",
  host: "192.0.2.10",
};

test("an ordinary host gets the same argv as the former connection()", () => {
  assert.deepEqual(
    sshClientArgs({ ...server, legacy: false, interactive: false }),
    formerArgs(former),
  );
});

test("a legacy host adds the two ssh-rsa options, as before", () => {
  assert.deepEqual(
    sshClientArgs({ ...server, legacy: true, interactive: false }),
    formerArgs({
      ...former,
      extra: [
        "-o",
        "PubkeyAcceptedAlgorithms=+ssh-rsa",
        "-o",
        "HostKeyAlgorithms=+ssh-rsa",
      ],
    }),
  );
});

test("an interactive-shell host adds -tt and -e none, as before", () => {
  assert.deepEqual(
    sshClientArgs({ ...server, legacy: false, interactive: true }),
    formerArgs({ ...former, extra: ["-tt", "-e", "none"] }),
  );
});

test("a vault socket is quoted like before and a host key alias is pinned", () => {
  const args = sshClientArgs({
    ...server,
    identityAgent: "/tmp/a b/x%h.sock",
    identityFile: "../../identities/k1/identity.pub",
    hostKeyAlias: "agentpier-helper-a1",
    knownHostsFile: "helper_known_hosts",
  });
  assert.ok(args.includes('IdentityAgent="/tmp/a b/x%%h.sock"'));
  assert.ok(args.includes("UserKnownHostsFile=helper_known_hosts"));
  const alias = args.indexOf("HostKeyAlias=agentpier-helper-a1");
  assert.equal(args[alias - 1], "-o");
  assert.equal(
    sshClientArgs(server).some((arg) => arg.startsWith("HostKeyAlias")),
    false,
  );
});

test("an agent socket that would change how OpenSSH reads it is refused", () => {
  for (const identityAgent of ["relative.sock", "/tmp/${HOME}.sock", '/tmp/a"b', null])
    assert.throws(() => sshClientArgs({ ...server, identityAgent }), {
      code: "SSH_VAULT_SOCKET",
      message: serverMessages.ssh.vaultSocketUnusable,
    });
});
