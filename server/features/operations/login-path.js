import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Marks the block the installer adds to a shell profile; its presence makes a rerun a
// no-op, and a user can find and remove it.
export const PATH_BLOCK_START = "# >>> AgentPier: ~/.local/bin on PATH >>>";
export const PATH_BLOCK_END = "# <<< AgentPier <<<";
/** The line that puts ~/.local/bin on PATH once, in sh, bash and zsh syntax. */
export const PATH_LINE =
  'case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac';
const FISH_LINE = "fish_add_path ~/.local/bin";

const shellName = (shell) => path.basename(shell || "");

/**
 * The PATH a new login shell of `shell` starts with, or null when it cannot be told
 * (no shell, a failing profile, a timeout). `run` is spawnSync in production.
 */
export function loginShellPath({ shell, home, env = process.env, run = spawnSync }) {
  if (!shell || !path.isAbsolute(shell)) return null;
  const command =
    shellName(shell) === "fish"
      ? 'printf "%s" (string join : $PATH)'
      : 'printf "%s" "$PATH"';
  try {
    // A minimal environment, so the result shows what the profiles add.
    const result = run(shell, ["-l", "-c", command], {
      env: { HOME: home, USER: env.USER || "", SHELL: shell, PATH: "/usr/bin:/bin" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    });
    if (result.status !== 0 || typeof result.stdout !== "string") return null;
    return result.stdout.trim() || null;
  } catch {
    return null;
  }
}

/** Whether `directory` is an entry of the PATH string `value`. */
export const pathHas = (value, directory) =>
  (value || "")
    .split(":")
    .some((entry) => entry && path.resolve(entry) === path.resolve(directory));

/**
 * The profile a login shell of `shell` reads, or null for a shell whose profile the
 * installer does not edit (fish, an unknown one).
 */
export function profileFile(shell, home) {
  const name = shellName(shell);
  if (name === "zsh") return path.join(home, ".zprofile");
  if (name === "bash") {
    // bash reads the first of these that exists; a new one is ~/.bash_profile.
    for (const file of [".bash_profile", ".bash_login", ".profile"])
      if (fs.existsSync(path.join(home, file))) return path.join(home, file);
    return path.join(home, ".bash_profile");
  }
  if (["sh", "dash", "ksh"].includes(name)) return path.join(home, ".profile");
  return null;
}

/**
 * Puts ~/.local/bin on the PATH of the user's login shell when it lacks it, by
 * appending a marked block to the shell's profile. Never rewrites other content and
 * never adds the block twice. Resolves one of:
 * - `{ state: "onPath" }`: a new login shell has it already.
 * - `{ state: "added", file }` / `{ state: "present", file }`: the block is in `file`.
 * - `{ state: "advise", file, line }`: add `line` to `file` (opt-out, failed write, or
 *   a shell without an editable profile, where `file` may be null).
 * - `{ state: "unknown" }`: no login shell to ask.
 */
export function ensureLoginPath({
  home,
  env = process.env,
  change = true,
  run = spawnSync,
  shell = env.SHELL,
}) {
  const directory = path.join(home, ".local", "bin");
  if (!shell) return { state: "unknown" };
  const loginPath = loginShellPath({ shell, home, env, run });
  if (loginPath && pathHas(loginPath, directory)) return { state: "onPath" };
  if (shellName(shell) === "fish")
    return { state: "advise", file: null, line: FISH_LINE, shell };
  const file = profileFile(shell, home);
  if (!file) return { state: "advise", file: null, line: PATH_LINE, shell };
  let existing = "";
  try {
    existing = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") return { state: "advise", file, line: PATH_LINE, shell };
  }
  if (existing.includes(PATH_BLOCK_START)) return { state: "present", file, shell };
  if (!change) return { state: "advise", file, line: PATH_LINE, shell };
  const separator = existing && !existing.endsWith("\n") ? "\n" : "";
  try {
    fs.appendFileSync(
      file,
      `${separator}${existing ? "\n" : ""}${PATH_BLOCK_START}\n${PATH_LINE}\n${PATH_BLOCK_END}\n`,
      { mode: 0o644 },
    );
  } catch {
    return { state: "advise", file, line: PATH_LINE, shell };
  }
  return { state: "added", file, shell };
}

/** Human notes on stderr for a `ensureLoginPath` result and the `link` it is for. */
export function loginPathNotes(result, link) {
  const directory = path.dirname(link);
  const use = `run ${link} --help`;
  switch (result?.state) {
    case "onPath":
      return [
        `AgentPier commands such as agentpier tailscale: ${use}, or open a new login shell to type just agentpier.`,
      ];
    case "added":
      return [
        `Added ${directory} to PATH in ${result.file} (a block marked "AgentPier").`,
        `AgentPier commands such as agentpier tailscale: run exec $SHELL -l in this terminal (or open a new one) to type just agentpier, or ${use}.`,
      ];
    case "present":
      return [
        `${result.file} already puts ${directory} on PATH (a block marked "AgentPier").`,
        `AgentPier commands such as agentpier tailscale: run exec $SHELL -l in this terminal (or open a new one) to type just agentpier, or ${use}.`,
      ];
    case "advise":
      return [
        `AgentPier commands such as agentpier tailscale: ${use}. ${directory} is not on the PATH of your login shell; to type just agentpier, add this line to ${result.file || "your shell's startup file"}:`,
        `  ${result.line}`,
      ];
    default:
      return [
        `AgentPier commands such as agentpier tailscale: ${use}. Add ${directory} to PATH to type just agentpier.`,
      ];
  }
}
