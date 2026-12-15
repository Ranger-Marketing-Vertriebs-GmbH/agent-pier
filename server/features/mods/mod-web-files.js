import fs from "node:fs";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { webRootOf } from "./mod-manifest.js";

// The only types a mod's web folder serves; any other extension is a 404.
const TYPES = {
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

/** The extensions served from a mod's web folder (mod_check reports any other). */
export const SERVED_EXTENSIONS = Object.keys(TYPES);

const unknown = (id) =>
  Object.assign(new Error(serverMessages.mods.modUnknown(id)), {
    code: "MOD_UNKNOWN",
    status: 404,
  });

const inside = (root, target) => {
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};

/** The URL of the entry of an enabled, installed mod with a web part, else null. */
export function webEntryOf(record) {
  if (!record.enabled || !record.revision || !record.manifest?.web) return null;
  const entry = path.posix.relative(webRootOf(record.manifest), record.manifest.web);
  return { entry: `/api/mods/${record.id}/web/${record.revision}/${entry}` };
}

/**
 * A file of the active revision's web folder: `{ path, type }`, else MOD_UNKNOWN (404).
 * The real path (symbolic links resolved) must stay inside the folder.
 */
export function resolveWebFile({ store, enabledGlobally }, id, revision, relative) {
  let record;
  try {
    record = store.get(id);
  } catch {
    throw unknown(id);
  }
  const folder = record.manifest && webRootOf(record.manifest);
  if (
    !enabledGlobally ||
    !record.enabled ||
    !folder ||
    !record.revision ||
    revision !== record.revision ||
    typeof relative !== "string" ||
    !relative ||
    relative.includes("\0")
  )
    throw unknown(id);
  const type = TYPES[path.extname(relative).toLowerCase()];
  if (!type) throw unknown(id);
  try {
    const root = fs.realpathSync(path.join(store.revisionDir(id, revision), folder));
    const real = fs.realpathSync(path.resolve(root, relative));
    if (!inside(root, real) || !fs.statSync(real).isFile()) throw unknown(id);
    return { path: real, type };
  } catch {
    throw unknown(id);
  }
}
