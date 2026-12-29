// The user's own shell, as terminals and the coding CLIs' commands run it.
import fs from "node:fs";
import path from "node:path";

function shellPath(file) {
  return (
    typeof file === "string" &&
    path.isAbsolute(file) &&
    ["zsh", "bash", "sh"].includes(path.basename(file)) &&
    !file.includes("\0")
  );
}
/** Whether `file` names a file this user may run. */
export function executableFile(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}
export const shellExecutable = (file) => shellPath(file) && executableFile(file);

/** `$SHELL` when it is a zsh, bash or sh, else the first of these the host has. */
export function resolveShell(env = process.env, available = shellExecutable) {
  return (
    [
      env.SHELL,
      "/bin/zsh",
      "/usr/bin/zsh",
      "/bin/bash",
      "/usr/bin/bash",
      "/bin/sh",
      "/usr/bin/sh",
    ].find((file) => shellPath(file) && available(file)) || null
  );
}
