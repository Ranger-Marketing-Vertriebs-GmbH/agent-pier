import { isMainModule } from "../server/lib/is-main-module.js";
import { scriptText } from "../server/lib/i18n/scripts.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Releases } from "../server/features/operations/releases.js";
import { folder } from "../server/features/operations/files.js";
import {
  installLauncher,
  linkLauncher,
  switchRelease,
} from "../server/features/operations/release-activation.js";
import { checkHealth } from "../server/features/operations/release-service.js";
import { restartInstalledService, runService } from "./service.mjs";
import { resumeSetup } from "./setup-resume.mjs";
export { ensureDependencies } from "./install-dependencies.mjs";
import { ensureDependencies } from "./install-dependencies.mjs";
import { provisionInstallerRuntime } from "../server/features/assistants/runtimes/openclaw/runtime-provisioning.js";
import { provisionInstallerToolchains } from "../server/features/mcp-packages/toolchain-provisioning.js";
import { provisionAgentBrowser } from "../server/features/tools/chromium-provisioning.js";
import { provisionRea } from "../server/features/tools/rea-provisioning.js";
import { provisionCraftAnything } from "../server/features/tools/craft-provisioning.js";
import {
  androidDevicesWanted,
  provisionAndroidDevices,
} from "../server/features/devices/device-provisioning.js";
import { provisionInstallerHermes } from "../server/features/assistants/runtimes/hermes/hermes-provisioning.js";
import { provisionGithubMcp } from "../server/features/tools/github-mcp-installer.js";
import { firstInstallation, offerVaultSetup } from "./vault-offer.mjs";
import { linuxClosingNotes, prepareLinuxService } from "./linux-linger.mjs";
import {
  ensureLoginPath,
  loginPathNotes,
} from "../server/features/operations/login-path.js";
import { savePort, savedPort, settlePort, validPort } from "./setup-port.mjs";
export async function installRelease(options, dependencies = {}) {
  if (options.resume) return resumeSetup(options, dependencies);
  return installInitialRelease(options, dependencies);
}
async function installInitialRelease(
  {
    archive,
    installRoot,
    dataDir,
    channel,
    initialChannel,
    installDependencies = true,
    service = false,
    withAssistants = false,
    withAgentBrowser = false,
    withRea = false,
    withCraftAnything = false,
    withHermes = false,
    withAndroidDevices = false,
    port: requestedPort,
  },
  {
    run,
    serviceRunner = runService,
    linger = prepareLinuxService,
    ports = {},
    health = checkHealth,
    releaseOptions = {},
    env = process.env,
    platform = process.platform,
    home = os.homedir(),
    assistantRuntime,
    toolchains = provisionInstallerToolchains,
    agentBrowser = provisionAgentBrowser,
    rea = provisionRea,
    craftAnything = provisionCraftAnything,
    githubMcp = provisionGithubMcp,
    hermes = provisionInstallerHermes,
    androidDevices = provisionAndroidDevices,
  } = {},
) {
  if (
    !installRoot ||
    !dataDir ||
    !path.isAbsolute(installRoot) ||
    !path.isAbsolute(dataDir)
  )
    throw Error("Absolute --install-root and --data-dir paths are required.");
  if (fs.existsSync(path.join(installRoot, "current")))
    throw Error("Versioned installation already exists. Use release-activate instead.");
  const dependencies = await ensureDependencies({
    install: installDependencies,
    platform,
    run,
    env,
    // The emulator's system libraries, only where Android devices are wanted.
    optional: {
      androidDevices: withAndroidDevices || androidDevicesWanted({ dataDir, platform }),
    },
  });
  // The port is settled before anything is staged; lingering waits until the service.
  const port = service
    ? await settlePort({ requested: requestedPort, dataDir, ...ports })
    : (requestedPort ?? savedPort(dataDir));
  dataDir = folder(dataDir);
  savePort(dataDir, port);
  const releases = new Releases({
    dataDir,
    installRoot,
    channel: initialChannel || channel,
    ...releaseOptions,
  });
  const staged = archive
    ? await releases.stage({ archive })
    : await releases.stage({ version: (await releases.check()).version });
  const launcher = installLauncher({ installRoot, dataDir });
  const command = { launcher, ...linkLauncher({ launcher, home, env }) };
  switchRelease(installRoot, staged.version);
  const assistants = await provisionInstallerRuntime(
    { dataDir, enable: withAssistants },
    { assistantRuntime },
  );
  const toolchainResult = await toolchains({ dataDir });
  const browserResult = await agentBrowser({ dataDir, enable: withAgentBrowser });
  // Ghidra and the JDK now; REA Core and its server row at the next server start.
  const reaResult = await rea({ dataDir, enable: withRea });
  // Craft Anything is requested now; the server installs it at its next start.
  const craftResult = await craftAnything({ dataDir, enable: withCraftAnything });
  // Keeps an installed GitHub MCP server for agents at the pinned version.
  const githubMcpResult = await githubMcp({ dataDir });
  // The pinned Hermes Agent runtime on request, or when Hermes is already enabled.
  const hermesResult = await hermes({ dataDir, enable: withHermes });
  // Android devices are requested now; the server downloads them at its next start.
  const devicesResult = await androidDevices({
    dataDir,
    enable: withAndroidDevices,
    platform,
  });
  const configuredEnv = {
    ...dependencies.env,
    AGENTPIER_INSTALL_ROOT: installRoot,
    AGENTPIER_DATA_DIR: dataDir,
    ...(channel ? { AGENTPIER_RELEASE_CHANNEL: channel } : {}),
  };
  // Lingering starts the user manager that the service unit needs.
  const lingerResult =
    service && platform === "linux" ? await linger({ run, env }) : null;
  if (service) {
    await serviceRunner({
      action: "install",
      platform,
      home,
      env: configuredEnv,
      config: { dataDir, port },
    });
    if (!(await health({ port, version: staged.version })))
      throw Error(
        "Initial service health check failed. Inspect the service logs and listener configuration; installed release and data were preserved.",
      );
  }
  return {
    version: staged.version,
    installRoot,
    dataDir,
    launcher,
    command,
    installedDependencies: dependencies.installed,
    serviceInstalled: service,
    port,
    ...(lingerResult ? { linger: lingerResult } : {}),
    ...(assistants ? { assistantRuntime: assistants } : {}),
    toolchains: toolchainResult,
    ...(browserResult ? { agentBrowser: browserResult } : {}),
    ...(reaResult ? { rea: reaResult } : {}),
    ...(craftResult?.requested || craftResult?.installed
      ? { craftAnything: craftResult }
      : {}),
    ...(githubMcpResult ? { githubMcp: githubMcpResult } : {}),
    ...(hermesResult ? { hermesRuntime: hermesResult } : {}),
    ...(devicesResult ? { androidDevices: devicesResult } : {}),
  };
}
function installerOptions(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (
      [
        "--service",
        "--resume",
        "--install-dependencies",
        "--skip-dependencies",
        "--dependencies-only",
        "--with-assistants",
        "--with-agent-browser",
        "--with-rea",
        "--with-craft-anything",
        "--with-hermes",
        "--with-android-devices",
        "--no-path-change",
      ].includes(key)
    )
      options[key] = true;
    else if (
      [
        "--archive",
        "--install-root",
        "--data-dir",
        "--channel",
        "--initial-channel",
        "--port",
      ].includes(key) &&
      args[i + 1] &&
      !args[i + 1].startsWith("--")
    )
      options[key] = args[++i];
    else throw Error("Invalid installer option.");
  }
  return options;
}
export async function runInstaller(args, dependencies = {}) {
  const options = installerOptions(args);
  if (options["--port"] !== undefined && !validPort(options["--port"]))
    throw Error("--port requires a port number from 1024 to 65535.");
  if (
    options["--skip-dependencies"] &&
    (options["--install-dependencies"] || options["--dependencies-only"])
  )
    throw Error(
      "--skip-dependencies cannot be combined with dependency installation options.",
    );
  if (options["--dependencies-only"]) {
    if (
      Object.keys(options).some(
        (key) =>
          !["--dependencies-only", "--install-dependencies", "--no-path-change"].includes(
            key,
          ),
      )
    )
      throw Error(
        "--dependencies-only cannot be combined with release or service options.",
      );
    const result = await ensureDependencies(dependencies);
    return { installedDependencies: result.installed };
  }
  return installRelease(
    {
      archive: options["--archive"],
      installRoot: options["--install-root"],
      dataDir: options["--data-dir"],
      channel: options["--channel"],
      initialChannel: options["--initial-channel"],
      resume: options["--resume"] === true,
      service: options["--service"] === true,
      installDependencies: options["--skip-dependencies"] !== true,
      withAssistants: options["--with-assistants"] === true,
      withAgentBrowser: options["--with-agent-browser"] === true,
      withRea: options["--with-rea"] === true,
      withCraftAnything: options["--with-craft-anything"] === true,
      withHermes: options["--with-hermes"] === true,
      withAndroidDevices: options["--with-android-devices"] === true,
      ...(options["--port"] ? { port: validPort(options["--port"]) } : {}),
    },
    dependencies,
  );
}
/**
 * The installer's command line: prints the result as JSON on stdout and resolves with
 * the exit status. After a first installation it offers the key vault setup on the
 * terminal; the offer changes neither the output nor the status. A Linux installation
 * with service ends with human closing notes on stderr.
 */
export async function installerMain(
  args,
  {
    install = runInstaller,
    offer = offerVaultSetup,
    restartService = restartInstalledService,
    print = (text) => console.log(text),
    printError = (text) => console.error(text),
    platform = process.platform,
    env = process.env,
    home = os.homedir(),
    loginPath = ensureLoginPath,
  } = {},
) {
  let result;
  let fresh = false;
  let pathChange = true;
  try {
    const options = installerOptions(args);
    pathChange = options["--no-path-change"] !== true;
    fresh =
      !options["--dependencies-only"] &&
      firstInstallation({
        installRoot: options["--install-root"],
        dataDir: options["--data-dir"],
      });
    result = await install(args);
  } catch (error) {
    printError(scriptText(error.message, env));
    return 1;
  }
  print(JSON.stringify(result, null, 2));
  if (fresh)
    try {
      const vault = await offer({
        installRoot: result.installRoot,
        dataDir: result.dataDir,
        fresh,
      });
      // The running service only picks up a newly enrolled vault after a restart.
      if (vault === "installed" && result.serviceInstalled)
        try {
          await restartService({ platform });
          printError("AgentPier was restarted and now uses the key vault.");
        } catch {
          printError("Restart AgentPier so it uses the key vault.");
        }
    } catch {
      // The installation is complete; the vault can be set up later.
    }
  if (platform === "linux")
    for (const line of linuxClosingNotes(result, env)) printError(line);
  let login = null;
  // A link this shell cannot reach yet: put ~/.local/bin on the login shell's PATH
  // (unless --no-path-change), or say exactly how to.
  if (result?.command?.linked && !result.command.onPath)
    try {
      login = loginPath({ home, env, change: pathChange });
    } catch {
      login = { state: "unknown" };
    }
  for (const line of commandNotes(result, login)) printError(line);
  return 0;
}
/**
 * How to reach the `agentpier` commands after an installation, for stderr. `login`
 * is the `ensureLoginPath` result for a link that is not on this shell's PATH.
 */
export function commandNotes(result, login = null) {
  const command = result?.command;
  if (!command?.launcher) return [];
  if (command.linked && command.onPath)
    return ["AgentPier commands such as agentpier tailscale: run agentpier --help."];
  if (command.linked) return loginPathNotes(login, command.link);
  return [`AgentPier commands such as tailscale: run ${command.launcher} --help.`];
}
if (isMainModule(import.meta.url))
  process.exitCode = await installerMain(process.argv.slice(2));
