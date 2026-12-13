// The session tools door's TLS certificate: self-signed for 127.0.0.1 and handed to
// each CLI as the one file it trusts for the door (the CLI's extra-CA variable), so a
// CLI verifies the door before it sends a bearer. Another program on the port cannot
// present it without the key, which never leaves <dataDir>/session-tools-door.
import fs from "node:fs";
import path from "node:path";
import { X509Certificate, createPrivateKey } from "node:crypto";
import { issueLoopbackCertificate } from "../../lib/loopback-certificate.js";
import { privateFolder, writePrivateText } from "../../lib/storage.js";

/** How long an issued certificate is valid. */
export const certificateDays = 5 * 365 + 1;
/** A certificate with less time left than this is replaced at the next start. */
export const renewalDays = 30;
const day = 24 * 60 * 60 * 1000;

/** Reads a small regular file of ours, never through a link. */
function readOwn(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.size > 65536 ||
      (process.getuid && stat.uid !== process.getuid())
    )
      throw Error("Unsafe certificate file.");
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/** The saved pair when it parses, belongs together and stays valid long enough. */
function saved(certFile, keyFile, now) {
  try {
    const cert = readOwn(certFile);
    const key = readOwn(keyFile);
    const x509 = new X509Certificate(cert);
    if (!x509.checkPrivateKey(createPrivateKey(key))) return null;
    if (Date.parse(x509.validFrom) > +now) return null;
    if (Date.parse(x509.validTo) - now < renewalDays * day) return null;
    return { cert, key };
  } catch {
    return null;
  }
}

/**
 * The door's certificate and key in `dir` (cert.pem, key.pem; both 0600): the saved
 * pair, because running CLIs read their trust file once at their start, or a new one
 * when none can be read or it ends within `renewalDays`. `{ certFile, cert, key,
 * replaced }`, `replaced` when a new pair took the place of a saved certificate
 * (running sessions trust the old one); throws when a new pair cannot be written.
 */
export function doorCertificate(dir, { now = new Date() } = {}) {
  privateFolder(dir);
  const certFile = path.join(dir, "cert.pem");
  const keyFile = path.join(dir, "key.pem");
  const kept = saved(certFile, keyFile, now);
  if (kept) return { certFile, ...kept, replaced: false };
  const replaced = fs.existsSync(certFile);
  const pair = issueLoopbackCertificate({
    commonName: "agentpier-session-tools",
    days: certificateDays,
    endEntity: true,
    now,
  });
  // Each file is replaced atomically; a start that stops between the two leaves a
  // pair that does not belong together, which the next start replaces.
  writePrivateText(keyFile, pair.key);
  writePrivateText(certFile, pair.cert);
  return { certFile, ...pair, replaced };
}
