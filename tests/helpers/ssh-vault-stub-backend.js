// A vault-mode key backend for real OpenSSH tests without the vault daemon: it makes
// its keys with ssh-keygen in `folder` and signs with them in process. Its
// `agentSocket` is a path no test listens on, so any `ssh` pointed at it fails and any
// argument naming it is found. `signed` counts the signatures it made.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { publicKeyBlob, signUserauth } from "../../server/features/ssh/ssh-agent-keys.js";

export function vaultStubBackend(folder) {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const keys = new Map();
  const blobKey = (line) => publicKeyBlob(line).toString("base64");
  let count = 0;
  const backend = {
    mode: "vault",
    agentSocket: path.join(folder, "vault-agent.sock"),
    signed: 0,
    async generate() {
      count += 1;
      const file = path.join(folder, `key-${count}`);
      execFileSync("ssh-keygen", ["-q", "-N", "", "-t", "ed25519", "-C", "", "-f", file]);
      const publicKey = fs
        .readFileSync(`${file}.pub`, "utf8")
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .join(" ");
      keys.set(blobKey(publicKey), fs.readFileSync(file, "utf8"));
      return { publicKey };
    },
    async import() {
      throw new Error("not supported by the stub");
    },
    async sign(key, data, flags, options = {}) {
      const blob = Buffer.isBuffer(options.keyBlob)
        ? options.keyBlob.toString("base64")
        : blobKey(key.publicKey);
      const privateText = keys.get(blob);
      if (!privateText) throw Object.assign(new Error("unknown key"), { code: "x" });
      backend.signed += 1;
      return signUserauth(privateText, data, flags, options);
    },
    async has(key) {
      return keys.has(blobKey(key.publicKey));
    },
    async remove(key) {
      keys.delete(blobKey(key.publicKey));
    },
    async probe() {
      return 9;
    },
  };
  return backend;
}
