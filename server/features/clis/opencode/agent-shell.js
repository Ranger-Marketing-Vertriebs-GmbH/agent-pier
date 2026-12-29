// The shell OpenCode runs the agent's commands in. OpenCode hands a command its own
// environment, and with it the password of the session's server: whoever has that can
// answer the session's permission requests. So a launch configures a script as `shell`
// that drops what only OpenCode and its wrapper need, then runs the user's shell.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "jsonc-parser";
import { shellQuote } from "../../../lib/launch-serialization.js";
import { executableFile, resolveShell } from "../../../lib/user-shell.js";
import { configRoot } from "./profile.js";

const HIDDEN = [
  "OPENCODE_SERVER_PASSWORD",
  // Carries the bearers of the session's MCP servers.
  "OPENCODE_CONFIG_CONTENT",
  "AGENTPIER_REQUEST_FILE",
  "AGENTPIER_REQUEST_TOKEN",
  "AGENTPIER_NATIVE_BINDING_FILE",
  "AGENTPIER_NATIVE_BINDING_TOKEN",
  "AGENTPIER_AGENTBUS_CAPABILITY_FILE",
];
// OpenCode's global configuration files; a later one wins.
const CONFIG_FILES = ["config.json", "opencode.json", "opencode.jsonc"];

/** The `shell` of the user's OpenCode configuration, a path or a name on PATH, or null. */
function configuredShell(env) {
  let shell;
  for (const name of CONFIG_FILES)
    try {
      const file = path.join(configRoot(env, os.homedir()), name);
      shell = parse(fs.readFileSync(file, "utf8"))?.shell ?? shell;
    } catch {
      // Not there.
    }
  if (typeof shell !== "string" || !shell) return null;
  const files = shell.includes("/")
    ? [shell]
    : (env.PATH ?? "").split(path.delimiter).map((folder) => path.join(folder, shell));
  return files.find((file) => path.isAbsolute(file) && executableFile(file)) ?? null;
}

/**
 * Writes the script into the launch's own `folder` and returns its path. `keyVariable`
 * is the variable the launch passes its provider key in, if any (provider.js).
 */
export function writeAgentShell(folder, env, keyVariable) {
  const shell = configuredShell(env) ?? resolveShell(env) ?? "/bin/sh";
  const directory = path.join(folder, "agent-shell");
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  // OpenCode picks the arguments by the shell's name.
  const file = path.join(directory, path.basename(shell));
  const hidden = [...HIDDEN, ...(keyVariable ? [keyVariable] : [])].join(" ");
  const script = `#!/bin/sh\nunset ${hidden}\nexec ${shellQuote(shell)} "$@"\n`;
  fs.writeFileSync(file, script, { mode: 0o700 });
  return file;
}
