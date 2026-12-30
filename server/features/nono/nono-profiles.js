import { execFile } from "node:child_process";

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
function runNono(executable, args, options) {
  return new Promise((resolve, reject) => {
    execFile(executable, args, { ...options, timeout: 5000 }, (error, stdout, stderr) => {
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

// How a nono without the rules, or without the command that checks a profile, says so.
const NOT_SUPPORTED =
  /unknown field `unsafe_macos_seatbelt_rules`|unrecognized subcommand '?validate/;

/**
 * Whether nono can start with the profile `file`, the profile it extends included:
 * "accepted", "unsupported" (this nono does not know the rules in it) or "failed" (any
 * other answer, or none in time), which says nothing about the profile.
 */
export async function profileSupport({ executable, file, env, run = runNono }) {
  try {
    await run(executable, ["profile", "validate", file], { env });
    return "accepted";
  } catch (error) {
    return NOT_SUPPORTED.test(error?.output ?? "") ? "unsupported" : "failed";
  }
}
