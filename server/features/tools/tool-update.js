import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { stripVTControlCharacters } from "node:util";
import { problem } from "../../lib/storage.js";
import { cliDefinition, codingCliIds } from "../clis/catalog.js";
import { prepareData } from "../clis/opencode/data-copy.js";
import { atLeast } from "./cli-version-compare.js";
import {
  nativeDestination,
  nativeInstallers,
  installNative,
} from "./native-installer.js";

/**
 * The arguments that make a CLI update itself in place. `null` means the CLI has
 * no such subcommand and its official installer is the update path too: the
 * update re-runs that installer, which resolves the latest release again.
 */
export const updateCommands = {
  ...Object.fromEntries(
    codingCliIds().map((id) => [id, [...cliDefinition(id).updateArgs]]),
  ),
  nono: null,
};
// CLIs whose update must prepare the data it runs on (driver `prepareData`).
const dataGuards = { opencode: prepareData };
async function tooOldToUpdate(tool, binary, versions) {
  const floor = codingCliIds().includes(tool) && cliDefinition(tool).unsupportedBelow;
  if (!floor) return false;
  const found = await versions.read(binary);
  return Boolean(found) && !atLeast(found, floor);
}
const unmanaged = () => problem(serverMessages.tools.nativeUpdateRequired, 409);

export function planToolUpdate(tool, home, root, detected) {
  if (!Object.hasOwn(nativeInstallers, tool) || !detected?.installed) throw unmanaged();
  const binary = path.join(nativeDestination(home, tool), tool);
  const real = fs.realpathSync(detected.path);
  let nativeReal;
  try {
    nativeReal = fs.realpathSync(binary);
  } catch {}
  if (nativeReal && !nativeReal.startsWith(fs.realpathSync(home) + path.sep))
    throw unmanaged();
  if (nativeReal === real)
    return { binary, migrate: false, install: !updateCommands[tool] };
  const activation = path.join(root, tool);
  if (path.resolve(detected.path) !== path.join(activation, "bin", tool))
    throw unmanaged();
  if (!fs.lstatSync(activation).isSymbolicLink()) throw unmanaged();
  const previous = fs.readlinkSync(activation);
  const packages = fs.realpathSync(path.join(root, ".packages"));
  if (!real.startsWith(packages + path.sep)) throw unmanaged();
  // Existing native destinations must be executable, never overwritten as arbitrary files.
  if (nativeReal) fs.accessSync(binary, fs.constants.X_OK);
  else {
    try {
      fs.lstatSync(binary);
      throw unmanaged();
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return { binary, migrate: true, activation, previous, install: !nativeReal };
}

export async function updateTool({
  tool,
  plan,
  home,
  root,
  work,
  env,
  signal,
  timeout,
  fetchImpl,
  run,
  // Reads the binary's version for its data guard (cli-version.js imports this module).
  versions,
}) {
  const nativeEnv = {
    ...env,
    HOME: home,
    PATH: `${path.dirname(plan.binary)}${path.delimiter}${env.PATH}`,
  };
  delete nativeEnv.DISABLE_AUTOUPDATER;
  delete nativeEnv.OPENCODE_DISABLE_AUTOUPDATE;
  let version;
  // A release the CLI cannot update from is replaced by rerunning its installer.
  if (plan.install || (await tooOldToUpdate(tool, plan.binary, versions))) {
    version = await installNative({
      tool,
      home,
      work,
      env: nativeEnv,
      signal,
      timeout,
      fetchImpl,
      run,
    });
  } else {
    // An update runs the installed CLI on the owner's own data, without an account.
    await dataGuards[tool]?.(nativeEnv, plan.binary, { home, versions, explicit: true });
    await run(plan.binary, updateCommands[tool], nativeEnv, work, signal, timeout);
    version = stripVTControlCharacters(
      await run(plan.binary, ["--version"], nativeEnv, work, signal, 15000),
    ).trim();
    if (!/\b\d+\.\d+(?:\.\d+)?\b/.test(version) || version.length > 512)
      throw problem(serverMessages.tools.installedVersionCheckFailed, 409);
    version = version.split("\n")[0];
  }
  if (signal.aborted) throw problem(serverMessages.tools.installationAborted, 409);
  if (plan.migrate) {
    // Keep the old npm payload: running CLI processes may still load files from it.
    // Only switch the owned activation after successful native installation/verification.
    const alias = await fsp.mkdtemp(path.join(root, `.native-${tool}-`));
    const link = path.join(work, "activation");
    let published = false;
    try {
      await fsp.mkdir(path.join(alias, "bin"));
      await fsp.symlink(plan.binary, path.join(alias, "bin", tool));
      await fsp.symlink(path.relative(root, alias), link);
      if ((await fsp.readlink(plan.activation)) !== plan.previous)
        throw problem(serverMessages.tools.installationChanged, 409);
      await fsp.rename(link, plan.activation);
      published = true;
    } finally {
      if (!published) await fsp.rm(alias, { recursive: true, force: true });
    }
  }
  return version;
}
