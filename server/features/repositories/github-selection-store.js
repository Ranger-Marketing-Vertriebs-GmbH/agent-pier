import fs from "node:fs";
import path from "node:path";
import { readJson, writeJsonAtomic } from "../../../vendor/agentbus/core/fsx.js";
import { nativeHost, validId } from "./session-git-credential.js";

/**
 * The GitHub selection the server acts on for a folder under github-sessions/ (a
 * session's or an agent shell's): which connection's token goes to which host. It is
 * kept in github-selections/<id>.json, which no session is granted. The copy in the
 * folder itself (selection.json) is for the session's git helper only: a sandboxed
 * session may rewrite it, so the server never reads it.
 */
const file = (dataDir, id) => {
  if (!validId(id)) throw Error("Invalid GitHub selection id.");
  return path.join(dataDir, "github-selections", `${id}.json`);
};
export function saveSelection(dataDir, id, selections) {
  writeJsonAtomic(file(dataDir, id), { id, selections });
}
export function removeSelection(dataDir, id) {
  fs.rmSync(file(dataDir, id), { force: true });
}
/** The kept selection `{ id, selections }`, or null when there is none or it is invalid. */
export function savedSelection(dataDir, id) {
  let record;
  try {
    record = readJson(file(dataDir, id));
  } catch {
    return null;
  }
  const valid =
    record?.id === id &&
    Array.isArray(record.selections) &&
    record.selections.length <= 1000 &&
    record.selections.every(
      (item) =>
        validId(item?.credentialId) && nativeHost(`https://${item.host}`) === item.host,
    );
  return valid ? record : null;
}
/** Whether no kept selection exists at all (a damaged one is not missing). */
export function selectionMissing(dataDir, id) {
  try {
    fs.lstatSync(file(dataDir, id));
    return false;
  } catch (error) {
    return error.code === "ENOENT";
  }
}
/**
 * A session folder from before the server kept its own selection: the selection a
 * launch in the folder of the session's record would get now (`select(cwd)`), kept
 * from then on. Null without a record, as for agent shells, which prepareAgent
 * writes again.
 */
export function recordedSelection(dataDir, id, select) {
  try {
    const session = readJson(path.join(dataDir, "sessions", `${id}.json`));
    if (session?.id !== id || typeof session.cwd !== "string") return null;
    const selections = select(fs.realpathSync(session.cwd));
    saveSelection(dataDir, id, selections);
    return { id, selections };
  } catch {
    return null;
  }
}
