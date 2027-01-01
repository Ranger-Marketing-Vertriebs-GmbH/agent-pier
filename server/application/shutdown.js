import { serverMessages } from "../lib/i18n/de.js";
import { shutdownBrowsers } from "./browser-wiring.js";
import { shutdownDevices } from "./device-wiring.js";
export function createShutdown({ services, wss, server }) {
  const { agentbus, installer, plugins, repositories, extensions, history, sessions } =
    services;
  async function close() {
    // Live sockets first, with 1012, so every tab reconnects to the next instance at
    // once; then the hub stops its topics' watchers and samplers.
    for (const ws of services.liveWss?.clients || []) {
      ws.close(1012, serverMessages.common.serverRestarting);
      const timeout = setTimeout(() => ws.terminate(), 1000);
      timeout.unref();
      ws.once("close", () => clearTimeout(timeout));
    }
    services.live?.close();
    // Running plan limit reads and sign-in probes end (bounded, about 2 s), in parallel
    // with what follows.
    const limitsClosed = services.planLimits?.close();
    const probesClosed = services.accountAuthStatus?.close();
    services.autopilot?.close();
    // Craft Anything rebuilds stop their builds and children (bounded, about 3 s, in
    // parallel), before the inbox and notifications close, so their last changes land.
    const rebuildsClosed = services.craftRebuilds
      ?.close()
      .catch(() =>
        console.error("AgentPier could not stop the Craft Anything rebuilds."),
      );
    // Ticket sequences stop first: their steps launch sessions, queue pipeline runs and
    // deliver chat text, so none may run while those services close.
    // The rule monitor appends to them, so it stops before them (at most 1 s).
    await services.ticketRuleMonitor?.close();
    // Schedules add to the run queue, which closes further below.
    services.pipelineSchedules?.close();
    const sequencesClosed = services.ticketSequenceEngine?.close();
    // npm and uv run in their own process groups and must not outlive AgentPier: their
    // stop starts first, so its bound (McpPackages#close) ends well before the forced
    // exit in server/index.js. It is awaited before the server store closes, because
    // a settling job still writes its package record.
    const packagesClosed = services.mcpPackages?.close();
    // Talk sessions and dictations end before the speech connection they use closes.
    services.talk?.close();
    services.dictation?.close();
    await sequencesClosed;
    await rebuildsClosed;
    // Closes only the assistant services that the opt-in actually created.
    await services.assistantFeature?.close();
    // The speech connection outlives the agent feature (speech-wiring.js).
    try {
      services.speech?.close();
    } catch {}
    // The runtime proxy outlives the agent feature (runtime-proxy-wiring.js).
    await services.runtimeProxy?.close().catch(() => {});
    services.chatStreams?.close();
    // Ends the inbox event streams, which would otherwise keep the server open.
    services.inbox?.close();
    for (const socketServer of [
      wss,
      services.chatWss,
      services.assistantChatWss,
      services.browserWss,
      services.sessionBrowserWss,
      services.deviceWss,
      services.dictationWss,
    ])
      for (const ws of socketServer?.clients || []) {
        ws.close(1001, serverMessages.common.serverRestarting);
        const timeout = setTimeout(() => ws.terminate(), 1000);
        timeout.unref();
        ws.once("close", () => clearTimeout(timeout));
      }
    await services.artifacts?.close();
    // Mod processes end (their process groups, bounded per mod).
    await services.mods?.close();
    // Android devices stop and a running SDK download ends (bounded, about 3 s),
    // before the previews, which never forward to a device's ports.
    await shutdownDevices(services);
    // Session browsers end (Browser.close, then signals; bounded per browser).
    await shutdownBrowsers(services);
    // Preview listeners and their sockets; Tailscale Serve registrations stay.
    await services.previews?.shutdown();
    await services.files?.close();
    await services.autoResume?.close();
    await services.reload?.close();
    await services.sshManagement?.close();
    // Listeners close; the folders stay, so a restart listens at the same paths. The
    // registry closes what is left of the agents' sockets after the sessions'.
    await services.sshAgents?.close();
    await services.sshAgentRegistry?.close();
    await limitsClosed;
    await probesClosed;
    services.codexMcpLogins?.close();
    services.agency?.close();
    // The door first: it forwards to the session, AgentBus and memory sockets.
    await services.sessionToolsDoor?.close();
    await services.sessionMcp?.close();
    await services.mcpTransport?.close();
    await services.operationsEvents?.close();
    await services.githubTokenMonitor?.close();
    await services.githubBroker?.close();
    await services.updateChecker?.close();
    await services.systemStatus?.close();
    await services.storageCleanup?.close();
    services.chatEvents?.close();
    await services.operations?.close();
    await services.pipelineQueue?.close();
    await services.pipelines?.close();
    await services.requests?.close();
    await services.notifications?.close();
    await agentbus.close();
    await installer.close();
    await plugins.close();
    await repositories.close();
    await extensions.close();
    // REA's and Craft Anything's jobs end with their downloads (or REA's package
    // job), which close() stops.
    await services.rea?.close();
    await services.craft?.close();
    await packagesClosed;
    try {
      services.mcpServers?.close();
    } catch {}
    await history.close();
    for (const socketServer of [
      wss,
      services.chatWss,
      services.assistantChatWss,
      services.browserWss,
      services.sessionBrowserWss,
      services.deviceWss,
    ])
      for (const ws of socketServer?.clients || [])
        ws.close(1001, serverMessages.common.serverRestarting);
    await sessions.close();
    await services.memoryIntegration.close();
    services.memory.close();
    services.mcpTools?.close();
    services.mcpAccess?.close();
    services.audit.close();
    for (const socketServer of [
      wss,
      services.chatWss,
      services.assistantChatWss,
      services.browserWss,
      services.sessionBrowserWss,
      services.deviceWss,
      services.deviceBridgeWss,
      services.liveWss,
    ])
      if (socketServer) await new Promise((resolve) => socketServer.close(resolve));
    if (server.listening)
      await new Promise((resolve) => {
        // Existing keep-alive clients can keep issuing requests while close()
        // drains. Bound that final drain after the services and WebSockets stop.
        const timeout = setTimeout(() => server.closeAllConnections(), 1000);
        timeout.unref();
        server.close(() => {
          clearTimeout(timeout);
          resolve();
        });
      });
  }
  return close;
}
