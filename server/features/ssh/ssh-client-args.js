import { serverMessages } from "../../lib/i18n/de.js";
import { sshProblem } from "./ssh-errors.js";
import { legacyOptionArgs } from "./ssh-legacy-algorithms.js";
import { interactiveShellArgs } from "./ssh-interactive-shell.js";

// The argv after `ssh` for one SSH host: the server's own connection
// (SshAccessStore.connection) and the session's manual helper (server/ssh.mjs) build
// the same hardened list. Nothing of the user's config is read (`-F /dev/null`); only
// the pinned host key is trusted; only the named key, through `identityAgent` or from
// `identityFile`, signs in. Relative file names are read from the process's cwd.

// OpenSSH parses a `-o` value like a config line: quotes group words, a backslash
// escapes, `%` starts a token and `${…}` an environment variable. The socket path is
// quoted when it has whitespace, `%` is doubled, and anything that could change how the
// value is read is refused.
export function agentOptionValue(socket) {
  if (
    typeof socket !== "string" ||
    !socket.startsWith("/") ||
    /["\\$\p{Cc}]/u.test(socket)
  )
    throw sshProblem("SSH_VAULT_SOCKET", serverMessages.ssh.vaultSocketUnusable, 500);
  const escaped = socket.replaceAll("%", "%%");
  return /\s/.test(escaped) ? `"${escaped}"` : escaped;
}

/**
 * `{ host, port, username, hostKeyAlias?, knownHostsFile, identityAgent, identityFile,
 * legacy, interactive }` → the arguments after `ssh`. `identityAgent` is `"none"` or a
 * socket path (agentOptionValue). `knownHostsFile` and `identityFile` are plain names
 * relative to the cwd; with `hostKeyAlias` the pinned line is looked up under it.
 */
export function sshClientArgs({
  host,
  port,
  username,
  hostKeyAlias,
  knownHostsFile,
  identityAgent,
  identityFile,
  legacy,
  interactive,
}) {
  const agent = identityAgent === "none" ? "none" : agentOptionValue(identityAgent);
  return [
    "-F",
    "/dev/null",
    ...[
      `IdentityAgent=${agent}`,
      "IdentitiesOnly=yes",
      "BatchMode=yes",
      "StrictHostKeyChecking=yes",
      `UserKnownHostsFile=${knownHostsFile}`,
      "GlobalKnownHostsFile=/dev/null",
      ...(hostKeyAlias ? [`HostKeyAlias=${hostKeyAlias}`] : []),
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
    ...legacyOptionArgs({ legacyAlgorithms: legacy === true }),
    ...interactiveShellArgs({ interactiveShell: interactive === true }),
    "-i",
    identityFile,
    "-p",
    String(port),
    "-l",
    username,
    "--",
    host,
  ];
}
