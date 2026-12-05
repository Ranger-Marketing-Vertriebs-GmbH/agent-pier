import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SSH_AGENT_HINT_ENV,
  SSH_HINT_ENV,
  SFTP_HINT_ENV,
  SSH_VAULT_HINT_ENV,
  sshReminder,
} from "../../server/features/ssh/ssh-hook.js";
import { SshIntegration } from "../../server/features/ssh/ssh-integration.js";

const hook = fileURLToPath(
  new URL("../../server/features/ssh/ssh-hook.js", import.meta.url),
);

function startHint(env) {
  const base = { ...process.env };
  for (const name of [
    SSH_AGENT_HINT_ENV,
    SSH_HINT_ENV,
    SFTP_HINT_ENV,
    SSH_VAULT_HINT_ENV,
  ])
    delete base[name];
  const result = spawnSync(process.execPath, [hook], {
    input: "{}",
    env: { ...base, ...env },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
}

test("the hint names plain ssh only when the agent is on", () => {
  const on = sshReminder("", { agent: true, sftp: false });
  assert.match(on, /plain OpenSSH through this session's agent/);
  assert.match(on, /ssh <alias>, scp, sftp, rsync -e ssh and git over SSH/);
  assert.match(on, /tunnels \(-L, -R, -D\)/);
  assert.match(on, /ssh -F "\$AGENTPIER_SSH_CONFIG" <alias>/);
  assert.doesNotMatch(sshReminder("", { agent: false, sftp: false }), /plain OpenSSH/);
});

test("the agent sentence uses the tool prefix for the host list", () => {
  assert.match(
    sshReminder("agentpier_ssh_", { agent: true, sftp: false }),
    /agentpier_ssh_ssh_list_hosts shows each host's alias/,
  );
});

test("the start hook reads the agent flag from the launch environment", () => {
  assert.match(startHint({ [SSH_AGENT_HINT_ENV]: "1" }), /plain OpenSSH/);
  assert.doesNotMatch(startHint({}), /plain OpenSSH/);
  assert.doesNotMatch(startHint({ [SSH_AGENT_HINT_ENV]: "0" }), /plain OpenSSH/);
});

const download = /private-key download is available in the AgentPier UI/;

test("the hint offers the private-key download only when the keys are not in the vault", () => {
  assert.match(sshReminder("", { sftp: false }), download);
  const vault = sshReminder("", { sftp: false, vault: true });
  assert.doesNotMatch(vault, download);
  assert.match(vault, /Share only public metadata in chat\. Do not automatically/);
  assert.equal(SSH_VAULT_HINT_ENV, "AGENTPIER_SSH_VAULT");
  assert.doesNotMatch(startHint({ [SSH_VAULT_HINT_ENV]: "1" }), download);
  assert.match(startHint({}), download);
});

test("a session launch marks vault mode for the start hint", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-hook-vault-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const launchWith = (mode) =>
    new SshIntegration({
      dataDir,
      accesses: { list: () => [], keyBackend: { mode } },
    }).prepare({
      id: `session-${mode}`,
      account: { id: "account", tool: "codex" },
      cwd: dataDir,
      launch: { command: "codex", args: [], env: { [SSH_VAULT_HINT_ENV]: "1" } },
    });
  assert.equal((await launchWith("vault")).env[SSH_VAULT_HINT_ENV], "1");
  assert.equal((await launchWith("file")).env[SSH_VAULT_HINT_ENV], undefined);
});

test("the SFTP hint says which hosts take plain sftp and scp", () => {
  const hint = sshReminder("", { sftp: true, relay: true });
  // A password host the vault's relay signs in for reports "sftp", not "sftp_tools".
  assert.doesNotMatch(hint, /"sftp_tools" \(password sign-in or/);
  assert.match(hint, /a password sign-in plain sftp cannot use/);
  assert.match(hint, /scp -s with OpenSSH before 9\.0/);
});
