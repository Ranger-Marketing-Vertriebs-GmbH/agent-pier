import { ChatGptVault } from "../features/model-logins/chatgpt-vault.js";
import { AssistantModelAccounts } from "../features/assistants/model-accounts.js";
import { AssistantAccountLogin } from "../features/assistants/model-account-login.js";
import { RuntimeProxy } from "../features/model-logins/runtime-proxy.js";
import { chatgptRoute } from "../features/model-logins/chatgpt-proxy.js";
import { proxyAccess } from "../features/assistants/proxy-access.js";
import { accountIdOf } from "../features/assistants/model-accounts.js";
import { McpOAuthLogins } from "../features/mcp-servers/mcp-oauth-logins.js";
import { McpOAuthHolders } from "../features/mcp-servers/mcp-oauth-holders.js";
import { AgentPierMcpOAuth } from "../features/mcp-servers/mcp-oauth-agentpier.js";
import { mcpLoginVaultFor } from "./mcp-vault-wiring.js";
import {
  supervisorMcpCli,
  sweepLogoutConfigs,
} from "../features/assistants/runtimes/openclaw/openclaw-mcp-cli.js";

// The logins AgentPier holds for the runtimes (ChatGPT, MCP OAuth) and the loopback
// proxy through which the runtimes use them, as the assistant graph wires them.

/**
 * AgentPier's ChatGPT vault with the model accounts and the sign-in over it, and the
 * runtime proxy: the host's (runtime-proxy-wiring.js), or one of the graph's own when
 * none is given (graphs built by tests). Its ChatGPT route follows in
 * mcpOAuthServices. `created` records the vault and an own proxy, so a failed graph
 * construction closes them. An own proxy listens at once: compiles read its address
 * synchronously.
 */
export function loginServices({ dataDir, runtime, runtimeProxy: host = null }, created) {
  // The only refresher of the owner's ChatGPT tokens.
  const chatgptVault = (created.chatgptVault = new ChatGptVault({ dataDir }));
  let runtimeProxy = host;
  if (!runtimeProxy) {
    runtimeProxy = created.runtimeProxy = new RuntimeProxy({ dataDir });
    runtimeProxy
      .start()
      .catch(() => console.warn("AgentPier's runtime proxy could not listen yet."));
  }
  const assistantModelAccounts = new AssistantModelAccounts({
    dataDir,
    runtime,
    vault: chatgptVault,
  });
  const assistantModelLogin = new AssistantAccountLogin({
    vault: chatgptVault,
    accounts: assistantModelAccounts,
  });
  return { chatgptVault, runtimeProxy, assistantModelAccounts, assistantModelLogin };
}

/**
 * The MCP OAuth logins by holder (mcp-oauth-holders.js): OpenClaw's earlier ones over
 * its CLI, AgentPier's own behind the proxy's MCP route (the host's,
 * runtime-proxy-wiring.js). `reapply()` applies the store (McpChanges, built after
 * this). Also routes the proxy's ChatGPT credentials through proxy-access.js. Returns
 * `{ oauth, proxy(consumer) }`: what mcp-inputs.js compiles for a consumer, its `url`
 * null until the proxy listens. `host`: the host services.
 */
export function mcpOAuthServices({
  host,
  runtime,
  servers,
  assistants,
  runtimeProxy,
  redirectUrl,
  remoteUrl,
  reapply,
}) {
  const { dataDir } = host.config;
  // Logout configs a killed CLI run left behind (they can name a server URL).
  sweepLogoutConfigs(runtime.paths.state);
  // OpenClaw 2026.10.10 and later sign in and out only in a maintenance window.
  const offline = assistants.offlineCommands;
  const legacy = new McpOAuthLogins({
    cli: supervisorMcpCli(runtime, { offline: offline && ((task) => offline.run(task)) }),
    offline,
    servers,
    runtime,
    admit: (operation) => assistants.admit(operation),
    redirectUrl,
    // Called under admission by a login start.
    reapply,
    onFreed: () => assistants.admit(reapply),
    remoteUrl,
  });
  // The host's login file and login vault (mcp-vault-wiring.js): a login moves into the
  // key vault right after it completes.
  const logins = mcpLoginVaultFor(host);
  const agentpier = new AgentPierMcpOAuth({ dataDir, vault: logins.store, logins });
  const oauth = new McpOAuthHolders({
    legacy,
    agentpier,
    servers,
    admit: (operation) => assistants.admit(operation),
    redirectUrl,
    remoteUrl,
    reapply,
  });
  // Renewals reach OpenClaw's store outside maintenance only (model-accounts.js sync).
  assistants.accounts.paused = () => !!assistants.maintenance;
  // Who may use a proxy credential, decided per request (proxy-access.js).
  const access = proxyAccess({ assistants, servers, accountIdOf });
  runtimeProxy.route(
    "chatgpt",
    chatgptRoute({ vault: assistants.accounts.vault, authorize: access.chatgpt }),
  );
  // `consumer`: the Hermes agent's runtime id, or "openclaw" for the Gateway.
  const proxy = (consumer) => ({
    url: runtimeProxy.url || null,
    credentialFor: (serverId) => runtimeProxy.credential(["mcp", serverId, consumer]),
    held: (serverId) => agentpier.held(serverId),
    vaulted: (serverId) => host.mcpHeaderVault?.vaulted(serverId) === true,
    serves: () => host.mcpHeaderVault?.serves !== false,
  });
  return { oauth, proxy };
}
