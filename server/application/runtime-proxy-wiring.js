import { RuntimeProxy } from "../features/model-logins/runtime-proxy.js";
import { mcpRoute } from "../features/mcp-servers/mcp-proxy.js";
import { clis } from "../features/mcp-servers/cli-native.js";
import { proxyAccess } from "../features/assistants/proxy-access.js";
import { accountIdOf } from "../features/assistants/model-accounts.js";
import { ownPorts } from "../lib/dev-ports.js";
import { applyRunnableOwnAgents } from "./model-vault-wiring.js";

// AgentPier's runtime proxy (model-logins/runtime-proxy.js) as a host service: it
// listens from the start, with or without agents, and closes only at shutdown
// (shutdown.js). Its `/mcp/<id>` route serves the OAuth servers whose login AgentPier
// holds (to agents) and the header servers whose values are in the key vault (to
// agents and to the coding CLIs, consumer `cli:<id>`). Every member reads the host
// services per request, so the route follows the agent feature switching on and off.
// The agent graph adds its ChatGPT route while agents run (login-wiring.js).

/** The runtime proxy of the host `services()`, listening (or warning) at once. */
export function hostRuntimeProxy(config, services) {
  // Never inside the instance's own ports: a dev stage's Vite needs the block's
  // second port, and a saved port there would stay taken for good.
  const proxy = new RuntimeProxy({
    dataDir: config.dataDir,
    reserved: ownPorts(process.env, Number(config.port)),
  });
  proxy
    .start()
    .catch(() => console.warn("AgentPier's runtime proxy could not listen yet."));
  const agentpier = () => services().assistantMcpOAuth?.agentpier;
  proxy.route(
    "mcp",
    mcpRoute({
      servers: {
        // The central store; a private one of the agents when it could not open.
        definition: (id) => {
          const host = services();
          const store = host.mcpServers ?? host.assistantMcpServers;
          return store?.definitions().find((s) => s.id === id) || null;
        },
      },
      oauth: {
        held: (id) => !!agentpier()?.held(id),
        token: (...args) => agentpier().token(...args),
      },
      headers: {
        vaulted: (id) => services().mcpHeaderVault?.vaulted(id) === true,
        target: (id) => services().mcpHeaderVault?.target(id) ?? null,
      },
      // OAuth logins in the key vault; `oauth.held` stays the admission.
      logins: {
        vaulted: (id) => services().mcpLoginVault?.vaulted(id) === true,
        target: (server) => services().mcpLoginVault?.target(server) ?? null,
        noteRelogin: (id) => services().mcpLoginVault?.noteRelogin(id),
      },
      authorize: mcpConsumerAccess(services),
      warn: (message) => console.warn(message),
    }),
  );
  return proxy;
}

/**
 * Once the server listens: when the proxy gave up its saved port at this start, the
 * Hermes agents apply again, now or when the agent feature is switched on, as their
 * homes name the proxy URL and compile only at an apply. The Gateway compiles at its
 * own start and the CLIs at their reconciliation. Never throws.
 */
export async function applyAgentsAfterProxyMove(services, { log = console } = {}) {
  const proxy = services.runtimeProxy;
  if (!proxy || !(await proxy.start().catch(() => null)) || !proxy.moved) return;
  const apply = () => {
    try {
      applyRunnableOwnAgents(services);
    } catch (error) {
      log.warn(
        `The agents could not apply the runtime proxy's new port (${error?.code || "error"}).`,
      );
    }
  };
  if (services.assistants) apply();
  else services.assistantFeature?.events?.once("started", apply);
}

/**
 * Whether `consumer` may use the MCP server `serverId` now: a coding CLI (`cli:<id>`)
 * a vaulted header server bound to it; an agent or the OpenClaw Gateway by the agent
 * rules (proxy-access.js), while agents run.
 */
export function mcpConsumerAccess(services) {
  return async (serverId, consumer) => {
    const host = services();
    if (consumer.startsWith("cli:")) {
      const cli = consumer.slice("cli:".length);
      if (!clis.includes(cli)) return false;
      try {
        if (!host.mcpServers?.targetsOf(serverId).clis.includes(cli)) return false;
      } catch {
        return false;
      }
      return host.mcpHeaderVault?.vaulted(serverId) === true;
    }
    if (!host.assistants) return false;
    return proxyAccess({
      assistants: host.assistants,
      servers: host.assistantMcpServers,
      accountIdOf,
    }).mcp(serverId, consumer);
  };
}
