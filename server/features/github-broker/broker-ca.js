import fs from "node:fs";
import path from "node:path";
import {
  X509Certificate,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import tls from "node:tls";
import {
  der,
  ecdsaSha256,
  integer,
  objectId,
  pem,
  sequence,
  time,
} from "../../lib/der.js";

// The broker ends the TLS connection of a session's git for GitHub hosts. This
// module is its certificate authority: one long-lived CA per installation and
// short-lived leaf certificates per host name, made without an openssl binary.
const DAY = 24 * 60 * 60 * 1000;
const CA_VALIDITY = 3652 * DAY;
const LEAF_VALIDITY = 7 * DAY;
const LEAF_BACKDATE = 60 * 60 * 1000;
const LEAF_RENEW_BEFORE = DAY;

const CA_NAME = "AgentPier GitHub Broker CA";
const octets = (bytes) => der(0x04, bytes);
const name = (commonName) =>
  sequence(
    der(0x31, sequence(objectId("2.5.4.3"), der(0x0c, Buffer.from(commonName, "utf8")))),
  );
const extension = (oid, value) =>
  sequence(objectId(oid), der(0x01, Buffer.from([0xff])), octets(value));
const plainExtension = (oid, value) => sequence(objectId(oid), octets(value));
const keyIdentifier = (spki) =>
  createHash("sha256").update(spki).digest().subarray(0, 20);
// Positive 128-bit serial: the top bit stays clear so the INTEGER is never negative.
function serialNumber() {
  const bytes = randomBytes(16);
  bytes[0] &= 0x7f;
  bytes[15] |= 1;
  return bytes;
}

function issue({
  subject,
  issuer,
  publicKey,
  signingKey,
  issuerKeyId,
  now,
  validity,
  extensions,
}) {
  const spki = publicKey.export({ type: "spki", format: "der" });
  const subjectKeyId = keyIdentifier(spki);
  const authorityKeyId = issuerKeyId ?? subjectKeyId;
  const body = sequence(
    der(0xa0, integer(Buffer.from([2]))),
    integer(serialNumber()),
    ecdsaSha256,
    name(issuer),
    sequence(time(new Date(now - extensions.backdate)), time(new Date(now + validity))),
    name(subject),
    spki,
    der(
      0xa3,
      sequence(
        ...extensions.list,
        plainExtension("2.5.29.14", octets(subjectKeyId)),
        plainExtension("2.5.29.35", sequence(der(0x80, authorityKeyId))),
      ),
    ),
  );
  const signature = sign("sha256", body, signingKey);
  return pem(
    "CERTIFICATE",
    sequence(body, ecdsaSha256, der(0x03, Buffer.from([0]), signature)),
  );
}

const caExtensions = {
  backdate: DAY,
  list: [
    // CA:TRUE, pathlen:0 and keyCertSign (bit 5), both critical.
    extension(
      "2.5.29.19",
      sequence(der(0x01, Buffer.from([0xff])), integer(Buffer.from([0]))),
    ),
    extension("2.5.29.15", der(0x03, Buffer.from([2, 0x04]))),
  ],
};
const leafExtensions = (host) => ({
  backdate: LEAF_BACKDATE,
  list: [
    extension("2.5.29.19", sequence()),
    // digitalSignature (bit 0).
    extension("2.5.29.15", der(0x03, Buffer.from([7, 0x80]))),
    plainExtension("2.5.29.37", sequence(objectId("1.3.6.1.5.5.7.3.1"))),
    plainExtension("2.5.29.17", sequence(der(0x82, Buffer.from(host, "ascii")))),
  ],
});

function hostnameOf(value) {
  const host = typeof value === "string" ? value.toLowerCase() : "";
  if (
    host.length > 253 ||
    !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(host)
  )
    throw new Error("Invalid hostname for a broker certificate.");
  return host;
}

function writeAtomic(file, content, mode) {
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(temporary, content, { mode, flag: "wx" });
  fs.chmodSync(temporary, mode);
  fs.renameSync(temporary, file);
}

function createCa(now) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const certPem = issue({
    subject: CA_NAME,
    issuer: CA_NAME,
    publicKey,
    signingKey: privateKey,
    now,
    validity: CA_VALIDITY,
    extensions: caExtensions,
  });
  return { certPem, keyPem: privateKey.export({ type: "pkcs8", format: "pem" }) };
}

const spkiOf = (key) => key.export({ type: "spki", format: "der" });

// The pair on disk, or null when a file is missing, unreadable, expired or the
// certificate does not belong to the key. Nothing here puts key bytes in a message.
function readPair(caFile, keyFile, now) {
  try {
    const caPem = fs.readFileSync(caFile, "utf8");
    const caKey = createPrivateKey(fs.readFileSync(keyFile));
    const certificate = new X509Certificate(caPem);
    if (!spkiOf(certificate.publicKey).equals(spkiOf(createPublicKey(caKey))))
      return null;
    if (Date.parse(certificate.validTo) <= now) return null;
    return { caPem, caKey };
  } catch {
    return null;
  }
}

// Both files are written into a fresh private folder beside the target and moved
// into place; the pair is then read back, so a second process that raced us ends up
// with whatever consistent pair is on disk instead of a mismatched one.
function replacePair(dir, caFile, keyFile, now) {
  const staging = fs.mkdtempSync(path.join(path.dirname(dir), ".broker-ca-"));
  try {
    const created = createCa(now);
    writeAtomic(path.join(staging, "ca-key.pem"), created.keyPem, 0o600);
    writeAtomic(path.join(staging, "ca.pem"), created.certPem, 0o644);
    fs.renameSync(path.join(staging, "ca-key.pem"), keyFile);
    fs.renameSync(path.join(staging, "ca.pem"), caFile);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

export function loadBrokerCa({ dir, now = Date.now }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const caFile = path.join(dir, "ca.pem");
  const keyFile = path.join(dir, "ca-key.pem");
  let pair = readPair(caFile, keyFile, now());
  for (let attempt = 0; !pair && attempt < 2; attempt++) {
    replacePair(dir, caFile, keyFile, now());
    pair = readPair(caFile, keyFile, now());
  }
  if (!pair) throw new Error("The broker certificate authority could not be stored.");
  if (fs.existsSync(keyFile)) fs.chmodSync(keyFile, 0o600);
  let { caPem, caKey } = pair;
  let issuerKeyId = keyIdentifier(spkiOf(createPublicKey(caKey)));
  // Another process may have replaced the pair after we loaded it. Notice that by the
  // identity of ca.pem (moved in last) and adopt a consistent pair; never write here.
  const identity = () => {
    try {
      const stat = fs.statSync(caFile);
      return `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
    } catch {
      return null;
    }
  };
  let seen = identity();
  const leaves = new Map();
  function followDisk() {
    const found = identity();
    if (found === seen) return;
    const next = readPair(caFile, keyFile, now());
    if (!next) return;
    seen = found;
    ({ caPem, caKey } = next);
    issuerKeyId = keyIdentifier(spkiOf(createPublicKey(caKey)));
    leaves.clear();
  }

  function contextFor(hostname) {
    const host = hostnameOf(hostname);
    followDisk();
    const current = now();
    const cached = leaves.get(host);
    if (cached && current < cached.renewAt) return cached.context;
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const cert = issue({
      subject: host,
      issuer: CA_NAME,
      publicKey,
      signingKey: caKey,
      issuerKeyId,
      now: current,
      validity: LEAF_VALIDITY,
      extensions: leafExtensions(host),
    });
    const context = tls.createSecureContext({
      key: privateKey.export({ type: "pkcs8", format: "pem" }),
      cert,
    });
    leaves.set(host, { context, renewAt: current + LEAF_VALIDITY - LEAF_RENEW_BEFORE });
    return context;
  }

  return {
    caFile,
    get caPem() {
      return caPem;
    },
    contextFor,
  };
}
