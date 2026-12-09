// The header values of the central MCP servers and the key vault, wired from the
// services. McpHeaderVault exists whenever the MCP server store does, in vault mode, in
// file mode and without a token backend: a save refuses marker-shaped input in every
// mode, and the CLIs and agents recognise a server whose values are in the vault only
// through it (a store with markers in file mode skips that server, never compiles it
// with its real URL and no headers).
//
// At the server start's token step (vault-token-wiring.js), in vault mode: the runtime
// proxy listens first, then the plaintext header values move into the vault, then the
// CLIs are written again when a server moved or the proxy's entries changed (it took
// another port, listened only now, or does not listen at all: the vaulted servers are
// then skipped until the next start). In file mode the CLIs are written again after
// exported header values were taken back in, or while markers are left.
import { McpHeaderVault } from "../features/mcp-servers/mcp-header-vault.js";
import { McpServerStore } from "../features/mcp-servers/mcp-server-store.js";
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
 * move failed, or a vaulted server's proxy entry changed; it answers `{ moved,
 * movedIds, refresh }`, `refresh` when the agents should compile again for the same
 * reasons. `afterTakeIn(taken)` (file mode) writes the CLIs again when a value was
 * taken in or a marker is left. None of them throws.
 */
export function wireMcpVault(services, { log = console } = {}) {
  const tokens = services?.sshVault?.tokenBackend;
  if (!services?.mcpServers || !tokens) return null;
  services.mcpHeaderVault ??= mcpHeaderVaultFor(services, { log });
  const vault = services.mcpHeaderVault;

  // Whether a server's header rows hold a marker; a store that cannot be read counts
  // as one.
  const anyVaulted = () => {
    try {
      return services.mcpServers.definitions().some((server) => vault.vaulted(server.id));
    } catch {
      return true;
    }
  };

  const reconcileClis = async () => {
    try {
      await services.cliMcp?.reconcileAll();
    } catch (error) {
      log.warn(
        `MCP servers for the CLIs could not be written at start (${codeOf(error)}).`,
      );
    }
  };

  const move = async () => {
    const proxy = services.runtimeProxy;
    const listened = !!proxy?.url;
    await proxy?.start().catch(() => null);
    // Entries compiled before now may name no proxy, or its old port.
    const stale = !listened || !proxy?.url || proxy?.moved === true;
    let result = { moved: 0, movedIds: [] };
    let failed = false;
    try {
      result = await vault.moveAll();
    } catch (error) {
      failed = true;
      log.warn(`MCP header values could not be moved (${codeOf(error)}).`);
    }
    const refresh = result.moved > 0 || (stale && anyVaulted());
    if (refresh || failed) await reconcileClis();
    return { moved: result.moved, movedIds: result.movedIds, refresh };
  };

  const afterTakeIn = async (taken) => {
    if (taken || anyVaulted()) await reconcileClis();
  };

  return { adapter: vault.tokenStore(), move, afterTakeIn };
}
