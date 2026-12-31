import { execFile } from "node:child_process";
import os from "node:os";
import { stripVTControlCharacters } from "node:util";

/**
 * `nono profile list` prints a summary line at column 0 ("nono profile: N
 * profiles"), section headings indented by exactly two spaces and ending in a
 * colon ("Built-in:", "Packages:", "User (…):"), and one sandbox profile row
 * per line indented by exactly four spaces. A row is
 * "<name>  <description>  extends <parent>", column-aligned but not
 * fixed-width: a long name pushes the description right, so the sandbox
 * profile name is always the row's first whitespace-delimited token, never a
 * fixed substring. A row whose description begins with "[error:" describes a
 * sandbox profile nono failed to parse and would reject at launch, so it is
 * excluded rather than offered as a choice.
 */
export function parseSandboxProfiles(output) {
  const names = [];
  for (const line of String(output).split("\n")) {
    if (line.slice(0, 4) !== "    " || line[4] === " ") continue;
    const trimmed = line.trim();
    const name = trimmed.split(/\s+/)[0];
    const description = trimmed.slice(name.length).trimStart();
    if (description.startsWith("[error:") || names.includes(name)) continue;
    names.push(name);
  }
  return names;
}
// How long nono gets to check a profile: a busy machine gets a second, longer try.
export const CHECK_TIMEOUTS = [5000, 20000];

function runNono(executable, args, options) {
  return new Promise((resolve, reject) => {
    execFile(executable, args, { timeout: 5000, ...options }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { output: `${stdout}\n${stderr}` }));
      else resolve(stdout);
    });
  });
}
/**
 * Resolves to the sandbox profiles nono reports. A missing binary or a failing
 * subprocess yields an empty list: the caller decides whether that is fatal.
 */
export async function readSandboxProfiles({ executable, run = runNono }) {
  if (!executable) return [];
  try {
    return parseSandboxProfiles(await run(executable, ["profile", "list", "--silent"]));
  } catch {
    return [];
  }
}

/**
 * Whether the sandbox profile itself lets a session read and write `path`, as nono
 * resolves it for the environment `env` it is started with. False when nono cannot
 * say.
 */
export async function profileWrites({ executable, profile, path, env, run = runNono }) {
  const args = ["why", "-s", "--profile", profile, "--path", path];
  args.push("--op", "readwrite", "--json");
  try {
    const output = await run(executable, args, { env });
    return JSON.parse(output.slice(output.indexOf("{"))).status === "allowed";
  } catch {
    return false;
  }
}

// How `nono wrap` refuses a profile that limits the network through nono's own proxy
// (`network_profile`, `allow_domain`, `upstream_proxy`, …). Which settings count depends
// on nono's version: 0.84.0 refuses seven of its built-in profiles, 0.79.0 none of them.
const PROXY_MODE = /does not support proxy mode/;

/**
 * Whether `nono wrap`, the way AgentPier starts a session, refuses `profile` because it
 * needs nono's proxy. Asked by starting `true` under it: `--dry-run` of nono 0.79.0
 * accepts a profile that the start then refuses. Any other failure is left to the launch.
 */
export async function profileNeedsProxy({ executable, profile, env, run = runNono }) {
  const args = ["wrap", "-s", "--allow-cwd", "-p", profile, "--", "/usr/bin/true"];
  try {
    await run(executable, args, { env, cwd: os.tmpdir() });
    return false;
  } catch (error) {
    return PROXY_MODE.test(stripVTControlCharacters(error?.output ?? ""));
  }
}

/** Those of `profiles` that `nono wrap` refuses, asked in the server's environment. */
export async function refusedProfiles({ executable, profiles }) {
  const refused = await Promise.all(
    profiles.map((profile) => profileNeedsProxy({ executable, profile })),
  );
  return profiles.filter((_profile, index) => refused[index]);
}

// How a nono without the rules, or without the command that checks a profile, says so.
const NOT_SUPPORTED =
  /unknown field `unsafe_macos_seatbelt_rules`|unrecognized subcommand '?validate/;

/**
 * Whether nono can start with the profile `file`, the profile it extends included:
 * "accepted", "unsupported" (this nono does not know the rules in it), "silent" (no
 * answer in time, twice) or "refused" (any other answer, with nono's `output`).
 */
export async function profileSupport({
  executable,
  file,
  env,
  timeouts = CHECK_TIMEOUTS,
  run = runNono,
}) {
  for (const timeout of timeouts)
    try {
      await run(executable, ["profile", "validate", file], { env, timeout });
      return { answer: "accepted" };
    } catch (error) {
      if (error?.killed) continue;
      const output = stripVTControlCharacters(error?.output ?? "").trim();
      return NOT_SUPPORTED.test(output)
        ? { answer: "unsupported" }
        : { answer: "refused", output: output || error?.message || "" };
    }
  return { answer: "silent" };
}
