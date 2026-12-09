// The seam between AgentPier's HTTP tokens (Plane connections, Telegram channels,
// speech providers) and where they live, beside the key and password backends. The
// file backend leaves every token with its store as today; the vault backend
// (token-backend-vault.js) hands new tokens to the vault daemon, which inserts them
// into requests sent through its forwarder socket and never returns one.
//
// backend.mode              "file" | "vault"
// backend.fileReason        null | "update-needed" | "no-forwarder" | "proxy-or-ca": why new
//                           tokens stay files, as the last probe saw it (always null for files)
// backend.fileReasonFor(kind)
//                           the same for tokens of `kind`: a kind may need a later vault
//                           protocol (github needs 4, model-key 5, the service kinds 6, mcp-header 7, oauth 8)
//                           and then reads "update-needed"
// backend.onReachability    (reachable) => void | null
// backend.onChange          () => void | null; held refs or a file reason changed
// await backend.probe()     { version, forwarder, tokens }; renews the held refs when the vault
//                           serves the forwarder; the file backend answers
//                           { version: 0, forwarder: null, tokens: null }
// await backend.put({ kind, origin, placement }, secret)
//                           the new ref, or null when the token is to stay with the store as
//                           plaintext (file mode, fileReasonFor(kind), or outside the vault's
//                           limits)
// await backend.putLogin({ origin, tokenEndpoint, clientId, resource?, scope? },
//                         { access, refresh, expiresAt })
//                           the new ref of an OAuth login (kind oauth, protocol 8), or null when
//                           it stays with its store; the file backend always answers null
// await backend.remove(ref) void; an unknown ref is fine; does nothing while no forwarder
//                           is served
// await backend.list()      [{ ref, kind, origin, placement }], an oauth entry also with
//                           tokenEndpoint, clientId, resource?, scope?, expiresAt,
//                           generation and state (never a token); renews the held refs; the
//                           vault only; [] while no forwarder is served (held refs unchanged)
// backend.holds(ref)        true | false | null (null: the vault has not answered yet)
// backend.record(ref)       one entry of list() as the vault last listed it,
//                           or null
// backend.access(ref)       { ref, fetchImpl, connect }: fetchImpl is vaultFetch(ref);
//                           connect(url, options) opens a WebSocket through the vault
//                           (vault-websocket.js)
//
// The vault backend runs probe, put, remove and list one at a time, each asking for the
// version first. A vault that does not answer rejects with SSH_VAULT_UNREACHABLE (503)
// and changes nothing: no token becomes a file, and the held refs stay as the vault last
// listed them. A vault that answers without serving a forwarder is reachable. No error
// or log carries a token.
//
// Each token store offers an adapter to the move and the reconciliation:
//
// adapter.kind                     "plane" | "telegram-channel" | "speech" | "github" |
//                                  "agent-telegram" | "deepgram" | "brave"
// adapter.markers()                string[]: every ref the store names; throws when the store
//                                  cannot be read
// adapter.markerGroups?()          string[][]: the same refs grouped per token, for a store
//                                  whose token has several records (github: one per origin);
//                                  without it every ref is a token of its own
// adapter.plaintext()              [{ id, origin, placement, secret }]: tokens the store still
//                                  holds as plaintext
// adapter.commit(id, ref, secret)  boolean: replaces the plaintext of `id` with the marker `ref`,
//                                  only while the store still holds exactly `secret` for `id`
// adapter.settle()                 void: after a run's commits, removes what a database keeps of
//                                  the plaintext (no-op for files)
// adapter.takeIn(ref, secret)      boolean: file mode; when an entry names `ref`, writes `secret`
//                                  back as its plaintext and drops the marker
//
// The github adapter has no commit (its move is GithubTokenVault.moveAll, kept out of
// moveTokensToVault), and its takeIn writes the token decoded from the Basic value.
import { createVaultTokenBackend, ownNetworkSettings } from "./token-backend-vault.js";

export { createVaultTokenBackend, ownNetworkSettings };

export function createFileTokenBackend() {
  return {
    mode: "file",
    fileReason: null,
    onReachability: null,
    onChange: null,
    async probe() {
      return { version: 0, forwarder: null, tokens: null };
    },
    fileReasonFor() {
      return null;
    },
    async put() {
      return null;
    },
    async putLogin() {
      return null;
    },
    async remove() {},
    async list() {
      return [];
    },
    holds() {
      return false;
    },
    record() {
      return null;
    },
    access() {
      throw new TypeError("Tokens in file mode are not used through the vault");
    },
  };
}

// The vault backend exactly when the key backend is the vault's: one enrollment decides
// keys, passwords and tokens.
export function createTokenBackend({ keyBackend, env = process.env }) {
  if (keyBackend?.mode === "vault")
    return createVaultTokenBackend({ socket: keyBackend.agentSocket, env });
  return createFileTokenBackend();
}
