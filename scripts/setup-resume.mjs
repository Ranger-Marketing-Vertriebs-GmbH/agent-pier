import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { gunzipSync } from "node:zlib";
import { Releases, download } from "../server/features/operations/releases.js";
import {
  releaseManifest,
  releaseVersion,
  RELEASE_LIMIT,
} from "../server/features/operations/release-archive.js";
import { digest, folder, readFile, atomic } from "../server/features/operations/files.js";
import {
  installLauncher,
  linkLauncher,
  switchRelease,
} from "../server/features/operations/release-activation.js";
import { checkHealth } from "../server/features/operations/release-service.js";
import { ensureDependencies } from "./install-dependencies.mjs";
import { runService } from "./service.mjs";
import { prepareLinuxService, userManagerReachable } from "./linux-linger.mjs";
import { savePort, savedPort, settlePort } from "./setup-port.mjs";
import {
  inspectSetup,
  acquireSetupLock,
  writeReceipt,
  verifyRelease,
  cleanupSetupTransients,
} from "./setup-state.mjs";
import { inspectSetupService } from "./setup-service.mjs";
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
import { proxyEnvironment, proxyVariables } from "../server/lib/proxy-environment.js";
const proxyKeys = [...proxyVariables, "NODE_USE_ENV_PROXY"];
const withoutProxy = (env = {}) =>
  Object.fromEntries(Object.entries(env).filter(([key]) => !proxyKeys.includes(key)));
const sameEntries = (a, b) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([key, value]) => b[key] === value);
const officialChannel =
  "https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier/releases/latest/download/";
function channelBase(channel) {
  const url = new URL(channel.endsWith("/") ? channel : `${channel}/`);
  if (url.protocol !== "https:" || url.username || url.password)
    throw Error("Setup channels require HTTPS without credentials.");
  return url.href;
}
async function selectTarget(archive, channel, fetchImpl) {
  if (archive) {
    const bytes = readFile(archive, RELEASE_LIMIT);
    if (bytes.length > RELEASE_LIMIT) throw Error("Release archive exceeds its limit.");
    const manifest = releaseManifest(
      JSON.parse(gunzipSync(bytes, { maxOutputLength: RELEASE_LIMIT })).manifest,
    );
    return { version: manifest.version, sha256: digest(bytes), bytes };
  }
  const manifest = JSON.parse(
    await download(new URL("latest.json", channel).href, fetchImpl, 1024 * 1024, {
      retries: 1,
    }),
  );
  releaseVersion(manifest.version);
  const artifact = manifest.artifacts?.[`${process.platform}-${process.arch}`];
  if (
    manifest.schemaVersion !== 1 ||
    !artifact ||
    !/^[A-Za-z0-9._-]+\.aprelease$/.test(artifact.file) ||
    !/^[a-f0-9]{64}$/.test(artifact.sha256)
  )
    throw Error("Release artifact is missing or incompatible.");
  const base =
    channel === officialChannel
      ? new URL(`../../download/v${manifest.version}/`, channel).href
      : channel;
  return {
    version: manifest.version,
    sha256: artifact.sha256,
    url: new URL(artifact.file, base).href,
  };
}
export async function resumeSetup(
  options,
  {
    run,
    serviceRunner = runService,
    linger = prepareLinuxService,
    userManager = userManagerReachable,
    ports = {},
    health = checkHealth,
    inspectService = inspectSetupService,
    releaseOptions = {},
    env = process.env,
    platform = process.platform,
    home = os.homedir(),
    afterPhase = async () => {},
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
  let inspected = inspectSetup(options);
  if (inspected.state === "conflict")
    throw Error(
      `Setup conflict: ${inspected.reason} Inspect --install-root and --data-dir.`,
    );
  const { installRoot, dataDir } = inspected;
  // Checks that need neither sudo nor the user manager come first: a missing
  // dependency or a taken port fails before lingering is touched.
  const dependencies = await ensureDependencies({
    install: options.installDependencies !== false,
    platform,
    run,
    env,
    // The emulator's system libraries, only where Android devices are wanted.
    optional: {
      androidDevices:
        options.withAndroidDevices === true ||
        androidDevicesWanted({ dataDir, platform }),
    },
  });
  // A rerun finds its own running AgentPier on the port; the service inspection
  // below decides whether it is this installation's.
  const port = options.service
    ? await settlePort({
        requested: options.port,
        dataDir,
        ownAgentPier: "keep",
        ...ports,
      })
    : (options.port ?? savedPort(dataDir));
  const serviceInput = { installRoot, dataDir, platform, home, env, port };
  // Lingering starts the user manager the service inspection and unit need. When the
  // manager runs already, the inspection comes first, so a conflict leaves lingering
  // as it was.
  const linux = options.service && platform === "linux";
  const managerRunning = linux && (await userManager({ env }));
  let lingerResult = linux && !managerRunning ? await linger({ run, env }) : null;
  if (options.service) {
    const before = await inspectService(serviceInput);
    if (
      before.state === "conflict" ||
      (before.listener && before.state !== "matching") ||
      (inspected.state === "fresh" && before.state !== "missing")
    )
      throw Error(
        `Setup conflict: inspect the configured service paths and listener on port ${port}.`,
      );
  }
  if (managerRunning) lingerResult = await linger({ run, env });
  // Recheck after asynchronous inspection, before claiming the installation.
  inspected = inspectSetup({ installRoot, dataDir });
  if (inspected.state === "conflict") throw Error(`Setup conflict: ${inspected.reason}`);
  let channel = channelBase(
    inspected.receipt?.channel ||
      options.channel ||
      env.AGENTPIER_RELEASE_CHANNEL ||
      officialChannel,
  );
  let initialChannel = channelBase(
    inspected.receipt?.initialChannel || options.initialChannel || channel,
  );
  const fetchImpl = releaseOptions.fetchImpl || fetch;
  const target = inspected.receipt
    ? null
    : await selectTarget(options.archive, initialChannel, fetchImpl);
  // Target lookup may await the network. Another setup can finish while it runs.
  inspected = inspectSetup({ installRoot, dataDir });
  if (inspected.state === "conflict") throw Error(`Setup conflict: ${inspected.reason}`);
  channel = inspected.receipt?.channel || channel;
  initialChannel = inspected.receipt?.initialChannel || initialChannel;
  if (!fs.existsSync(installRoot))
    fs.mkdirSync(installRoot, { recursive: true, mode: 0o700 });
  const preparedReceipt = target
    ? {
        schema: 1,
        installRoot,
        dataDir,
        initialVersion: target.version,
        initialChannel,
        channel,
        phase: "prepared",
        target: { sha256: target.sha256, ...(target.url ? { url: target.url } : {}) },
      }
    : null;
  const unlock = acquireSetupLock(installRoot, inspected, preparedReceipt);
  try {
    // Only the state observed while owning the setup lock may drive writes.
    // The preflight snapshot can have become stale even between synchronous calls.
    inspected = inspectSetup({ installRoot, dataDir });
    if (inspected.state === "conflict")
      throw Error(`Setup conflict: ${inspected.reason}`);
    let receipt = inspected.receipt;
    channel = receipt.channel;
    initialChannel = receipt.initialChannel;
    cleanupSetupTransients(inspected);
    const cachedArchive = path.join(installRoot, ".setup-target.aprelease");
    if (!inspected.receiptPersisted) {
      writeReceipt(installRoot, receipt);
      if (target?.bytes && digest(target.bytes) === receipt.target.sha256)
        atomic(cachedArchive, target.bytes);
      await afterPhase("prepared");
    }
    folder(dataDir);
    savePort(dataDir, port);
    const advance = async (phase) => {
      receipt = { ...receipt, phase };
      writeReceipt(installRoot, receipt);
      await afterPhase(phase);
    };
    let version = inspected.activeVersion;
    let launcher = path.join(installRoot, "bin/agentpier");
    if (!version) {
      version = receipt.initialVersion;
      const destination = path.join(installRoot, "releases", version);
      if (fs.existsSync(destination)) verifyRelease(installRoot, dataDir, version);
      else {
        let bytes;
        if (fs.existsSync(cachedArchive)) bytes = readFile(cachedArchive, RELEASE_LIMIT);
        else if (receipt.target.url)
          bytes = await download(receipt.target.url, fetchImpl, RELEASE_LIMIT);
        else if (options.archive) bytes = readFile(options.archive, RELEASE_LIMIT);
        else
          throw Error(
            "Original setup archive is unavailable. Retry with the original archive.",
          );
        if (digest(bytes) !== receipt.target.sha256)
          throw Error("Original setup archive checksum mismatch.");
        atomic(cachedArchive, bytes);
        await new Releases({ dataDir, installRoot, channel, ...releaseOptions }).stage({
          archive: cachedArchive,
          version,
        });
      }
      await advance("staged");
      launcher = installLauncher({ installRoot, dataDir });
      switchRelease(installRoot, version);
      await advance("selected");
    }
    // A rerun brings the launcher of an existing installation up to this release.
    if (fs.existsSync(launcher)) launcher = installLauncher({ installRoot, dataDir });
    // `agentpier` as a command: ~/.local/bin is on PATH in most login shells.
    const command = { launcher, ...linkLauncher({ launcher, home, env }) };
    // Before the service starts, so its first start finds the runtime in place.
    const assistants = await provisionInstallerRuntime(
      { dataDir, enable: options.withAssistants === true },
      { assistantRuntime },
    );
    const toolchainResult = await toolchains({ dataDir });
    // Installs the managed agent browser on request and keeps an installed one current.
    const browserResult = await agentBrowser({
      dataDir,
      enable: options.withAgentBrowser === true,
    });
    // Ghidra and the JDK now; REA Core and its server row at the next server start.
    const reaResult = await rea({ dataDir, enable: options.withRea === true });
    // Craft Anything is requested now; the server installs it at its next start.
    const craftResult = await craftAnything({
      dataDir,
      enable: options.withCraftAnything === true,
    });
    // Keeps an installed GitHub MCP server for agents at the pinned version.
    const githubMcpResult = await githubMcp({ dataDir });
    // The pinned Hermes Agent runtime on request, or when Hermes is already enabled.
    const hermesResult = await hermes({ dataDir, enable: options.withHermes === true });
    // Android devices are requested now; the server downloads them at its next start.
    const devicesResult = await androidDevices({
      dataDir,
      enable: options.withAndroidDevices === true,
      platform,
    });
    if (options.service) {
      let serviceState = await inspectService(serviceInput);
      if (
        serviceState.state === "conflict" ||
        (serviceState.listener && serviceState.state !== "matching")
      )
        throw Error(
          `Setup conflict: service or port ${port} changed during installation.`,
        );
      // A rerun with proxy settings updates the service; a rerun without any keeps
      // the ones the service already has.
      const wanted = proxyEnvironment(dependencies.env || env);
      const proxy = Object.keys(wanted).length ? wanted : serviceState.proxy || {};
      const proxyCurrent = sameEntries(proxy, serviceState.proxy || {});
      const alreadyHealthy =
        serviceState.state === "matching" &&
        serviceState.listener &&
        proxyCurrent &&
        (await health({ port, version }));
      if (!alreadyHealthy) {
        await serviceRunner({
          action: "install",
          platform,
          home,
          env: {
            ...withoutProxy(dependencies.env),
            ...proxy,
            AGENTPIER_INSTALL_ROOT: installRoot,
            AGENTPIER_DATA_DIR: dataDir,
            AGENTPIER_RELEASE_CHANNEL: serviceState.channel || channel,
          },
          config: { dataDir, port },
        });
        await advance("service");
        const healthy = await health({ port, version });
        serviceState = await inspectService(serviceInput);
        if (serviceState.state !== "matching" || !serviceState.listener || !healthy)
          throw Error(
            "Initial service health check failed. Inspect the service logs and listener configuration; installed release and data were preserved.",
          );
      }
      await advance("healthy");
    }
    return {
      version,
      installRoot,
      dataDir,
      launcher,
      command,
      installedDependencies: dependencies.installed,
      serviceInstalled: Boolean(options.service),
      port,
      ...(options.service ? { url: `http://127.0.0.1:${port}` } : {}),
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
  } finally {
    unlock();
  }
}
