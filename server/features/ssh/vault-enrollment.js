// Which AgentPier instances use the SSH key vault. A root-owned file written by the
// vault setup command lists them (`{ version: 1, instances: [{ uid, dataDir, instanceId,
// socket, passwordlessSudo, enrolledAt }] }`); an instance that is not listed keeps its
// keys as files. A file that is missing, untrusted or malformed means "not enrolled",
// never a crash.
import fs from "node:fs";
import path from "node:path";

export const enrollmentFile = "/etc/agentpier-vault/enrolled.json";
const maxEnrollmentBytes = 1024 * 1024;

function realOrLiteral(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return target;
  }
}

// Root-owned and writable by nobody else; a symlink is not trusted.
export function trustedStat(stat, { directory }) {
  if (stat.isSymbolicLink()) return false;
  if (directory ? !stat.isDirectory() : !stat.isFile()) return false;
  return stat.uid === 0 && (stat.mode & 0o022) === 0;
}

// The entries of one enrollment file, or null when it is missing, untrusted or
// malformed (each but a missing file is reported through `warn`).
function readInstances(target, { checkTrust, isTrusted, warn }) {
  let text;
  try {
    const stat = fs.lstatSync(target);
    if (checkTrust) {
      const parent = fs.lstatSync(path.dirname(target));
      if (
        !isTrusted(stat, { directory: false }) ||
        !isTrusted(parent, { directory: true })
      ) {
        warn(
          `Ignoring the vault enrollment ${target}: it is not owned by root or is writable by others`,
        );
        return null;
      }
    }
    if (!stat.isFile() || stat.size > maxEnrollmentBytes) throw new Error("not a file");
    text = fs.readFileSync(target, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    warn(`Ignoring the vault enrollment ${target}: it cannot be read`);
    return null;
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed?.version !== 1 || !Array.isArray(parsed.instances))
      throw new Error("shape");
    return parsed.instances;
  } catch {
    warn(`Ignoring the vault enrollment ${target}: it is malformed`);
    return null;
  }
}

// This instance's entry of `instances`; `listed` says whether any entry names this uid.
function findEntry(instances, { dataDir, uid }) {
  const own = realOrLiteral(path.resolve(dataDir));
  let listed = false;
  for (const entry of instances ?? []) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.uid !== uid) continue;
    listed = true;
    if (typeof entry.dataDir !== "string" || !path.isAbsolute(entry.dataDir)) continue;
    if (realOrLiteral(entry.dataDir) !== own) continue;
    if (typeof entry.socket !== "string" || !path.isAbsolute(entry.socket)) continue;
    if (typeof entry.instanceId !== "string" || !entry.instanceId) continue;
    return {
      listed,
      entry: {
        instanceId: entry.instanceId,
        socket: entry.socket,
        passwordlessSudo: entry.passwordlessSudo === true,
      },
    };
  }
  return { listed, entry: null };
}

/**
 * Reads the enrollment. Returns the entry for this uid and data directory as
 * `{ instanceId, socket, passwordlessSudo, file }` (`file`: the enrollment file it came
 * from), or null. `warn(message)` is called once when a file exists but cannot be
 * trusted or understood; `notice(message)` when the file lists this uid but no entry
 * matches this data directory.
 *
 * The root-owned file (`systemFile`) is read first and must be owned by root and
 * writable by nobody else. `AGENTPIER_VAULT_ENROLLMENT` is a test hook: when it names
 * an absolute path, that file is read without the ownership check, but only when the
 * root-owned file does not enroll this instance, so it can add vault mode and never
 * remove it. A relative value is ignored. `file`, `systemFile` and `isTrusted` are for
 * tests and only passed in code: an absolute `file` replaces both files.
 */
export function readEnrollment({
  dataDir,
  file,
  uid = process.getuid?.(),
  warn = () => {},
  notice = () => {},
  systemFile = enrollmentFile,
  isTrusted = trustedStat,
}) {
  const absolute = (value) => typeof value === "string" && path.isAbsolute(value);
  const sources = absolute(file)
    ? [[file, false]]
    : [
        [systemFile, true],
        ...(absolute(process.env.AGENTPIER_VAULT_ENROLLMENT)
          ? [[process.env.AGENTPIER_VAULT_ENROLLMENT, false]]
          : []),
      ];
  let listed = false;
  for (const [target, checkTrust] of sources) {
    const instances = readInstances(target, { checkTrust, isTrusted, warn });
    const found = findEntry(instances, { dataDir, uid });
    if (found.entry) return { ...found.entry, file: target };
    listed ||= found.listed;
  }
  if (listed)
    notice("This data directory is not enrolled in the key vault; using key files.");
  return null;
}
