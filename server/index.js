// First: a fetch to a peer that resets the connection must not end the process.
import "./lib/socket-type-of-service.js";
import { scriptMessages } from "./lib/i18n/scripts.js";
import { operatorCommand } from "./lib/operator-commands.js";
import { loadConfig } from "./lib/config.js";
import { createApplication } from "./app.js";
import { startupSetupCode } from "./features/login/setup-code.js";
import { refreshInstallation } from "./features/operations/installation-refresh.js";
import { dropSessionToolsCa } from "./lib/clean-environment.js";
import { pruneUnpackFolder } from "./features/system-status/unpack-prune.js";
process.umask(0o077);
// Started from inside a session (a stage or dev instance): the outer session tools
// door's certificate is no CA of this server's, nor of what it starts.
dropSessionToolsCa();
const config = loadConfig();
if (!Number.isInteger(config.port) || config.port < 1024 || config.port > 65535)
  throw new Error(scriptMessages.invalidServerPort);
const application = await createApplication(config);
void pruneUnpackFolder(config.dataDir);
application.server.on("error", (error) => {
  console.error(
    scriptMessages.serverListenFailed(
      application.networkState.bind,
      config.port,
      error.code,
    ),
  );
  process.exit(1);
});
application.server.listen(config.port, application.networkState.bind, () => {
  console.log(scriptMessages.serverListening(config.port));
  if (config.network.enabled)
    console.log(scriptMessages.serverListeningNetwork(application.networkState.urls));
  const setupCode = startupSetupCode({
    setupCode: application.setupCode,
    configured: application.login.configured,
    hasUsers: application.identity.hasUsers,
    networkEnabled: config.network.enabled,
  });
  // A release installation: launcher, service definition and link follow this
  // release, so an update fixes what older releases wrote.
  refreshInstallation();
  if (setupCode)
    console.log(scriptMessages.setupCodeStart(setupCode, operatorCommand("setupCode")));
});
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  const timer = setTimeout(() => process.exit(1), 6000);
  timer.unref();
  await application.close();
  process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
