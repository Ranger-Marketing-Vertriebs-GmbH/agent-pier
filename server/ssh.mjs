#!/usr/bin/env node
import path from "node:path";
import { problem } from "./lib/storage.js";
import { agentText } from "./lib/i18n/agent-text.js";
import { spawn } from "node:child_process";
import { serverMessages } from "./lib/i18n/de.js";
import { sshClientArgs } from "./features/ssh/ssh-client-args.js";
import {
  HELPER_KNOWN_HOSTS,
  helperAlias,
  readHelperFile,
} from "./features/ssh/ssh-helper-file.js";
import { sessionFolder } from "./features/ssh/ssh-session-config.js";
import { runSshCommand } from "./features/ssh/ssh-run.js";
import { consoleCommand } from "./features/ssh/ssh-interactive-shell.js";

// Runs inside a session: it reads only the server-written helper file of the session's
// agent folder and signs in through the session's SSH agent, which signs only for the
// session's granted hosts (ssh-session-agents.js). It never reads the access store,
// the grants or the vault, and writes nothing.
// No shell interpolation or credentials in arguments. The supplied remote command
// follows normal OpenSSH semantics; this helper is not an OS isolation boundary.
// Coding agents read its stderr, so every message is English.
try {
  const args = process.argv.slice(2);
  if (
    args[0] !== "--data-dir" ||
    !path.isAbsolute(args[1] || "") ||
    args[2] !== "--session" ||
    args[4] !== "--access" ||
    !args[5] ||
    (args.length > 6 && args[6] !== "--")
  )
    throw problem(
      "Usage: ssh.mjs --data-dir DIR --session ID --access ID [-- remote command]",
    );
  const socket = process.env.AGENTPIER_SSH_AUTH_SOCK;
  // A path OpenSSH could read differently (quotes, escapes, `${…}`) is no agent either.
  if (!socket || !path.isAbsolute(socket) || /["\\$\p{Cc}]/u.test(socket))
    throw problem(serverMessages.ssh.helperNeedsAgent, 409);
  const folder = sessionFolder(args[1], args[3]);
  const host = readHelperFile(folder)?.hosts.find((row) => row.accessId === args[5]);
  if (!host) throw problem(serverMessages.ssh.accessNotBound, 403);
  const invocation = {
    command: "ssh",
    cwd: folder,
    ...(host.interactive && { interactive: true }),
    args: sshClientArgs({
      ...host,
      hostKeyAlias: helperAlias(host.accessId),
      knownHostsFile: HELPER_KNOWN_HOSTS,
      identityAgent: socket,
      identityFile: path.join("keys", `${host.keyId}.pub`),
    }),
  };
  const command = args.slice(7);
  if (invocation.interactive && command.length) {
    // A console-only device: type the command into its shell (ssh-interactive-run.js).
    if (consoleCommand(command.join(" ")) === null)
      throw problem(
        "Interactive shell hosts take only plain lines, no control characters.",
      );
    const result = await runSshCommand(invocation, command.join(" "), {
      timeoutMs: 120000,
    });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    if (result.consoleTrace)
      process.stderr.write(`Console trace (raw, escaped):\n${result.consoleTrace}\n`);
    process.exitCode = result.exitCode ?? (result.timedOut || result.signal ? 1 : 0);
  } else
    await new Promise((resolve) => {
      const child = spawn(invocation.command, [...invocation.args, ...command], {
        stdio: "inherit",
        cwd: invocation.cwd,
      });
      child.once("error", () => {
        process.stderr.write("SSH could not be started.\n");
        process.exitCode = 1;
        resolve();
      });
      child.once("exit", (code) => {
        process.exitCode = code ?? 1;
        resolve();
      });
    });
} catch (error) {
  // Only validated problems may cross this boundary; filesystem diagnostics
  // are intentionally not printed (they may include local private paths).
  process.stderr.write(
    (error.status ? agentText(error.message) : "SSH access could not be used.") + "\n",
  );
  process.exitCode = 1;
}
