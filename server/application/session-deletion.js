import { sessionHolder } from "../features/providers/model-access.js";
import { serverMessages } from "../lib/i18n/de.js";
import { problem } from "../lib/storage.js";

/** Delete a stopped session and its data through the same path for HTTP and agents. */
export async function deleteSession(services, session) {
  const id = session.id;
  // Capture attachments before removal; a running session rejected by remove()
  // keeps all its data. The manager also retires artifacts and closes previews.
  const directory = session.attachments?.directory;
  await services.sessions.remove(id);
  // The record is gone: a file that cannot be removed does not keep the rest.
  let failure = null;
  const discard = async (act) => {
    try {
      await act();
    } catch (error) {
      console.error(`Session ${id}: some of its files stay:`, error);
      failure ??= error;
    }
  };
  await discard(() => services.sessionMcp?.discard(id));
  await discard(() => services.sessionTools?.discard(id));
  await discard(() => services.sshSessions?.discard(id));
  services.sessionAgentGrants?.discard(id);
  // Its device assignments go, and a device it created shows its creator as gone.
  services.sessionDeviceGrants?.discard(id);
  // Its browser lease and assignments go.
  services.browserLease?.releaseSession(id);
  services.sessionBrowserGrants?.discard(id);
  await discard(() => services.sessionSecrets?.discard(id));
  await discard(() => services.nonoSandbox?.discard?.(id));
  await discard(() => services.sshIntegration?.discard(id));
  await discard(() => services.chatDelivery.discard(id));
  services.taskControl?.forget(id);
  await discard(() => services.chatAttachments.discard(id, directory));
  await discard(() => services.requests.discard(id));
  await discard(() => services.memoryIntegration.discard(id));
  services.activity.remove(id);
  await discard(() => services.chat.remove(id));
  services.chatImages?.forgetSession(id);
  services.chatSync?.discard(id);
  await discard(() => services.bindings.discard(id));
  await discard(() => services.github.discard(id));
  await services.modelAccess?.revoke(sessionHolder(id));
  services.models.remove(id);
  services.live?.invalidate("state");
  // Paths and system errors stay in the log.
  if (failure)
    throw failure.status ? failure : problem(serverMessages.sessions.filesLeft, 409);
}
