import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { folder, readJson, identifier } from "./files.js";
import { releaseVersion, releaseManifest } from "./release-archive.js";
import { restartService, checkHealth } from "./release-service.js";
import { problem } from "../../lib/storage.js";
import { requireDataCompatibility, requireTmuxNames } from "./release-schema.js";
import { compareReleaseVersions } from "./version.js";
import { detectOpenSsh, supportsSessionBind } from "../ssh/ssh-openssh-version.js";
import { temporaryPath } from "./service-unit.js";

export function switchRelease(root, version) {
  releaseVersion(version);
  const current = path.join(root, "current"),
    temporary = path.join(root, `.current-${randomUUID()}`);
  if (fs.existsSync(current) && !fs.lstatSync(current).isSymbolicLink())
    throw problem(serverMessages.releases.pointerNotOwned, 409);
  fs.symlinkSync(`releases/${version}`, temporary);
  try {
    fs.renameSync(temporary, current);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
/**
 * The `bin/agentpier` launcher: without arguments (or with `start` alone) it starts
 * the current release's server; every other argument list goes to the release's
 * command line (scripts/agentpier-cli.mjs), so `--help` never starts a server.
 */
export function launcherScript(dataDir) {
  const quotedData = `'${dataDir.replaceAll("'", "'\\''")}'`;
  return `#!/bin/sh
set -eu
SELF=$0
# ~/.local/bin/agentpier is an absolute link to this launcher.
if [ -L "$SELF" ]; then SELF=$(readlink -- "$SELF"); fi
ROOT=$(CDPATH= cd -- "$(dirname -- "$SELF")/.." && pwd)
export AGENTPIER_INSTALL_ROOT="$ROOT"
if [ -z "\${AGENTPIER_DATA_DIR:-}" ]; then AGENTPIER_DATA_DIR=${quotedData}; fi
export AGENTPIER_DATA_DIR
if [ "$#" = 0 ] || { [ "$#" = 1 ] && [ "$1" = start ]; }; then
  exec "$ROOT/current/bin/node" "$ROOT/current/server/index.js"
fi
CLI="$ROOT/current/scripts/agentpier-cli.mjs"
if [ ! -f "$CLI" ]; then
  echo 'This AgentPier release has no commands. Run agentpier without arguments to start it, or update AgentPier.' >&2
  exit 2
fi
exec "$ROOT/current/bin/node" "$CLI" "$@"
`;
}
export function installLauncher({ installRoot, dataDir }) {
  const root = folder(installRoot),
    bin = folder(path.join(root, "bin"));
  if (
    !path.isAbsolute(dataDir) ||
    fs.realpathSync(dataDir).startsWith(`${fs.realpathSync(root)}/releases/`)
  )
    throw problem(serverMessages.releases.stableDataRequired);
  const launcher = launcherScript(dataDir);
  const file = path.join(bin, "agentpier");
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink())
    throw problem(serverMessages.releases.launcherLinked);
  if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== launcher) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, launcher, { mode: 0o755, flag: "wx" });
      fs.renameSync(temporary, file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
  fs.chmodSync(file, 0o755);
  return file;
}
/**
 * Links ~/.local/bin/agentpier to `launcher` so that `agentpier` is a command. A
 * file there that is not a link to an AgentPier launcher stays untouched, and so does
 * a real home for a launcher in a temporary directory. Resolves
 * `{ link, linked, onPath }`; `onPath` says whether `env.PATH` has ~/.local/bin.
 */
export function linkLauncher({ launcher, home, env = process.env }) {
  const directory = path.join(home, ".local", "bin"),
    link = path.join(directory, "agentpier");
  const onPath = (env.PATH || "")
    .split(path.delimiter)
    .some((entry) => entry && path.resolve(entry) === directory);
  let linked = false;
  // A launcher in a temporary directory would leave a dangling link in a real home.
  if (temporaryPath(launcher, env) && !temporaryPath(home, env))
    return { link, linked, onPath };
  try {
    let existing = null;
    try {
      existing = fs.lstatSync(link);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (existing && !existing.isSymbolicLink()) return { link, linked, onPath };
    const target = existing ? fs.readlinkSync(link) : null;
    if (target === launcher) linked = true;
    // Only a link to another AgentPier launcher (bin/agentpier) is replaced.
    else if (target === null || /\/bin\/agentpier$/.test(target)) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o755 });
      const temporary = path.join(directory, `.agentpier-${randomUUID()}`);
      fs.symlinkSync(launcher, temporary);
      try {
        fs.renameSync(temporary, link);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
      linked = true;
    }
  } catch {
    // Without the link the launcher's absolute path still works.
  }
  return { link, linked, onPath };
}
/** Whether the release in `target` may become current: its data schema and tmux names. */
function requireTarget(target, dataDir) {
  const manifest = releaseManifest(readJson(path.join(target, "release.json")));
  requireDataCompatibility(manifest, dataDir);
  requireTmuxNames(manifest);
}
export async function activateRelease(
  input,
  { restart = restartService, health = checkHealth, openssh = detectOpenSsh } = {},
) {
  const root = fs.realpathSync(input.installRoot),
    dataDir = fs.realpathSync(input.dataDir);
  if (dataDir === root || dataDir.startsWith(`${root}/releases/`))
    throw problem(serverMessages.releases.activationDataRequired, 409);
  const receipt = input.stagedId
    ? readJson(
        path.join(dataDir, "operations/releases", `${identifier(input.stagedId)}.json`),
        null,
      )
    : { version: input.version };
  if (!receipt) throw problem(serverMessages.releases.stagedNotFound, 404);
  const version = releaseVersion(receipt.version),
    target = path.join(root, "releases", version);
  if (fs.realpathSync(target) !== target)
    throw problem(serverMessages.releases.directoryLinked);
  requireTarget(target, dataDir);
  const currentPath = path.join(root, "current");
  if (!fs.existsSync(currentPath) || !fs.lstatSync(currentPath).isSymbolicLink())
    throw problem(serverMessages.releases.initialReleaseRequired, 409);
  const previous = fs.readlinkSync(currentPath);
  if (!/^releases\/[^/]+$/.test(previous))
    throw problem(serverMessages.releases.pointerOutside, 409);
  const from = releaseVersion(previous.slice("releases/".length));
  const previousManifest = releaseManifest(
    readJson(path.join(root, previous, "release.json")),
  );
  if (from === version) throw problem(serverMessages.releases.alreadyActive, 409);
  // Coding sessions reach SSH hosts only through their SSH agent (OpenSSH 8.9+). An
  // update refuses before switching; a rollback to an older release never does.
  if (compareReleaseVersions(version, from) > 0 && !supportsSessionBind(await openssh()))
    throw problem(serverMessages.releases.opensshRequired, 409);
  const lock = path.join(dataDir, "operations/release-activation.lock");
  let fd;
  try {
    fd = fs.openSync(lock, "wx", 0o600);
  } catch {
    throw problem(serverMessages.releases.activationPending, 409);
  }
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, from, to: version }));
  try {
    // A cleanup may have finished between initial validation and lock acquisition.
    if (fs.realpathSync(target) !== target)
      throw problem(serverMessages.releases.directoryLinked);
    requireTarget(target, dataDir);
    switchRelease(root, version);
    try {
      await restart({ installRoot: root, dataDir });
      if (
        !(await health({
          port: input.port || 4380,
          version,
          previousInstanceId: input.previousInstanceId,
        }))
      )
        throw problem(serverMessages.releases.healthFailed, 503);
    } catch {
      try {
        requireDataCompatibility(previousManifest, dataDir);
      } catch {
        throw Object.assign(problem(serverMessages.releases.healthFailedSchema, 503), {
          result: {
            from,
            to: version,
            activated: false,
            rolledBack: false,
            recovered: false,
          },
        });
      }
      switchRelease(root, from);
      let recovered = false;
      try {
        await restart({ installRoot: root, dataDir });
        recovered = await health({ port: input.port || 4380, version: from });
      } catch {}
      throw Object.assign(
        problem(
          recovered
            ? serverMessages.releases.healthFailedRestored
            : serverMessages.releases.healthFailedRecovery,
          503,
        ),
        { result: { from, to: version, activated: false, rolledBack: true, recovered } },
      );
    }
    return { from, to: version, activated: true, rolledBack: false };
  } finally {
    fs.closeSync(fd);
    fs.rmSync(lock, { force: true });
  }
}
