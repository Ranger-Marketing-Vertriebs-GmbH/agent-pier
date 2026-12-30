// Where Bun-built CLIs AgentPier starts outside a sandbox unpack their native libraries
// (docs/sandbox.md). Bun names such a library by its content and loads a file of the
// right size that is already there; the shared temporary folder is every sandboxed
// session's to write. No sandbox is granted this folder.
import fs from "node:fs";
import path from "node:path";
import { privateDirectory } from "./storage.js";

/** `{ BUN_TMPDIR }` of the data directory `dataDir`, the folder created private. */
export const unpackEnvironment = (dataDir) => ({
  BUN_TMPDIR: privateDirectory(path.join(dataDir, "bun-unpack")),
});

let data = null;
/** Names the data directory for the runs that belong to no account. */
export function useUnpackFolder(dataDir) {
  data = dataDir;
}

/** The same for such a run; nothing while no data directory is named or left. */
export function hostUnpackEnvironment() {
  try {
    return data && fs.existsSync(data) ? unpackEnvironment(data) : {};
  } catch {
    return {};
  }
}
