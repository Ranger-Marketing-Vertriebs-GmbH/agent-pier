// Minimal DER writer: Node can sign but not issue X.509 certificates, and the
// callers must not depend on an openssl binary being installed on the host.
function length(size) {
  if (size < 128) return Buffer.from([size]);
  const bytes = [];
  for (let rest = size; rest; rest >>= 8) bytes.unshift(rest & 255);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
export const der = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
export const sequence = (...parts) => der(0x30, ...parts);
export function objectId(text) {
  const [first, second, ...rest] = text.split(".").map(Number);
  const bytes = [40 * first + second];
  for (const value of rest) {
    const encoded = [value & 127];
    for (let next = value >> 7; next; next >>= 7) encoded.unshift((next & 127) | 128);
    bytes.push(...encoded);
  }
  return der(0x06, Buffer.from(bytes));
}
// DER INTEGERs are minimal: OpenSSL rejects a redundant leading zero byte.
export function integer(bytes) {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0 && !(bytes[start + 1] & 0x80))
    start++;
  const minimal = bytes.subarray(start);
  return der(
    0x02,
    minimal[0] & 0x80 ? Buffer.concat([Buffer.from([0]), minimal]) : minimal,
  );
}
// RFC 5280: UTCTime through 2049, GeneralizedTime from 2050 on.
export function time(date) {
  const digits = date.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return date.getUTCFullYear() < 2050
    ? der(0x17, Buffer.from(`${digits.slice(2)}Z`))
    : der(0x18, Buffer.from(`${digits}Z`));
}
export const ecdsaSha256 = sequence(objectId("1.2.840.10045.4.3.2"));
export const pem = (label, bytes) =>
  `-----BEGIN ${label}-----\n${bytes
    .toString("base64")
    .match(/.{1,64}/g)
    .join("\n")}\n-----END ${label}-----\n`;
