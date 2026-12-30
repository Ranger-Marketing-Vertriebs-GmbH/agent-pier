// The temporary folder a sandboxed launch gets inside its session's own folder, which it
// is granted already and no other session may write (docs/sandbox.md).
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { removeTree } from "../../lib/remove-tree.js";
import { holdFolderSync } from "../assistants/project-open.js";
import { sandboxRefusal } from "../nono/sandbox-refusal.js";
import { TEMPORARY_PREFIX, isTemporaryFolder } from "../sessions/session-own-folder.js";

// The session's folder as AgentPier made it: a real folder of the user's, no link.
function sessionOwned(folder, uid) {
  const stat = fs.lstatSync(folder);
  if (!stat.isDirectory() || stat.uid !== uid) throw Error("Not the session's folder");
  return folder;
}

/**
 * Creates a new, private folder there and removes those of earlier launches. Null for a
 * launch without a session folder. A CLI built with Bun names a native library it
 * unpacks by its content and loads a file of the right size that is already there, so
 * in a folder another session may write the library that session put there would run:
 * such a CLI gets this folder as `BUN_TMPDIR`.
 */
export async function sessionTemporaryFolder(env = {}, uid = process.getuid?.() ?? 0) {
  const record = env.AGENTPIER_NATIVE_BINDING_FILE;
  if (!record) return null;
  const parent = path.dirname(record);
  try {
    for (const name of fs
      .readdirSync(sessionOwned(parent, uid))
      .filter(isTemporaryFolder))
      try {
        await removeTree(path.dirname(parent), path.join(path.basename(parent), name));
      } catch {
        // What stays is removed with the session.
      }
    sessionOwned(parent, uid);
    const name = TEMPORARY_PREFIX + randomBytes(3).toString("hex");
    const held = holdFolderSync(
      path.join(fs.realpathSync(path.dirname(parent)), path.basename(parent)),
    );
    try {
      fs.mkdirSync(held.at(name), { mode: 0o700 });
    } finally {
      held.close();
    }
    return path.join(parent, name);
  } catch {
    throw sandboxRefusal(serverMessages.sessions.sandboxTemporaryFolder, 409);
  }
}
