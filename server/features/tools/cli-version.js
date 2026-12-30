import fsp from "node:fs/promises";
import { hostUnpackEnvironment } from "../../lib/unpack-folder.js";
import path from "node:path";
import { spawn } from "node:child_process";
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { planToolUpdate } from "./tool-update.js";
import { cliDefinition, cliName, codingCliIds } from "../clis/catalog.js";
import { cliInstallMethod } from "./cli-install-method.js";
import { atLeast, isCliVersion } from "./cli-version-compare.js";

/**
 * The oldest release of each coding CLI that AgentPier starts sessions with. These
 * are the versions its launch flags, history parsers, model menus and update
 * commands were verified against (docs/cli-updates.md explains each one). A CLI
 * without an entry is never blocked. The table moves into the CLI definition
 * record's `minVersion`; this table is a view of those records.
 */
export const MINIMUM_CLI_VERSIONS = Object.freeze(
  Object.fromEntries(codingCliIds().map((id) => [id, cliDefinition(id).minVersion])),
);
const CLI_NAMES = Object.fromEntries(codingCliIds().map((id) => [id, cliName(id)]));
/**
 * The first release of a CLI that AgentPier works with at all (the definition
 * record's `unsupportedBelow`), or nothing for a CLI without one.
 */
const UNSUPPORTED_BELOW = Object.freeze(
  Object.fromEntries(
    codingCliIds()
      .map((id) => [id, cliDefinition(id).unsupportedBelow])
      .filter(([, version]) => version),
  ),
);

/** The first `major.minor.patch` in a CLI's `--version` output, or null. */
export function parseCliVersion(output) {
  if (typeof output !== "string") return null;
  return /(?<![\d.])(\d+\.\d+\.\d+)/.exec(output)?.[1] || null;
}
export { atLeast, isCliVersion };

/** The output, or null; throws when the binary may not run (no safe unpack folder). */
async function runVersion(command, args, { timeout }) {
  const unpack = hostUnpackEnvironment();
  return new Promise((resolve) => {
    let output = "",
      settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child;
    try {
      child = spawn(command, args, {
        stdio: ["ignore", "pipe", "ignore"],
        env: { PATH: process.env.PATH || "/usr/bin:/bin", ...unpack },
      });
    } catch {
      return resolve(null);
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(null);
    }, timeout);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.length > 32768) {
        child.kill("SIGKILL");
        finish(null);
      }
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code === 0 ? output : null));
  });
}

/**
 * Reads CLI versions with `--version` without blocking the event loop. A result,
 * also a failed one, is kept per resolved binary until its modification time or
 * size changes, so an update or a replaced symlink target is probed again while a
 * broken `--version` is not respawned on every poll. Concurrent reads share a run.
 * A binary that was not run at all (`run` threw) is tried again by the next read.
 */
export function createCliVersionProbe({ run = runVersion, timeout = 5000 } = {}) {
  const cache = new Map();
  const pending = new Map();
  async function identify(command) {
    if (typeof command !== "string" || !command) return null;
    try {
      const real = await fsp.realpath(command);
      const stat = await fsp.stat(real);
      return stat.isFile()
        ? { real, key: `${real}\0${stat.mtimeMs}\0${stat.size}` }
        : null;
    } catch {
      return null;
    }
  }
  function start(command, { real, key }, limit) {
    if (pending.has(key)) return pending.get(key);
    const job = Promise.resolve(run(command, ["--version"], { timeout: limit }))
      .then(
        (output) => ({ key, version: parseCliVersion(output) }),
        () => ({ key, version: null, refused: true }),
      )
      .then((result) => {
        cache.set(real, result);
        return result.version;
      })
      .finally(() => pending.delete(key));
    pending.set(key, job);
    return job;
  }
  /**
   * The version, probing when nothing is known for this binary. `refresh` runs
   * the probe again although a failure is cached, with its own `timeout`.
   */
  async function read(command, { refresh = false, timeout: limit = timeout } = {}) {
    const binary = await identify(command);
    if (!binary) return null;
    const known = cache.get(binary.real);
    if (
      known?.key === binary.key &&
      !known.refused &&
      !(refresh && known.version === null)
    )
      return known.version;
    return start(command, binary, limit);
  }
  /**
   * What is known without waiting: `{ settled, version }`. An unknown binary is
   * probed in the background, so a later call has its result.
   */
  async function peek(command) {
    const binary = await identify(command);
    if (!binary) return { settled: true, version: null };
    const known = cache.get(binary.real);
    const settled = known?.key === binary.key;
    if (settled && !known.refused) return { settled, version: known.version };
    start(command, binary, timeout);
    return { settled, version: null };
  }
  return { read, peek };
}
export const cliVersions = createCliVersionProbe();

/**
 * Version, minimum and state of one CLI: `ok`, `update-required`, `unsupported` (older
 * than the CLI works with at all, and not managed by AgentPier), `unknown`, or
 * `checking` while its first probe still runs.
 */
export function cliVersionStatus(
  tool,
  version,
  { checking = false, managed = true, unsupportedBelow = UNSUPPORTED_BELOW[tool] } = {},
) {
  const minimumVersion = MINIMUM_CLI_VERSIONS[tool] || null;
  const found = isCliVersion(version) ? version : null;
  return {
    version: found,
    minimumVersion,
    versionStatus: checking
      ? "checking"
      : !found
        ? "unknown"
        : !managed && unsupportedBelow && !atLeast(found, unsupportedBelow)
          ? "unsupported"
          : minimumVersion && !atLeast(found, minimumVersion)
            ? "update-required"
            : "ok",
  };
}

/**
 * Whether AgentPier can update this executable itself (native installation in the
 * server home or its own npm installation), so a launch may wait for that update.
 */
export function isManagedInstall(tool, command, { home, dataDir }) {
  try {
    planToolUpdate(tool, home, path.join(dataDir, "clis"), {
      installed: true,
      path: command,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Refuses a launch of a managed CLI older than its minimum. An external CLI below
 * its minimum and an unknown version only warn (the browser shows both from the
 * tool list): AgentPier cannot update them, so blocking would leave no way out.
 * A release older than the CLI works with at all is refused however it was installed,
 * and an installation AgentPier does not manage is told how to get a newer one.
 * `version` skips the probe when the caller already knows it.
 */
export async function requireCliVersion(
  tool,
  command,
  {
    probe = cliVersions,
    version,
    managed = true,
    unsupportedBelow = UNSUPPORTED_BELOW[tool],
  } = {},
) {
  const status = cliVersionStatus(
    tool,
    version !== undefined ? version : await probe.read(command),
    { managed, unsupportedBelow },
  );
  if (status.versionStatus === "unsupported") {
    const versionUnsupported = {
      tool,
      found: status.version,
      minimum: status.minimumVersion,
    };
    const { nativeInstaller, npmPackage } = cliDefinition(tool);
    const script = `curl -fsSL ${nativeInstaller.url} | bash`;
    const npm = `npm install -g ${npmPackage}`;
    throw Object.assign(
      problem(
        serverMessages.tools.cliVersionUnsupported(
          CLI_NAMES[tool] || tool,
          versionUnsupported.found,
          versionUnsupported.minimum,
          script,
          npm,
        ),
        409,
      ),
      { code: "CLI_VERSION_UNSUPPORTED", versionUnsupported },
    );
  }
  if (status.versionStatus === "update-required" && managed) {
    const updateRequired = {
      tool,
      found: status.version,
      required: status.minimumVersion,
    };
    throw Object.assign(
      problem(
        serverMessages.tools.cliUpdateRequired(
          CLI_NAMES[tool] || tool,
          updateRequired.found,
          updateRequired.required,
        ),
        409,
      ),
      { code: "CLI_UPDATE_REQUIRED", updateRequired },
    );
  }
  return status;
}

/**
 * The tool list entries with each coding CLI's version state and whether AgentPier
 * manages its installation; an installation it does not manage carries how it was
 * installed (`installMethod`: homebrew, npm or unknown) and, when known, the
 * `updateCommand` for it (cli-install-method.js). Without `wait` it never waits
 * for a probe: polled lists show `checking` until the background probe has finished.
 */
export async function withCliVersions(
  tools,
  {
    probe = cliVersions,
    wait = false,
    managed = () => false,
    method = cliInstallMethod,
  } = {},
) {
  return Promise.all(
    tools.map(async (tool) => {
      if (!tool.installed || !Object.hasOwn(MINIMUM_CLI_VERSIONS, tool.id)) return tool;
      const { settled, version } = wait
        ? { settled: true, version: await probe.read(tool.path) }
        : await probe.peek(tool.path);
      const managedInstall = managed(tool);
      const install = managedInstall ? null : method(tool.path);
      return {
        ...tool,
        ...cliVersionStatus(tool.id, version, {
          checking: !settled,
          managed: managedInstall,
        }),
        managedInstall,
        ...(install && { installMethod: install.method }),
        ...(install?.command && { updateCommand: install.command }),
      };
    }),
  );
}
