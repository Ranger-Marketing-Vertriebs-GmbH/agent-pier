// A real vault daemon (unprivileged, temporary folders) for one instance, and the vault
// token backend on its agent socket. `vault` is a createVaultDaemonFixture(); its layout
// gives the instance an access key and registers the server's VaultAccess (`access`).
import path from "node:path";
import { createVaultTokenBackend } from "../../server/features/ssh/token-backend.js";
import { vaultAccessFor } from "../../server/features/ssh/vault-access.js";
import { forwarderSocketFor } from "../../server/features/ssh/vault-token-wire.js";

export async function startTokenVault(t, vault, { instanceId = "a", env = {} } = {}) {
  const layout = vault.layout([{ instanceId }]);
  const agentSocket = layout.entries[0].socket;
  const access = vaultAccessFor(agentSocket, { dataDir: layout.dataDir });
  let daemon = null;
  let stderr = "";
  async function run() {
    daemon = vault.start(layout);
    await daemon.ready;
  }
  async function stop() {
    if (!daemon) return;
    const current = daemon;
    daemon = null;
    if (current.child.exitCode === null) current.child.kill("SIGTERM");
    await current.exited;
    stderr += current.stderr();
  }
  t.after(stop);
  await run();
  return {
    backend: createVaultTokenBackend({ socket: agentSocket, env }),
    agentSocket,
    access,
    accessKey: layout.accessKey,
    forwarderSocket: forwarderSocketFor(agentSocket),
    layout,
    tokenFile: (ref) =>
      path.join(layout.state, "501", instanceId, "tokens", `${ref}.json`),
    stop,
    async restart() {
      await stop();
      await run();
    },
    /** Everything the daemon wrote to stderr so far, across restarts. */
    log: () => stderr + (daemon ? daemon.stderr() : ""),
  };
}
