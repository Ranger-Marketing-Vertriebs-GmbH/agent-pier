// A self-signed certificate for a TLS listener on 127.0.0.1, issued without openssl:
// the OpenClaw gateway (gateway-tls.js) and the session tools door
// (door-certificate.js) each pin theirs instead of trusting a CA.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { der, ecdsaSha256, integer, objectId, pem, sequence, time } from "./der.js";

const day = 24 * 60 * 60 * 1000;
const subjectAltName = sequence(
  objectId("2.5.29.17"),
  der(0x04, sequence(der(0x87, Buffer.from([127, 0, 0, 1])))),
);
// basicConstraints, critical, CA:FALSE (an empty SEQUENCE): the key signs no certificate.
const notCa = sequence(
  objectId("2.5.29.19"),
  der(0x01, Buffer.from([0xff])),
  der(0x04, sequence()),
);
// extendedKeyUsage: serverAuth only.
const serverAuth = sequence(
  objectId("2.5.29.37"),
  der(0x04, sequence(objectId("1.3.6.1.5.5.7.3.1"))),
);

/**
 * An EC P-256 certificate and its PKCS#8 key (PEM), valid from a day before `now`
 * for `days` days, with `commonName` as subject and issuer and `IP:127.0.0.1` as its
 * only name. `endEntity` adds basicConstraints CA:FALSE and extendedKeyUsage
 * serverAuth, so the certificate can never act as a CA when a client trusts it.
 */
export function issueLoopbackCertificate({
  commonName,
  days,
  endEntity = false,
  now = new Date(),
  serial = randomBytes(16),
}) {
  if (!serial.length) throw Error("Certificate serial must not be empty.");
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const name = sequence(
    der(0x31, sequence(objectId("2.5.4.3"), der(0x0c, Buffer.from(commonName)))),
  );
  const extensions = endEntity ? [subjectAltName, notCa, serverAuth] : [subjectAltName];
  const certificate = sequence(
    der(0xa0, integer(Buffer.from([2]))),
    integer(serial),
    ecdsaSha256,
    name,
    sequence(time(new Date(now - day)), time(new Date(+now + days * day))),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, sequence(...extensions)),
  );
  const signature = sign("sha256", certificate, privateKey);
  const cert = pem(
    "CERTIFICATE",
    sequence(certificate, ecdsaSha256, der(0x03, Buffer.from([0]), signature)),
  );
  return { cert, key: privateKey.export({ type: "pkcs8", format: "pem" }) };
}
