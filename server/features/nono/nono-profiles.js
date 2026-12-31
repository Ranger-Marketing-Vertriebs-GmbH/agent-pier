import { execFile } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { atLeast } from "../tools/cli-version-compare.js";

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
 * Resolves to the sandbox profiles nono reports, or to null when it did not answer in
 * time. A missing binary or a failing subprocess yields an empty list: the caller
 * decides whether that is fatal.
 */
export async function sandboxProfilesInTime({
  executable,
  timeouts = CHECK_TIMEOUTS,
  run = runNono,
}) {
  if (!executable) return [];
  const args = ["profile", "list", "--silent"];
  for (const timeout of timeouts)
    try {
      return parseSandboxProfiles(await run(executable, args, { timeout }));
    } catch (error) {
      if (!error?.killed) return [];
    }
  return null;
}
/** The same for a caller that shows the list: one short try, and no answer is no list. */
export const readSandboxProfiles = async (options) =>
  (await sandboxProfilesInTime({ timeouts: CHECK_TIMEOUTS.slice(0, 1), ...options })) ??
  [];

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

// `nono wrap`, which starts a session, has no network proxy. From this version on it refuses
// a profile that needs one; before, it started such a profile without the setting, and
// refused only `upstream_proxy`. Measured with every release from 0.79.0 to 0.84.0.
const PROXY_REFUSED_FROM = "0.83.0";
const isSet = (value) => (Array.isArray(value) ? value.length > 0 : value != null);

/** The version `nono --version` names, or null when it cannot be read. */
async function nonoVersion({ executable, env, timeout, run = runNono }) {
  const output = await run(executable, ["--version"], { env, timeout });
  return /\bnono v?(\d+\.\d+\.\d+)/.exec(output)?.[1] ?? null;
}

/**
 * Whether `nono wrap` refuses `profile` because it needs nono's proxy, and for which
 * `settings` of its `network`: "refused", "starts", "silent" (no answer in time) or
 * "unknown" (nono could not show it: the launch then says what is wrong).
 *
 * Read from the resolved profile, never asked by starting something under it: that would
 * fetch the credentials the profile names (1Password, keychain). nono does not show
 * `deny_domain` and `custom_credentials`, which it refuses as well (docs/sandbox.md).
 */
export async function profileProxy({
  executable,
  profile,
  env,
  timeouts = CHECK_TIMEOUTS,
  run = runNono,
  version = (timeout) => nonoVersion({ executable, env, timeout, run }),
}) {
  const args = ["profile", "show", profile, "--json", "--silent"];
  for (const timeout of timeouts)
    try {
      const found = await version(timeout);
      const output = await run(executable, args, { env, timeout });
      const { network = {} } = JSON.parse(output.slice(output.indexOf("{")));
      const settings = [
        ...(atLeast(found, PROXY_REFUSED_FROM)
          ? ["network_profile", "allow_domain", "credentials"]
          : []),
        "upstream_proxy",
      ].filter((name) => isSet(network[name]));
      return { answer: settings.length ? "refused" : "starts", settings };
    } catch (error) {
      if (!error?.killed) return { answer: "unknown", settings: [] };
    }
  return { answer: "silent", settings: [] };
}

/** Those of `profiles` that `nono wrap` refuses, read in the server's environment. */
export async function refusedProfiles({ executable, profiles, run = runNono }) {
  if (!profiles.length) return [];
  const timeouts = CHECK_TIMEOUTS.slice(0, 1);
  const found = await nonoVersion({ executable, run }).catch(() => null);
  const read = await Promise.all(
    profiles.map((profile) =>
      profileProxy({ executable, profile, run, timeouts, version: () => found }),
    ),
  );
  return profiles.filter((_profile, index) => read[index].answer === "refused");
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
