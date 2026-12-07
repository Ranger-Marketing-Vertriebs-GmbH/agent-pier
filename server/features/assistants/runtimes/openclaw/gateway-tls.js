import fs from "node:fs";
import path from "node:path";
import { X509Certificate, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { privateFolder } from "../../runtime-paths.js";
import {
  der,
  ecdsaSha256,
  integer,
  objectId,
  pem,
  sequence,
  time,
} from "../../../../lib/der.js";

const name = sequence(
  der(0x31, sequence(objectId("2.5.4.3"), der(0x0c, Buffer.from("agentpier-gateway")))),
);

export function issueGatewayCertificate({
  now = new Date(),
  serial = randomBytes(16),
} = {}) {
  if (!serial.length) throw Error("Gateway certificate serial must not be empty.");
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const day = 24 * 60 * 60 * 1000;
  // Regenerated on every start, so one year of validity suffices.
  const subjectAltName = sequence(
    objectId("2.5.29.17"),
    der(0x04, sequence(der(0x87, Buffer.from([127, 0, 0, 1])))),
  );
  const certificate = sequence(
    der(0xa0, integer(Buffer.from([2]))),
    integer(serial),
    ecdsaSha256,
    name,
    sequence(time(new Date(now - day)), time(new Date(+now + 365 * day))),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, sequence(subjectAltName)),
  );
  const signature = sign("sha256", certificate, privateKey);
  const cert = pem(
    "CERTIFICATE",
    sequence(certificate, ecdsaSha256, der(0x03, Buffer.from([0]), signature)),
  );
  return { cert, key: privateKey.export({ type: "pkcs8", format: "pem" }) };
}

function replacePrivate(file, content) {
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
  fs.renameSync(temporary, file);
}

// A fresh pair on every start keeps rotation simple: the client re-reads the pin
// from this private folder for each connection and never learns it from the network.
export function prepareGatewayTls(paths) {
  const directory = privateFolder(path.join(paths.root, "tls"));
  const certPath = path.join(directory, "gateway-cert.pem");
  const keyPath = path.join(directory, "gateway-key.pem");
  const { cert, key } = issueGatewayCertificate();
  replacePrivate(keyPath, key);
  replacePrivate(certPath, cert);
  return { certPath, keyPath };
}

export function readGatewayPin(certPath) {
  const stat = fs.lstatSync(certPath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536)
    throw Object.assign(Error("Unsafe Gateway certificate."), { code: "TLS_PIN" });
  const cert = fs.readFileSync(certPath, "utf8");
  return { cert, fingerprint: new X509Certificate(cert).fingerprint256 };
}
