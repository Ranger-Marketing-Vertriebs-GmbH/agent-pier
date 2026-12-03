// The file key backend: managed private keys are files under
// `<dataDir>/ssh/identities/<keyId>/identity`, read per signature and never kept. The
// key store still creates and deletes those files itself, so `generate`, `import` and
// `remove` do nothing here.
import fs from "node:fs";
import path from "node:path";
import { privateFile } from "../memory/memory-validation.js";
import { signUserauth } from "./ssh-agent-keys.js";
import { codedError, keyIdPattern } from "./ssh-agent-shared.js";

const maxIdentity = 65536;

const identityPath = (dataDir, keyId) =>
  path.join(dataDir, "ssh", "identities", keyId, "identity");

/** The private key of one catalog key, read per signature and never kept. */
export function readIdentityFile(dataDir, keyId) {
  if (typeof keyId !== "string" || !keyIdPattern.test(keyId))
    throw codedError("SSH_AGENT_KEY_UNSUPPORTED", "Invalid SSH key id");
  return privateFile(identityPath(dataDir, keyId), { max: maxIdentity });
}

export function createFileKeyBackend({ dataDir }) {
  const root = path.resolve(dataDir);
  const unsupported = () =>
    codedError("SSH_KEY_BACKEND_UNSUPPORTED", "The file key backend keeps its own keys");
  return {
    mode: "file",
    agentSocket: null,
    async generate() {
      throw unsupported();
    },
    async import() {
      throw unsupported();
    },
    async sign(key, data, flags, options) {
      return signUserauth(readIdentityFile(root, key?.id), data, flags, options);
    },
    async remove() {},
    async has(key) {
      if (typeof key?.id !== "string" || !keyIdPattern.test(key.id)) return false;
      return fs.existsSync(identityPath(root, key.id));
    },
    async probe() {},
  };
}
