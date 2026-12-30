import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { managedCliInstallation, toolBinDirectories } from "../tools/tool-paths.js";
import { randomUUID } from "node:crypto";
import { connectionProfile } from "../providers/connection-profile.js";
import { ProviderCatalog } from "../providers/provider-catalog.js";
import { validateProviderSelection } from "../providers/provider-definitions.js";
import { resolveEndpointTarget } from "../providers/endpoint-address.js";
import { resolveRoute, routeBaseUrl } from "../providers/endpoint-routing.js";
import { providerEnvironment } from "../providers/provider-environment.js";
import { launchTarget } from "../providers/launch-description.js";
import { prepareProviderLaunch } from "../providers/provider-launch.js";
import { vaultLaunchInputs } from "../providers/vault-launch.js";
import { withLoopbackNoProxy } from "../providers/adapter-launch.js";
import { addGrant } from "../nono/sandbox-grants.js";
import { cleanEnvironment } from "../../lib/clean-environment.js";
import { removeTreeSync } from "../../lib/remove-tree.js";
import { resolveShell, shellExecutable } from "../../lib/user-shell.js";
import {
  cliVersions,
  isManagedInstall,
  requireCliVersion,
} from "../tools/cli-version.js";
import {
  privateDirectory,
  writePrivate,
  readJSON,
  problem,
  nameValue,
} from "../../lib/storage.js";
import { CODING_CLI_IDS, cliDefinition, cliName, isCodingCli } from "../clis/catalog.js";
import { cliDriver } from "../clis/drivers.js";
import { accountOwner } from "../clis/account-folder.js";
import { markerRefusal } from "../providers/model-access.js";
import { readSecretFile } from "../providers/provider-connections.js";
const TOOLS = CODING_CLI_IDS.map((id) => ({ id, name: cliName(id) }));
const SHELL = { id: "shell", name: "Shell" };
const launchModes = (tool) =>
  tool === "shell" ? { default: ["-l"] } : cliDefinition(tool).launchModes;
export { cleanEnvironment };
function detectExecutables(tools, env, common, additionalDirectories) {
  const dirs = (env.PATH || "").split(path.delimiter).filter(Boolean);
  if (common)
    dirs.push(
      path.join(env.HOME || os.homedir(), ".local/bin"),
      path.join(env.HOME || os.homedir(), ".opencode/bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
    );
  dirs.push(...additionalDirectories);
  return tools.map((tool) => {
    let executable = null;
    for (const dir of dirs) {
      const file = path.resolve(dir, tool.id);
      try {
        fs.accessSync(file, fs.constants.X_OK);
        if (fs.statSync(file).isFile()) {
          executable = file;
          break;
        }
      } catch {}
    }
    return { ...tool, installed: !!executable, path: executable };
  });
}
export function detectUtilities(
  env = process.env,
  common = true,
  additionalDirectories = [],
) {
  return detectExecutables(
    [
      { id: "gh", name: "GitHub CLI", utility: true },
      { id: "nono", name: "nono", utility: true },
    ],
    env,
    common,
    additionalDirectories,
  );
}
export function detectTools(
  env = process.env,
  common = true,
  additionalDirectories = [],
) {
  const coding = detectExecutables(TOOLS, env, common, additionalDirectories);
  const shell = resolveShell(env);
  return [...coding, { ...SHELL, installed: !!shell, path: shell }];
}
// The driver's credential stores of a coding CLI, or null (other CLIs, the shell).
const credentialsOf = (tool) => (isCodingCli(tool) ? cliDriver(tool).credentials : null);
function validApiKey(apiKey) {
  if (
    apiKey !== undefined &&
    (typeof apiKey !== "string" || apiKey.length > 16384 || /[\x00-\x1f]/.test(apiKey))
  )
    throw problem(serverMessages.accounts.invalidApiKey);
}
export class AccountStore {
  constructor({
    dataDir,
    home = os.homedir(),
    providerCatalog,
    providerConnections,
    uid = () => process.getuid?.(),
    versions = cliVersions,
  }) {
    this.uid = uid;
    this.versions = versions;
    this.dataDir = privateDirectory(path.resolve(dataDir));
    this.home = home;
    this.file = path.join(dataDir, "accounts.json");
    this.accounts = readJSON(this.file, []);
    this.providerCatalog = providerCatalog || new ProviderCatalog({ dataDir });
    this.providerConnections = providerConnections;
    // Set by the application (managed-logins.js); null keeps every CLI's own store.
    this.logins = null;
    // Set by the model vault's wiring: the public account as the API shows it.
    this.view = null;
  }
  // The model door's access (model-access.js), set by the model vault's wiring; null
  // in file mode and without a broker.
  get modelAccess() {
    return this.providerConnections?.modelAccess ?? null;
  }
  // Whether provider keys go into the key vault (set by the same wiring).
  get vaultMode() {
    return this.providerConnections?.modelKeys?.vaultMode === true;
  }
  // The local accounts: one per CLI and the shell, using the user's own setup.
  localAccounts() {
    return [...TOOLS, SHELL].map((t) => ({
      id: `local-${t.id}`,
      name: serverMessages.accounts.localAccountName(t.name),
      // The browser renders the name in its own language (web/lib/server-names.js).
      nameKey: "accounts.localAccountName",
      nameArgs: [t.name],
      tool: t.id,
      kind: "local",
      hasSecret: false,
      createdAt: null,
    }));
  }
  // The account as the API shows it: a copy, through the view hook when one is set.
  publicAccount(account) {
    const value = structuredClone(account);
    return this.view ? this.view(value) : value;
  }
  list() {
    return [...this.localAccounts(), ...this.accounts.filter((a) => !a.internal)].map(
      (a) => this.publicAccount(a),
    );
  }
  // The stored account (or a local one) without the view hook.
  find(id) {
    const a =
      this.accounts.find((a) => a.id === id) ||
      this.localAccounts().find((a) => a.id === id);
    if (!a) throw problem(serverMessages.accounts.notFound, 404);
    return a;
  }
  get(id) {
    return this.publicAccount(this.find(id));
  }
  connectionProfile(input) {
    return connectionProfile(this, input);
  }
  secret(account) {
    return account.internal?.kind === "provider-connection"
      ? this.providerConnections?.secret(account.internal.connectionId) || null
      : // Sessions of the account may write its folder: a link is not followed.
        readSecretFile(path.join(this.profile(account.id), "secret.json"), null);
  }
  endpointFor(account) {
    if (account.provider?.id !== "endpoint") return undefined;
    if (account.internal?.kind !== "provider-connection" || !this.providerConnections)
      throw problem(serverMessages.providers.invalidProviderSelection);
    return this.providerConnections.record(account.internal.connectionId).endpoint;
  }
  async verifyEndpointTarget(id, { lookup, timeoutMs = 10_000 } = {}) {
    const account = this.get(id);
    const endpoint = this.endpointFor(account);
    if (!endpoint) return;
    const url = routeBaseUrl(endpoint, resolveRoute(endpoint, account.tool));
    // A missing URL for this tool is rejected later by command().
    if (!url) return;
    // Best effort: the CLI resolves the host again when it connects. The lookup is
    // bounded like model listings, so a stalled resolver cannot hold a launch or reload.
    await resolveEndpointTarget(url, { timeoutMs, ...(lookup ? { lookup } : {}) });
  }
  profile(id) {
    const a = this.find(id);
    if (a.kind !== "managed") throw problem(serverMessages.accounts.localProfileReadOnly);
    return path.join(this.dataDir, "profiles", a.id);
  }
  // A failed write runs `undo` first: a change left in memory would go with the next save.
  save(undo) {
    try {
      writePrivate(this.file, this.accounts);
    } catch (error) {
      undo?.();
      throw error;
    }
  }
  // The key file of the managed account `id` (also one being created): a marker
  // (`vaultRefs`), the key with the reason it stays a file, or the key alone.
  writeSecret(id, key, { vaultRefs = null, fileReason = null } = {}) {
    writePrivate(
      path.join(this.dataDir, "profiles", id, "secret.json"),
      vaultRefs
        ? { vaultRefs }
        : fileReason
          ? { apiKey: key, fileReason }
          : { apiKey: key },
    );
  }
  /**
   * The validated save of `input` (a new account, or the account `id`) without a write:
   * its name, trimmed key and the account as it would be saved.
   */
  input(input = {}, id = null) {
    return id === null ? this.createInput(input) : this.updateInput(id, input);
  }
  createInput({ name, tool, apiKey, provider } = {}) {
    name = nameValue(name);
    if (!TOOLS.some((t) => t.id === tool))
      throw problem(serverMessages.common.unknownCliTool);
    validApiKey(apiKey);
    const key = apiKey?.trim();
    const selection = validateProviderSelection(provider, tool, this.providerCatalog);
    const account = {
      kind: "managed",
      tool,
      ...(selection ? { provider: selection } : {}),
    };
    return { name, key, account };
  }
  updateInput(id, { name, apiKey, provider, removeApiKey = false } = {}) {
    if (this.find(id).internal)
      throw problem(serverMessages.accounts.generatedProfileReadOnly, 409);
    this.profile(id);
    name = nameValue(name);
    validApiKey(apiKey);
    const a = this.accounts.find((a) => a.id === id);
    const key = apiKey?.trim();
    if (typeof removeApiKey !== "boolean" || (removeApiKey && key))
      throw problem(serverMessages.accounts.keyRotationOrRemoval);
    const selection =
      provider === undefined
        ? a.provider
        : validateProviderSelection(provider, a.tool, this.providerCatalog);
    if (selection?.id !== a.provider?.id && a.hasSecret && !key && !removeApiKey)
      throw problem(serverMessages.accounts.providerSwitchKeyRequired, 409);
    const { provider: _provider, ...rest } = a;
    const account = selection ? { ...rest, provider: selection } : rest;
    return { name, key, removeApiKey, account };
  }
  create(input = {}, options = {}) {
    const { name, key, account } = this.createInput(input);
    const a = {
      id: randomUUID(),
      name,
      tool: account.tool,
      kind: "managed",
      hasSecret: !!key,
      createdAt: new Date().toISOString(),
      ...(account.provider ? { provider: account.provider } : {}),
    };
    const root = privateDirectory(path.join(this.dataDir, "profiles", a.id));
    if (key) this.writeSecret(a.id, key, options);
    credentialsOf(a.tool)?.seedProfile(root, {
      apiKey: key,
      providerSelected: !!account.provider,
    });
    this.accounts.push(a);
    // An account the store does not keep leaves no profile, its key file included.
    this.save(() => {
      this.accounts.pop();
      fs.rmSync(root, { recursive: true, force: true });
    });
    // A new account has nothing in the keychain to move; it starts on its file store.
    void this.settleLogin(a.id);
    this.environment(a.id);
    return this.publicAccount(a);
  }
  update(id, input = {}, options = {}) {
    const { name, key, removeApiKey, account } = this.updateInput(id, input);
    const root = this.profile(id);
    const a = this.accounts.find((a) => a.id === id);
    const before = structuredClone(this.accounts);
    const selection = account.provider;
    const [owner, providerSelected] = [accountOwner(a, root), !!selection];
    // Refused before anything has changed.
    if (credentialsOf(a.tool) && (key || removeApiKey || selection))
      cliDriver(a.tool).profileEnv(root, owner);
    if (selection) a.provider = selection;
    else delete a.provider;
    if (removeApiKey) {
      fs.rmSync(path.join(root, "secret.json"), { force: true });
      a.hasSecret = false;
    }
    if (removeApiKey || selection) credentialsOf(a.tool)?.removeApiKey(root, owner);
    if (key) {
      this.writeSecret(id, key, options);
      credentialsOf(a.tool)?.storeApiKey(root, key, { providerSelected, owner });
      a.hasSecret = true;
    }
    a.name = name;
    this.save(() => (this.accounts = before));
    return this.publicAccount(a);
  }
  remove(id) {
    if (this.get(id).internal)
      throw problem(serverMessages.accounts.generatedProfileNotRemovable, 409);
    const dir = this.profile(id);
    // The keychain item is named after this folder, so nothing else would find it.
    this.logins?.forget(this.get(id), dir);
    removeTreeSync(path.dirname(dir), path.basename(dir));
    this.accounts = this.accounts.filter((a) => a.id !== id);
    this.save();
  }
  environment(id, options) {
    const account = this.get(id);
    const env = this.accountEnvironment(account, options);
    return account.kind === "managed" && this.logins
      ? this.logins.environment(account, this.profile(id), env)
      : env;
  }
  // `door` ({ port, token, name }, model-access.js launchDoor) points a provider account
  // at the model door with its access token; without one a key the vault holds is absent.
  accountEnvironment(account, { ownSshAgent = true, door = null } = {}) {
    const id = account.id;
    const env = { ...cleanEnvironment(process.env, { ownSshAgent }), HOME: this.home };
    if (account.tool === "shell") return env;
    env.PATH = [
      path.dirname(process.execPath),
      env.PATH || "",
      ...toolBinDirectories(this.dataDir),
    ]
      .filter(Boolean)
      .join(path.delimiter);
    if (isCodingCli(account.tool))
      Object.assign(env, cliDriver(account.tool).hostEnvironment?.(this.dataDir));
    if (account.kind === "local") return env;
    const root = this.profile(id);
    const secret = this.secret(account);
    if (account.provider) {
      // History, plugins and transfers also read this environment, so a removed
      // connection or model must not break it; launches re-resolve and validate.
      let endpoint;
      try {
        endpoint = this.endpointFor(account);
      } catch {
        endpoint = undefined;
      }
      const target = launchTarget(account, endpoint);
      if (!door) return providerEnvironment(account, secret, env, root, target);
      const inputs = vaultLaunchInputs({ description: target, endpoint }, door);
      const result = providerEnvironment(
        account,
        inputs.secret,
        env,
        root,
        inputs.description,
      );
      withLoopbackNoProxy(result);
      return result;
    }
    const owner = accountOwner(account, root);
    if (isCodingCli(account.tool))
      Object.assign(env, cliDriver(account.tool).profileEnv(root, owner));
    if (secret?.apiKey) env[cliDefinition(account.tool).apiKeyEnv] = secret.apiKey;
    return env;
  }
  /** The environment to run `command` in: never `environment()` alone for a run. */
  async runEnvironment(id, command, options) {
    const env = this.environment(id, options);
    await this.prepareData(id, command, env);
    return env;
  }
  /** Before `command` touches the data of `env` (driver `prepareData`); may refuse. */
  async prepareData(id, command, env, options) {
    const account = this.find(id);
    if (!isCodingCli(account.tool)) return;
    await cliDriver(account.tool).prepareData?.(env, command, {
      home: this.home,
      versions: this.versions,
      boundary: account.kind === "managed" ? this.profile(id) : undefined,
      ...options,
    });
  }
  /**
   * Moves a managed account's login from the keychain to its folder when that is safe
   * now (managed-logins.js); called before its processes read their environment.
   */
  async settleLogin(id) {
    const account = this.get(id);
    if (account.kind === "managed")
      await this.logins?.settle(account, this.profile(id)).catch(() => {});
  }
  async settleLogins() {
    for (const account of this.accounts) await this.settleLogin(account.id);
  }
  /**
   * "local" or "pending" when a sandboxed session of the account cannot read its
   * login (managed-logins.js), judged with `env`: the launch's environment, or the
   * account's own when none is given. The launch dialog and the launch ask the same.
   */
  hiddenLogin(id, env) {
    if (!this.logins) return undefined;
    const account = this.list().find((entry) => entry.id === id);
    if (!account) return undefined;
    return this.logins.hiddenLogin(account, {
      home: this.home,
      root: account.kind === "managed" ? this.profile(id) : null,
      env: env || this.environment(id),
    });
  }
  /** Accounts whose login a sandboxed session cannot read: { [id]: "local" | "pending" }. */
  hiddenLogins() {
    const result = {};
    for (const account of this.logins ? this.list() : []) {
      let hidden;
      try {
        hidden = this.hiddenLogin(account.id);
      } catch {
        // An account whose environment cannot be read gets no note.
      }
      if (hidden) result[account.id] = hidden;
    }
    return result;
  }
  /**
   * Credential-store overrides for every CLI process of a managed account, including
   * side channels (Codex's file stores); `[]` for a CLI without them.
   */
  credentialArgs(id) {
    const account = this.get(id);
    const credentials = credentialsOf(account.tool);
    return account.kind === "managed" && credentials ? credentials.args() : [];
  }
  async cliVersion(account, command, known) {
    const options = {
      probe: this.versions,
      version: known,
      managed: isManagedInstall(account.tool, command, this),
    };
    const status = await requireCliVersion(account.tool, command, options);
    // Claude custom models refuse an unverified version (claude-provider.js), so a
    // probe that failed or timed out gets one more, slower attempt first.
    if (
      status.version ||
      known !== undefined ||
      account.tool !== "claude" ||
      !account.provider
    )
      return status;
    return requireCliVersion(account.tool, command, {
      ...options,
      version: await this.versions.read(command, { refresh: true, timeout: 15_000 }),
    });
  }
  /**
   * The launch for a session of this account. It reads the CLI version first and
   * refuses a CLI below its minimum (cli-version.js); `cliVersion` skips that probe.
   */
  async command(
    id,
    executables,
    login = false,
    launchMode = "default",
    {
      modelId,
      cliVersion,
      ownSshAgent = true,
      modelHolder = null,
      // A reload prepares the data itself, once the session's old CLI has ended.
      dataLater = false,
    } = {},
  ) {
    let account = this.get(id);
    const endpoint = this.endpointFor(account);
    if (modelId) {
      if (
        typeof modelId !== "string" ||
        modelId.length > 300 ||
        /[\x00-\x1f]/.test(modelId)
      )
        throw problem(serverMessages.accounts.invalidProfileModel);
      if (account.provider)
        account = {
          ...account,
          provider: validateProviderSelection(
            { ...account.provider, modelId },
            account.tool,
            this.providerCatalog,
            { endpoint },
          ),
        };
    }
    if (login && account.provider)
      throw problem(serverMessages.accounts.providerProfileNoOAuth, 409);
    if (
      typeof launchMode !== "string" ||
      !Object.hasOwn(launchModes(account.tool), launchMode)
    )
      throw problem(serverMessages.accounts.invalidLaunchMode);
    if (login && launchMode !== "default")
      throw problem(serverMessages.accounts.launchModeRequiresWorkSession);
    // Claude Code exits at startup when --dangerously-skip-permissions runs as
    // root; refusing here gives a stable message instead of a dead session.
    if (launchMode === "bypass" && this.uid() === 0)
      throw problem(serverMessages.accounts.skipPermissionsAsRoot, 409);
    if (login && account.kind === "local")
      throw problem(serverMessages.accounts.managedLoginRequired);
    if (login && account.hasSecret)
      throw problem(serverMessages.accounts.apiKeyLoginConflict, 409);
    const command = executables[account.tool];
    if (!command)
      throw problem(serverMessages.accounts.cliNotInstalled(account.tool), 409);
    // Before the environment is read: the account may move to its file store now.
    await this.settleLogin(id);
    if (account.tool === "shell" && !shellExecutable(command))
      throw problem(serverMessages.accounts.supportedShellUnavailable, 409);
    const cli =
      account.tool === "shell"
        ? null
        : await this.cliVersion(account, command, cliVersion);
    const args = login
      ? [...cliDefinition(account.tool).loginArgs]
      : [...launchModes(account.tool)[launchMode]];
    const env = this.environment(id, { ownSshAgent });
    if (!dataLater) await this.prepareData(id, command, env, { explicit: true });
    let launch = {
      command,
      args,
      env: {
        ...env,
        ...(account.tool === "shell" ? { SHELL: command } : {}),
      },
      launchMode,
      ...(cli?.version ? { cliVersion: cli.version } : {}),
    };
    // A CLI AgentPier installed itself is a script inside its own package
    // directory, so granting the executable alone leaves its imports denied.
    // This is the only place that holds the resolved executable and the data
    // directory together, so the installation directory is declared here.
    const installation = managedCliInstallation(this.dataDir, account.tool, command);
    if (installation) launch = addGrant(launch, { access: "read", path: installation });
    // The managed CLIs read and write credentials, auth state, history and
    // cache under their own profile directory (see environment() above). No
    // launch adapter else has this path in hand, so it is declared here. A
    // local account has no such directory.
    if (account.kind === "managed") {
      launch = addGrant(launch, { access: "allow", path: this.profile(id) });
      for (const grant of this.logins?.grants(account, this.profile(id)) || [])
        launch = addGrant(launch, grant);
    }
    // A key the vault holds reaches the CLI only through the model door, as the
    // holder's access token. A launch without a door (vendor key, key file) drops the
    // holder's earlier grant, e.g. a reload onto another account.
    const door =
      modelHolder && account.provider
        ? (this.modelAccess?.launchDoor(account, modelHolder) ?? null)
        : null;
    if (modelHolder && !door) await this.modelAccess?.revoke(modelHolder);
    if (!account.provider) {
      // Logins and work sessions both write credentials. Every plain managed launch
      // repairs the file stores an older account may lack and overrides them on the
      // command line, which also outranks a trusted project's `.codex/config.toml`.
      const credentials = credentialsOf(account.tool);
      if (account.kind === "managed" && credentials) {
        credentials.pin(launch, this.profile(id));
        launch.args.push(...this.credentialArgs(id));
      }
      if (!login && cli) launch.args.push(...cliDefinition(account.tool).accountArgs);
      if (modelId && cli) cliDriver(account.tool).selectModel(launch, modelId);
      return launch;
    }
    const root = this.profile(id);
    // Without a door a key the vault holds fails the launch; no key file is read.
    const secret = this.secret(account);
    if (!door && secret?.vaultRefs) throw markerRefusal(this.vaultMode);
    return prepareProviderLaunch(account, secret, launch, {
      root,
      catalog: this.providerCatalog,
      cliVersion: cli?.version ?? null,
      endpoint,
      connectionName: endpoint
        ? this.providerConnections.record(account.internal.connectionId).name
        : undefined,
      door,
    });
  }
}
