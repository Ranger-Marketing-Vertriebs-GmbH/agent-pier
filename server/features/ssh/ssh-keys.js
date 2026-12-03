import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { problem } from "../../lib/storage.js";
import { privateKeyPublicLine } from "./ssh-agent-keys.js";
import { vaultUnreachable } from "./ssh-errors.js";

export const runOpenSsh = promisify(execFile);
export const processOptions = {
  encoding: "utf8",
  timeout: 15000,
  maxBuffer: 65536,
  env: { ...process.env, SSH_ASKPASS_REQUIRE: "never" },
};

export function validateFields(input, allowed) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !allowed.includes(key))
  )
    throw problem(serverMessages.ssh.invalidAccessFields);
}

export function endpoint(input) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw problem(serverMessages.ssh.invalidEndpoint);
  const { host, username } = input;
  const port = input.port === undefined ? 22 : Number(input.port);
  if (
    typeof host !== "string" ||
    host.length > 253 ||
    (!isIP(host) &&
      !/^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(host)) ||
    (!isIP(host) &&
      host
        .split(".")
        .some(
          (part) =>
            !part || part.length > 63 || part.startsWith("-") || part.endsWith("-"),
        )) ||
    !["number", "string"].includes(typeof (input.port ?? 22)) ||
    (typeof input.port === "string" && !/^\d+$/.test(input.port)) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw problem(serverMessages.ssh.invalidEndpoint);
  if (
    username !== undefined &&
    (typeof username !== "string" || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/.test(username))
  )
    throw problem(serverMessages.ssh.invalidUsername);
  return { host, port, ...(username === undefined ? {} : { username }) };
}

export function publicKeyValue(value) {
  if (typeof value !== "string" || value.length > 16384 || /[\x00-\x1f\x7f]/.test(value))
    throw problem(serverMessages.ssh.invalidPublicKey);
  const parts = value.trim().split(/ +/);
  if (
    !/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521))$/.test(parts[0]) ||
    !/^[a-zA-Z0-9+/]+={0,2}$/.test(parts[1] || "")
  )
    throw problem(serverMessages.ssh.invalidPublicKey);
  return `${parts[0]} ${parts[1]}`;
}

export async function fingerprint(publicKey, directory, run = runOpenSsh) {
  const file = path.join(directory, `verify-${randomUUID()}.pub`);
  try {
    fs.writeFileSync(file, `${publicKey}\n`, { mode: 0o600, flag: "wx" });
    const { stdout } = await run(
      "ssh-keygen",
      ["-l", "-E", "sha256", "-f", file],
      processOptions,
    );
    const result = stdout.match(/^\d+ (SHA256:[A-Za-z0-9+/]+) /)?.[1];
    if (!result) throw new Error();
    return result;
  } catch {
    throw problem(serverMessages.ssh.invalidPublicKey);
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/**
 * The text of a private key to import, its envelope normalised; throws a plain Error
 * for text that cannot be a key (callers report keyPreparationFailed).
 */
export function privateKeyText(privateKey) {
  if (
    typeof privateKey !== "string" ||
    privateKey.length > 65536 ||
    !privateKey.trim() ||
    privateKey.includes("\0")
  )
    throw new Error();
  // Textarea/clipboard input may omit the final LF or use CRLF. OpenSSH
  // rejects these otherwise valid keys; normalize only the text envelope.
  return privateKey.replace(/\r\n?/g, "\n").trim() + "\n";
}

export async function prepareIdentity(directory, privateKey, run = runOpenSsh) {
  const file = path.join(directory, "identity");
  try {
    if (privateKey !== undefined) {
      const normalized = privateKeyText(privateKey);
      fs.writeFileSync(file, normalized, { mode: 0o600, flag: "wx" });
    } else {
      await run(
        "ssh-keygen",
        ["-q", "-t", "ed25519", "-N", "", "-C", "agentpier", "-f", file],
        processOptions,
      );
    }
    fs.chmodSync(file, 0o600);
    const { stdout } = await run(
      "ssh-keygen",
      ["-y", "-P", "", "-f", file],
      processOptions,
    );
    const publicKey = publicKeyValue(stdout.trim());
    fs.writeFileSync(`${file}.pub`, `${publicKey}\n`, { mode: 0o600 });
    fs.chmodSync(`${file}.pub`, 0o600);
    return { publicKey, fingerprint: await fingerprint(publicKey, directory, run) };
  } catch {
    throw problem(serverMessages.ssh.keyPreparationFailed);
  }
}

// A vault call during preparation: an unreachable vault keeps its own problem, any other
// failure (a refused, e.g. encrypted, key) is an unusable key as in file mode.
async function vaultStep(call) {
  try {
    return await call();
  } catch (error) {
    if (error?.code === "SSH_VAULT_UNREACHABLE") throw vaultUnreachable();
    throw problem(serverMessages.ssh.keyPreparationFailed);
  }
}

/**
 * Vault mode: the private key is generated in or imported into the vault and never
 * written to disk; only `identity.pub` goes to `directory`. `added` says whether this
 * call put the key into the vault: one the vault already held must outlive an
 * abandoned preparation.
 */
export async function prepareVaultIdentity(
  directory,
  privateKey,
  backend,
  run = runOpenSsh,
) {
  let text, expected;
  if (privateKey !== undefined) {
    try {
      text = privateKeyText(privateKey);
      expected = privateKeyPublicLine(text);
    } catch {
      throw problem(serverMessages.ssh.keyPreparationFailed);
    }
  }
  const had =
    expected !== undefined &&
    (await vaultStep(() => backend.has({ publicKey: expected })));
  const { publicKey: line } = await vaultStep(() =>
    text === undefined ? backend.generate() : backend.import(text),
  );
  try {
    const publicKey = publicKeyValue(line);
    if (expected !== undefined && publicKey !== expected) throw new Error();
    const file = path.join(directory, "identity.pub");
    fs.writeFileSync(file, `${publicKey}\n`, { mode: 0o600, flag: "wx" });
    fs.chmodSync(file, 0o600);
    return {
      publicKey,
      fingerprint: await fingerprint(publicKey, directory, run),
      added: !had,
    };
  } catch {
    if (!had) await backend.remove({ publicKey: line }).catch(() => {});
    throw problem(serverMessages.ssh.keyPreparationFailed);
  }
}
