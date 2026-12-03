// OpenSSH private key texts built in memory, for tests that need many keys or a key
// size ssh-keygen would take minutes to generate.
import { generateKeyPairSync, randomBytes } from "node:crypto";

const string = (bytes) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
};
const u32 = (value) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};

function readString(buffer, at) {
  const length = buffer.readUInt32BE(at);
  return [buffer.subarray(at + 4, at + 4 + length), at + 4 + length];
}

function envelope(blob, privateFields) {
  const check = randomBytes(4);
  let section = Buffer.concat([check, check, ...privateFields.map(string)]);
  const padding = [];
  while ((section.length + padding.length) % 8) padding.push(padding.length + 1);
  section = Buffer.concat([section, Buffer.from(padding)]);
  const body = Buffer.concat([
    Buffer.from("openssh-key-v1\0"),
    string(Buffer.from("none")),
    string(Buffer.from("none")),
    string(Buffer.alloc(0)),
    u32(1),
    string(blob),
    string(section),
  ]);
  const base64 = body
    .toString("base64")
    .match(/.{1,70}/g)
    .join("\n");
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${base64}\n-----END OPENSSH PRIVATE KEY-----\n`;
}

/** A real, usable Ed25519 key in OpenSSH format, made without ssh-keygen. */
export function ed25519KeyText() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pub = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const seed = Buffer.from(privateKey.export({ format: "jwk" }).d, "base64url");
  const type = Buffer.from("ssh-ed25519");
  const blob = Buffer.concat([string(type), string(pub)]);
  return envelope(blob, [type, pub, Buffer.concat([seed, pub]), Buffer.alloc(0)]);
}

/**
 * An unencrypted OpenSSH RSA key text (`rsaText`) with its modulus replaced by a random
 * odd number of `bits` bits: it parses and lists like an RSA key of that size, but its
 * halves do not belong together, so it never passes a signature self-check.
 */
export function widenedRsaKeyText(rsaText, bits) {
  const body = Buffer.from(
    rsaText
      .split("\n")
      .filter((line) => line && !line.startsWith("-----"))
      .join(""),
    "base64",
  );
  let at = 15; // "openssh-key-v1\0"
  for (let skip = 0; skip < 3; skip++) [, at] = readString(body, at);
  at += 4; // number of keys
  [, at] = readString(body, at); // the public blob
  const [section] = readString(body, at);
  // check, check, then type, n, e, d, iqmp, p, q, comment
  const fields = [];
  let field = 8;
  for (let index = 0; index < 8; index++) {
    let value;
    [value, field] = readString(section, field);
    fields.push(value);
  }
  const modulus = randomBytes(Math.ceil(bits / 8));
  const top = bits % 8 || 8;
  modulus[0] = (modulus[0] & ((1 << top) - 1)) | (1 << (top - 1));
  modulus[modulus.length - 1] |= 1;
  // An mpint with its high bit set gets a leading zero byte.
  fields[1] = top === 8 ? Buffer.concat([Buffer.from([0]), modulus]) : modulus;
  const [type, n, e] = fields;
  return envelope(Buffer.concat([string(type), string(e), string(n)]), fields);
}
