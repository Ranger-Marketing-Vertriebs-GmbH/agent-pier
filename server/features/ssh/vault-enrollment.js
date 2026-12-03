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

/**
 * Reads the enrollment file. Returns the entry for this uid and data directory as
 * `{ instanceId, socket, passwordlessSudo }`, or null. `warn(message)` is called once
 * when the file exists but cannot be trusted or understood.
 *
 * `AGENTPIER_VAULT_ENROLLMENT` is a test hook: when it names an absolute path, that file
 * is read without the ownership check (tests cannot create root-owned files). A relative
 * value is ignored, so it cannot redirect a real installation to a file in the current
 * directory.
 */
export function readEnrollment({
  dataDir,
  file = process.env.AGENTPIER_VAULT_ENROLLMENT,
  uid = process.getuid?.(),
  warn = () => {},
}) {
  const override = typeof file === "string" && path.isAbsolute(file);
  const target = override ? file : enrollmentFile;
  let text;
  try {
    const stat = fs.lstatSync(target);
    if (!override) {
      const parent = fs.lstatSync(path.dirname(target));
      if (
        !trustedStat(stat, { directory: false }) ||
        !trustedStat(parent, { directory: true })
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
  let instances;
  try {
    const parsed = JSON.parse(text);
    if (parsed?.version !== 1 || !Array.isArray(parsed.instances))
      throw new Error("shape");
    instances = parsed.instances;
  } catch {
    warn(`Ignoring the vault enrollment ${target}: it is malformed`);
    return null;
  }
  const own = realOrLiteral(path.resolve(dataDir));
  for (const entry of instances) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.uid !== uid) continue;
    if (typeof entry.dataDir !== "string" || !path.isAbsolute(entry.dataDir)) continue;
    if (realOrLiteral(entry.dataDir) !== own) continue;
    if (typeof entry.socket !== "string" || !path.isAbsolute(entry.socket)) continue;
    if (typeof entry.instanceId !== "string" || !entry.instanceId) continue;
    return {
      instanceId: entry.instanceId,
      socket: entry.socket,
      passwordlessSudo: entry.passwordlessSudo === true,
    };
  }
  return null;
}
