// Where a service key lives, as a record or a settings view shows it (ADR 0011): in the
// vault (its marker), missing (a marker the vault does not list), or a file, with the
// reason it stayed one. Nothing outside vault mode, and nothing without a key.
import { validRef, validSecret } from "./vault-token-wire.js";

/**
 * `{ keyStorage, keyFileReason }` for a key of `kind` bound to `placement`: `ref` its
 * marker, `secret` its plaintext. A marker counts while the vault holds it or has not
 * answered yet; a plaintext key gives the backend's reason, else "outside-limits"
 * when the vault would refuse it.
 */
export function keyStorageOf(tokens, { kind, placement, ref = null, secret = null }) {
  if (tokens?.mode !== "vault") return { keyStorage: null, keyFileReason: null };
  if (validRef(ref))
    return {
      keyStorage: tokens.holds(ref) === false ? "missing" : "vault",
      keyFileReason: null,
    };
  if (typeof secret !== "string" || !secret)
    return { keyStorage: null, keyFileReason: null };
  return {
    keyStorage: "file",
    keyFileReason:
      tokens.fileReasonFor(kind) ??
      (validSecret(placement, secret, kind) ? null : "outside-limits"),
  };
}
