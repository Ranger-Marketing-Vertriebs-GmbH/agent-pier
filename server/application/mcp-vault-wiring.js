// The header values of the central MCP servers and the key vault, wired from the
// services. McpHeaderVault exists whenever the MCP server store does, in vault mode, in
// file mode and without a token backend: a save refuses marker-shaped input in every
// mode, and the CLIs and agents recognise a server whose values are in the vault only
// through it (a store with markers in file mode skips that server, never compiles it
// with its real URL and no headers).
//
// At the server start's token step (vault-token-wiring.js), in vault mode: the runtime
// proxy listens first, then the plaintext header values move into the vault, then the
// CLIs are written again whenever a server moved or one is in the vault, and the agents
// compile again when a server moved or one in the vault is bound to an agent (directly
// or through a lead), as the service keys do while the broker listens: an earlier start
// or write may have skipped them while the proxy did not listen, and Hermes homes
// compile only at an apply (a proxy that does not listen skips them until the next
// start). In file mode the same follows after exported header values were taken back
// in, or while markers are left (the servers are then skipped).
//
// The servers' OAuth logins (wireMcpLogins) move at the same step, right after the
// header values, with the agent feature on or off: what the CLIs and agents compile
// (the proxy URL and its credential) is the same for a login in the vault, so nothing
// is written again.
import { McpHeaderVault } from "../features/mcp-servers/mcp-header-vault.js";
import { McpLoginVault } from "../features/mcp-servers/mcp-login-vault.js";
import { McpOAuthVault } from "../features/mcp-servers/mcp-oauth-agentpier.js";
import { McpServerStore } from "../features/mcp-servers/mcp-server-store.js";
import { withInherited } from "../features/mcp-servers/mcp-inputs.js";
import { forwarderSocketFor } from "../features/ssh/vault-token-wire.js";

const codeOf = (error) =>
  /^[A-Z0-9_]{1,40}$/.test(error?.code ?? "") ? error.code : "ERROR";

/** The McpHeaderVault of `services` (its token backend, or none). */
export function mcpHeaderVaultFor(
  { mcpServers, sshVault, sshManagement },
  { log = console } = {},
) {
  return new McpHeaderVault({
    servers: mcpServers,
    tokens: sshVault?.tokenBackend ?? null,
    forwarderSocket: forwarderSocketFor(sshManagement?.store?.keyBackend?.agentSocket),
    log,
  });
}

/**
 * The McpLoginVault of `services`, created once on the host object: one login file for
 * the host (with the agent feature on or off) over its token backend, or none.
 */
export function mcpLoginVaultFor(services, { log = console } = {}) {
  services.mcpLoginVault ??= new McpLoginVault({
    store: new McpOAuthVault({ dataDir: services.config.dataDir }),
    tokens: services.sshVault?.tokenBackend ?? null,
    forwarderSocket: forwarderSocketFor(
      services.sshManagement?.store?.keyBackend?.agentSocket,
    ),
    log,
  });
  return services.mcpLoginVault;
}

/**
 * The central MCP servers (with or without agents) and their McpHeaderVault; a store
 * that cannot be opened leaves both null (the list answers 503) and adds the
 * operational warning, instead of stopping AgentPier.
 */
export function openMcpServers({ config, sshVault, sshManagement, warnings }) {
  let mcpServers = null;
  try {
    mcpServers = new McpServerStore({ dataDir: config.dataDir });
  } catch {
    console.error("AgentPier could not open the MCP server store.");
    warnings.add("mcp-servers-storage");
    return { mcpServers, mcpHeaderVault: null };
  }
  const mcpHeaderVault = mcpHeaderVaultFor({ mcpServers, sshVault, sshManagement });
  return { mcpServers, mcpHeaderVault };
}

/**
 * Sets `services.mcpHeaderVault` when the services have none yet. Answers `{ adapter,
 * move, afterTakeIn }`, or null without the MCP server store or a token backend.
 * `move()` (vault mode) starts the runtime proxy (a second start is the same listen),
 * moves the plaintext header values and writes the CLIs again when a server moved, the
 * move failed, or a server is in the vault (a write that changes nothing writes no
 * file); it answers `{ moved, movedIds, refresh }`, `refresh` when the agents should
 * compile again (a server moved, or one in the vault is bound to an agent).
 * `afterTakeIn(taken)` (file mode) writes the CLIs again when a value was taken in or a
 * marker is left, and answers whether the agents should compile again (a value was
 * taken in, or a server with markers is bound to an agent). None of them throws.
 */
export function wireMcpVault(services, { log = console } = {}) {
  const tokens = services?.sshVault?.tokenBackend;
  if (!services?.mcpServers || !tokens) return null;
  services.mcpHeaderVault ??= mcpHeaderVaultFor(services, { log });
  const vault = services.mcpHeaderVault;
  // Values that move (here or at a save) leave the managed profiles' first-sharing
  // copies; set before AgentPier listens, so every save after the start has it.
  vault.cleanCopies ??= (values) => services.sharedProfiles?.cleanCopies(values, { log });

  // Whether a server's header rows hold a marker; a store that cannot be read counts
  // as one.
  const anyVaulted = () => {
    try {
      return services.mcpServers.definitions().some((server) => vault.vaulted(server.id));
    } catch {
      return true;
    }
  };

  // `moved`: servers whose values moved or were taken in; their CLIs' managed
  // profiles follow at once (cli-bindings.js reconcileAll).
  // Every header server's id (the take-in does not say which rows it filled).
  const headerServerIds = () => {
    try {
      return vault.rows.headerServers().map((server) => server.serverId);
    } catch {
      return [];
    }
  };

  const reconcileClis = async (moved = []) => {
    try {
      await services.cliMcp?.reconcileAll(moved);
    } catch (error) {
      log.warn(
        `MCP servers for the CLIs could not be written at start (${codeOf(error)}).`,
      );
    }
  };

  // Whether a server in the vault is bound to an agent, directly or through a lead
  // (mcp-inputs.js withInherited); a store that cannot be read counts as one.
  const agentBoundVaulted = () => {
    try {
      const bindings = withInherited(services.mcpServers.bindingsByTarget("agent"), () =>
        services.assistants?.workflows?.shares?.mcpBindings(),
      );
      return Object.values(bindings)
        .flat()
        .some((id) => vault.vaulted(id));
    } catch {
      return true;
    }
  };

  const move = async () => {
    const proxy = services.runtimeProxy;
    await proxy?.start().catch(() => null);
    let result = { moved: 0, movedIds: [] };
    let failed = false;
    try {
      result = await vault.moveAll();
    } catch (error) {
      failed = true;
      log.warn(`MCP header values could not be moved (${codeOf(error)}).`);
    }
    if (result.moved > 0 || failed || anyVaulted()) await reconcileClis(result.movedIds);
    const refresh = result.moved > 0 || agentBoundVaulted();
    return { moved: result.moved, movedIds: result.movedIds, refresh };
  };

  const afterTakeIn = async (taken) => {
    if (taken || anyVaulted()) await reconcileClis(taken ? headerServerIds() : []);
    return taken || agentBoundVaulted();
  };

  return { adapter: vault.tokenStore(), move, afterTakeIn };
}

/**
 * The OAuth logins of the central MCP servers at the start's token step: `{ adapter,
 * move }` over the host's McpLoginVault (mcpLoginVaultFor), or null without a token
 * backend. `adapter` takes part in the reconciliation (an oauth record no marker names
 * goes), the token counts and the take-in of exported logins (file mode). `move()`
 * (vault mode) moves every login it can, each whole or not at all, and answers
 * `{ moved, left }`; a vault that does not answer ends it with a warning. A login file
 * that cannot be read (invalid JSON, no access) answers null with one warning: the
 * other kinds go on, and the oauth records stay (no adapter names their kind). Never
 * throws.
 */
export function wireMcpLogins(services, { log = console } = {}) {
  if (!services?.sshVault?.tokenBackend) return null;
  let logins;
  try {
    logins = mcpLoginVaultFor(services, { log });
  } catch (error) {
    log.warn(`MCP OAuth logins could not be read at start (${codeOf(error)}).`);
    return null;
  }
  const move = async () => {
    try {
      return await logins.moveAll();
    } catch (error) {
      log.warn(`MCP OAuth logins could not be moved (${codeOf(error)}).`);
      return { moved: 0, left: 0 };
    }
  };
  return { adapter: logins.tokenStore(), move };
}
