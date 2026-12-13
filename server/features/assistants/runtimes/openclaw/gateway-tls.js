import fs from "node:fs";
import path from "node:path";
import { X509Certificate, randomBytes } from "node:crypto";
import { privateFolder } from "../../runtime-paths.js";
import { issueLoopbackCertificate } from "../../../../lib/loopback-certificate.js";

// Regenerated on every start, so one year of validity suffices.
export function issueGatewayCertificate({ now, serial } = {}) {
  return issueLoopbackCertificate({
    commonName: "agentpier-gateway",
    days: 365,
    now,
    serial,
  });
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
