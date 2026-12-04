// Sign-in pieces of an ssh2 SFTP connection, shared by the server's SFTP client and the
// vault's relay: the pinned host key, its algorithms, the password methods, the method
// order and the classification of a failed connect. No imports, so the vault daemon can
// load it without the server.

const RSA_ALGORITHMS = ["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"];
const UNREACHABLE = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EADDRNOTAVAIL",
  "EPIPE",
]);

/** The type and blob of a host key line `type base64 [comment]`, or null. */
export function pinnedKey(line) {
  const [type = "", base64 = ""] = String(line || "")
    .trim()
    .split(/\s+/);
  const blob = Buffer.from(base64, "base64");
  const length = Buffer.byteLength(type);
  if (!type || blob.length < 4 + length || blob.readUInt32BE(0) !== length) return null;
  if (blob.subarray(4, 4 + length).toString("latin1") !== type) return null;
  return { type, blob };
}

/** The host key algorithms that verify a pinned key of `type`. */
export function hostKeyAlgorithms(type) {
  return type === "ssh-rsa" ? [...RSA_ALGORITHMS] : [type];
}

/**
 * ssh2 auth methods for a password: `password`, then one keyboard-interactive round
 * that answers a lone hidden prompt once; anything else stays empty. No methods
 * without a non-empty password.
 */
export function passwordMethods(username, password) {
  if (typeof password !== "string" || !password) return [];
  let answered = false;
  return [
    { type: "password", username, password },
    {
      type: "keyboard-interactive",
      username,
      prompt(_name, _instructions, _language, prompts, finish) {
        const single = prompts.length === 1 && !prompts[0].echo && !answered;
        if (single) answered = true;
        finish(prompts.map(() => (single ? password : "")));
      },
    },
  ];
}

/** An ssh2 `authHandler` that offers `methods` in order, each at most once. */
export function authHandler(methods) {
  const queue = [...methods];
  return (methodsLeft) => {
    while (queue.length) {
      const method = queue.shift();
      if (!methodsLeft || methodsLeft.includes(method.type)) return method;
    }
    return false;
  };
}

/** The SFTP problem code of an ssh2 connect error. */
export function connectFailureCode(error, hostRejected) {
  if (hostRejected) return "SFTP_HOST_KEY_MISMATCH";
  if (error?.level === "client-authentication") return "SFTP_AUTH_FAILED";
  if (error?.level === "client-timeout" || error?.code === "ETIMEDOUT")
    return "SFTP_TIMEOUT";
  if (UNREACHABLE.has(error?.code)) return "SFTP_UNREACHABLE";
  if (error?.level === "handshake" && /host key/i.test(String(error?.message)))
    return "SFTP_HOST_KEY_MISMATCH";
  return "SFTP_FAILED";
}
