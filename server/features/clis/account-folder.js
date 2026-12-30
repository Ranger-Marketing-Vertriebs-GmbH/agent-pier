import fs from "node:fs";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { privateFolder, problem } from "../../lib/storage.js";

/**
 * The folder `name` of an account's profile `root`, created when missing. The account's
 * sessions may write the profile: a folder one of them replaced by a link is refused,
 * so neither its mode nor a file AgentPier keeps in it is changed behind that link.
 */
export function accountFolder(root, name) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  return privateFolder(path.join(root, name), () =>
    problem(serverMessages.sessions.sandboxFolderReplaced, 409),
  );
}
