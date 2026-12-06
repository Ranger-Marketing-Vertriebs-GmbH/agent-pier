// Whether an agent runtime update needs recovery, as runtime-updates.js `status()`
// answers it, and the same read from disk for a start with the agent feature switched
// off (no RuntimeUpdates then), so a pending recovery's snapshot and ledger boundary are
// left alone (server/application/vault-token-wiring.js).
import path from "node:path";
import { readJSON } from "../../lib/storage.js";
import { terminalPhases } from "./runtime-retention.js";

/** The update journal and the maintenance intent, in the runtime root. */
export const UPDATE_JOURNAL = "update.json";
export const MAINTENANCE_INTENT = "runtime-maintenance.json";

/** Whether the update `journal` leaves the runtime needing recovery. */
export function journalNeedsRecovery(journal) {
  return !terminalPhases.has(journal?.phase) && journal?.phase !== "staging";
}

/**
 * Whether the files under `<dataDir>/assistants` say an update needs recovery: a
 * journal in an unfinished phase or a maintenance intent left behind. A file that
 * exists but cannot be read or parsed, or holds no object, counts as needing recovery, as RuntimeUpdates
 * reads it; a missing one as no update pending. Creates nothing.
 */
export function updateRecoveryPending(dataDir) {
  const root = path.join(dataDir, "assistants");
  // Only a missing file reads as this: a file holding `null` is no missing one.
  const missing = Symbol("missing");
  try {
    const journal = readJSON(path.join(root, UPDATE_JOURNAL), missing);
    if (
      journal !== missing &&
      (typeof journal?.phase !== "string" || journalNeedsRecovery(journal))
    )
      return true;
    return readJSON(path.join(root, MAINTENANCE_INTENT), missing) !== missing;
  } catch {
    return true;
  }
}
