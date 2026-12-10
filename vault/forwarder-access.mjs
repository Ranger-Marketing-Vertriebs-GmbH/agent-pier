// The access check of the vault's forwarder (vault protocol 10): a forward's control
// header carries the installation's access key before its refs, a management URL
// carries it as its path prefix (vault-access-wire.js). Both answer what is left once the
// key is taken off, or null when the key is missing or not the installation's; the key
// itself goes no further.
import {
  splitKeyedControl,
  splitKeyedTokenPath,
} from "../server/features/ssh/vault-access-wire.js";

/** `{ refs }` (the control value without the key) of an admitted forward, or null. */
export function admitForward(gate, value) {
  const keyed = splitKeyedControl(value);
  if (!keyed || !gate.accepts(keyed.key)) return null;
  return { refs: keyed.refs };
}

/** `{ path }` (below VAULT_TOKEN_PATH) of an admitted management URL, or null. */
export function admitManagement(gate, url) {
  const keyed = splitKeyedTokenPath(url);
  if (!keyed || !gate.accepts(keyed.key)) return null;
  return { path: keyed.path };
}
