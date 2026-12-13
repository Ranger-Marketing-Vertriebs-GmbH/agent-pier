// The session MCP (session-integration.js) and the session tools door
// (session-tools-door.js): the door starts once the three session tool sockets listen
// and goes to the integrations that launch with it: AgentBus, project memory and the
// session MCP. When it cannot listen, sessions keep their stdio relays; shutdown.js
// closes it.
import { SessionMcp } from "../features/mcp/session-integration.js";
import { SessionToolsDoor } from "../features/session-tools-door/session-tools-door.js";

/** Starts `services.sessionMcp`, then the door (`services.sessionToolsDoor`). */
export async function startSessionTools(services, { log = console } = {}) {
  services.sessionMcp = new SessionMcp(services);
  await services.sessionMcp.ready;
  await wireSessionToolsDoor(services, { log });
}

export async function wireSessionToolsDoor(services, { log = console } = {}) {
  const { agentbus, memoryIntegration, sessionMcp } = services;
  const door = new SessionToolsDoor({
    dataDir: services.config.dataDir,
    log,
    sockets: {
      agentbus: () => agentbus.broker.transport.socketPath,
      memory: () => memoryIntegration.broker.socketPath,
      session: () => sessionMcp.socketPath,
    },
  });
  try {
    await door.start();
  } catch (error) {
    log.warn?.(
      `Session tools door unavailable (${error?.code || "error"}); sessions use their stdio relays.`,
    );
    return null;
  }
  services.sessionToolsDoor = door;
  for (const integration of [agentbus, memoryIntegration, sessionMcp])
    if (integration) integration.door = door;
  return door;
}
