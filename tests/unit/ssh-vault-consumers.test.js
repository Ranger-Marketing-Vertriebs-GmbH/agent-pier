import test from "node:test";
import assert from "node:assert/strict";
import { toolError } from "../../server/features/assistants/tool-errors.js";
import {
  isKeyBackendProblem,
  keyNotInVault,
  passwordNotInVault,
  vaultNoRelay,
  vaultUnreachable,
} from "../../server/features/ssh/ssh-errors.js";
import {
  identityAgentOption,
  identityFileArgs,
} from "../../server/features/ssh/ssh-identity-args.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { serverCatalogs } from "../../server/lib/i18n/catalogs.js";

const vault = (agentSocket) => ({ mode: "vault", agentSocket });
const file = { mode: "file", agentSocket: null };

test("file mode keeps no agent and the private identity file", () => {
  assert.equal(identityAgentOption(file), "IdentityAgent=none");
  assert.deepEqual(identityFileArgs(file, "k1"), ["-i", "../../identities/k1/identity"]);
});

test("vault mode names the vault socket and the public identity file", () => {
  const socket = "/var/run/agentpier-vault/501-abc.sock";
  assert.equal(identityAgentOption(vault(socket)), `IdentityAgent=${socket}`);
  assert.deepEqual(identityFileArgs(vault(socket), "k1"), [
    "-i",
    "../../identities/k1/identity.pub",
  ]);
});

test("a socket path is quoted for whitespace and keeps a literal percent", () => {
  assert.equal(
    identityAgentOption(vault("/tmp/a b/x%h.sock")),
    'IdentityAgent="/tmp/a b/x%%h.sock"',
  );
});

test("a socket path that would change how OpenSSH reads the option is refused", () => {
  for (const socket of [
    '/tmp/a"b.sock',
    "/tmp/a\nb.sock",
    "/tmp/a\\b.sock",
    "/tmp/${HOME}.sock",
    "relative.sock",
    null,
  ])
    assert.throws(() => identityAgentOption(vault(socket)), {
      code: "SSH_VAULT_SOCKET",
      status: 500,
      message: serverMessages.ssh.vaultSocketUnusable,
    });
});

test("vault problems carry stable codes, translations and an agent reason", () => {
  const down = vaultUnreachable();
  assert.equal(down.status, 503);
  assert.equal(down.code, "SSH_VAULT_UNREACHABLE");
  assert.equal(down.message, serverMessages.ssh.vaultUnreachable);
  assert.equal(
    serverCatalogs.en.ssh.vaultUnreachable,
    "The key vault is not running. Start the service dev.agentpier.vault.",
  );
  assert.equal(isKeyBackendProblem(down), true);
  assert.equal(isKeyBackendProblem(keyNotInVault()), true);
  assert.equal(isKeyBackendProblem({ code: "SSH_VAULT_UNREACHABLE" }), false);
  const result = toolError(down);
  assert.equal(result.code, "SSH_VAULT_UNREACHABLE");
  assert.equal(result.status, 503);
  assert.match(result.reason, /dev\.agentpier\.vault/);
  const missing = toolError(keyNotInVault());
  assert.equal(missing.code, "SSH_KEY_NOT_FOUND");
  assert.equal(missing.status, 409);
  assert.equal(
    missing.reason,
    "The key for this host is not in the key vault. Tell the owner; do not retry.",
  );
});

test("a password missing from the vault is a key backend problem with an agent reason", () => {
  const missing = passwordNotInVault();
  assert.equal(missing.status, 409);
  assert.equal(missing.code, "SSH_PASSWORD_NOT_IN_VAULT");
  assert.equal(missing.message, serverMessages.ssh.vaultPasswordMissing);
  assert.equal(typeof serverCatalogs.en.ssh.vaultPasswordMissing, "string");
  assert.equal(typeof serverCatalogs.en.ssh.passwordRebindRequired, "string");
  assert.equal(typeof serverMessages.ssh.passwordRebindRequired, "string");
  assert.equal(isKeyBackendProblem(missing), true);
  const result = toolError(missing);
  assert.equal(result.code, "SSH_PASSWORD_NOT_IN_VAULT");
  assert.equal(result.status, 409);
  assert.match(result.reason, /password/);
});

test("a vault without a relay is a key backend problem that names the vault", () => {
  const problem = vaultNoRelay();
  assert.equal(problem.status, 503);
  assert.equal(problem.code, "SSH_VAULT_NO_RELAY");
  assert.equal(problem.message, serverMessages.ssh.vaultNoRelay);
  assert.equal(typeof serverCatalogs.en.ssh.vaultNoRelay, "string");
  assert.doesNotMatch(serverCatalogs.en.ssh.vaultNoRelay, /enter/i);
  assert.equal(isKeyBackendProblem(problem), true);
  const result = toolError(problem);
  assert.equal(result.code, "SSH_VAULT_NO_RELAY");
  assert.match(result.reason, /relay/);
});
