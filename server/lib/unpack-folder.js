// Where Bun-built CLIs AgentPier starts outside a sandbox unpack their native libraries
// (docs/sandbox.md). Bun names such a library by its content and loads a file of the
// right size that is already there; the shared temporary folder is every sandboxed
// session's to write. No sandbox is granted this folder.
import fs from "node:fs";
import path from "node:path";
import { privateFolder, problem } from "./storage.js";
import { serverMessages } from "./i18n/de.js";

// Errors that say nothing about whose folder it is.
const SYSTEM_CODES = new Set(["EACCES", "EPERM", "EROFS", "ENOSPC", "EDQUOT", "EIO"]);

/**
 * `{ BUN_TMPDIR }` of the data directory `dataDir`, the folder created private. Throws
 * when it is not a folder of this user's (a link, another owner): then nothing may run,
 * as without the variable the libraries come from the shared temporary folder. The same
 * holds, with the system's reason, when it cannot be created or opened.
 */
export function unpackEnvironment(dataDir) {
  const unsafe = () => problem(serverMessages.tools.unsafeUnpackFolder, 409);
  try {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    return { BUN_TMPDIR: privateFolder(path.join(dataDir, "bun-unpack"), unsafe) };
  } catch (error) {
    if (!SYSTEM_CODES.has(error.code)) throw unsafe();
    throw problem(serverMessages.tools.unpackFolderUnavailable(error.code), 409);
  }
}

let data = null;
/** Names the data directory for the runs that belong to no account. */
export function useUnpackFolder(dataDir) {
  data = dataDir;
}

/** The same for such a run; nothing while no data directory is named. */
export function hostUnpackEnvironment() {
  return data ? unpackEnvironment(data) : {};
}
