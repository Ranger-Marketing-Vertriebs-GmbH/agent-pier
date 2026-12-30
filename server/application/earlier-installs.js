import { markEarlierSessions } from "../features/accounts/sandbox-marker.js";
import { listSessions } from "../features/sessions/session-list.js";
import { unbindSessionTools } from "./craft-wiring.js";

/**
 * What an update leaves to be done before any session starts or resumes. The accounts of
 * earlier sandboxed sessions are marked first: when REA and Craft Anything leave the CLI
 * configs, a skill copy can be installed, which imports what the accounts hold.
 */
export async function settleEarlierInstall(services) {
  const { accounts, sessions } = services;
  // The stored records only: nothing is reconciled with tmux yet.
  markEarlierSessions(
    accounts,
    await listSessions(sessions, (id) => sessions.metadata(id)),
  );
  await unbindSessionTools(services);
}
