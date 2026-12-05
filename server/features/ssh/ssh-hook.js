import { isMainModule } from "../../lib/is-main-module.js";
import { SECRETS_FILE_ENV, secretsHint } from "../secrets/secrets-hint.js";

// Set at launch when the session can reach an SFTP host (ssh-integration.js).
export const SFTP_HINT_ENV = "AGENTPIER_SSH_SFTP";
// "1" when one of those SFTP hosts is reached through the key vault's relay
// (ssh-integration.js), which serves SFTP only: legacy scp needs -s there.
export const SFTP_RELAY_HINT_ENV = "AGENTPIER_SSH_SFTP_RELAY";
// "0" when the hook was registered for the secrets hint alone, in a session without
// the SSH tools (session-secrets.js): the hook then names only the secrets file.
export const SSH_HINT_ENV = "AGENTPIER_SSH_HINT";
// "1" when a coding CLI session has its own SSH agent (ssh-session-agents.js).
export const SSH_AGENT_HINT_ENV = "AGENTPIER_SSH_AGENT";
// "1" when the managed keys live in the key vault, which offers no download
// (ssh-integration.js).
export const SSH_VAULT_HINT_ENV = "AGENTPIER_SSH_VAULT";

function sftpReminder(prefix, relay) {
  const tools = [
    "list",
    "stat",
    "download",
    "upload",
    "sync",
    "mkdir",
    "rename",
    "delete",
  ]
    .map((name) => `${prefix}sftp_${name}`)
    .join(", ");
  return ` SFTP hosts whose "use" in ${prefix}ssh_list_hosts is "sftp_tools" (an allowed remote folder, or a password sign-in plain sftp cannot use) take only ${tools} and ${prefix}sftp_job for long transfers; SFTP hosts with "use" "sftp" also work with plain sftp and scp <alias>${relay ? " (scp -s with OpenSSH before 9.0)" : ""}. Local paths stay inside the session's launch folder; run sync with dryRun first, and delete only what the user asked for.`;
}

function agentReminder(prefix) {
  return ` Reach assigned SSH hosts with plain OpenSSH through this session's agent: ssh <alias> <command> for remote commands, ssh <alias>, scp, sftp, rsync -e ssh and git over SSH, including tunnels (-L, -R, -D). ${prefix}ssh_list_hosts shows each host's alias. If ssh <alias> reports an unknown host, use ssh -F "$AGENTPIER_SSH_CONFIG" <alias>. The key stays in AgentPier; agent forwarding is refused. Interactive-shell devices ("use" "helper") take the helper command ${prefix}ssh_list_hosts names, with -- <remote command>.`;
}

// Discovery only: authorization and all ssh access belong to the broker.
export function sshReminder(
  prefix = "",
  {
    sftp = process.env[SFTP_HINT_ENV] === "1",
    relay = process.env[SFTP_RELAY_HINT_ENV] === "1",
    secretsFile = process.env[SECRETS_FILE_ENV],
    agent = process.env[SSH_AGENT_HINT_ENV] === "1",
    vault = process.env[SSH_VAULT_HINT_ENV] === "1",
  } = {},
) {
  const download = vault ? "" : "; private-key download is available in the AgentPier UI";
  return `Project SSH tools are available, including projects with no saved hosts. Discover keys with ${prefix}ssh_list_keys and hosts with ${prefix}ssh_list_hosts. Generate a managed key or import an existing local key by sourcePath; retrieve its public key. Bootstrap only through existing authorized SSH access or a provider workflow, preserving existing authorized keys and selecting the intended remote user. Verify host identity through an independent trusted source before ssh_register_host, then ssh_test_host. ${prefix}ssh_list_hosts says per host how to reach it ("use"); there is no remote-command tool. A scan is unverified; ask for a trusted fingerprint when none is available. Reuse request IDs after uncertain outcomes. Share only public metadata in chat${download}. Do not automatically provision or connect.${sftp ? sftpReminder(prefix, relay) : ""}${agent ? agentReminder(prefix) : ""}${secretsHint(secretsFile)}`;
}

/** The start hint of this session: SSH discovery, or only the secrets hint. */
export function startReminder(prefix = "") {
  if (process.env[SSH_HINT_ENV] === "0") return secretsHint().trimStart();
  return sshReminder(prefix);
}

function emitReminder() {
  const reminder = startReminder();
  if (!reminder) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: reminder,
      },
    }) + "\n",
  );
}

export async function runSshHook() {
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    process.stdin.destroy();
  }, 2000);
  timer.unref();
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
      bytes += chunk.length;
      if (bytes > 64 * 1024) throw Error("Oversized input");
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (text.trim()) JSON.parse(text);
    emitReminder();
  } catch {
    if (timedOut) {
      // The reminder does not depend on native input. A host that leaves stdin
      // open must not suppress discovery, even when its last JSON chunk is partial.
      emitReminder();
    } else process.stderr.write("agentpier-ssh: discovery input unavailable\n");
  } finally {
    clearTimeout(timer);
  }
}

if (isMainModule(import.meta.url)) await runSshHook();
