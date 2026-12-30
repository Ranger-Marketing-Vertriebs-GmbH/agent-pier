import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { problem, nameValue, writePrivate } from "../../lib/storage.js";
import { providerDefinition } from "./provider-definitions.js";
import {
  endpointOrigins,
  endpointTools,
  inheritAdapterSettings,
  validateEndpoint,
} from "./endpoint-config.js";
import { cliDefinition } from "../clis/catalog.js";
import { toolRoutes } from "./endpoint-routing.js";
import { connectionSlots } from "./model-key-slots.js";
const validId = (id) => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id);
/**
 * A provider key file's JSON, or `fallback` when there is none. The file is opened
 * without following a link and must be a regular file with one name, at most 1 MiB.
 */
export function readSecretFile(file, fallback) {
  let descriptor;
  try {
    // O_NONBLOCK: opening a named pipe someone put there would wait for ever.
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    descriptor = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const info = fs.fstatSync(descriptor);
    if (!info.isFile() || info.nlink !== 1 || info.size > 1024 * 1024)
      throw problem(serverMessages.providers.unsafeConnectionStorage);
    return JSON.parse(fs.readFileSync(descriptor, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}
/**
 * Puts the key file `file` back as it is now (its JSON, or no file) when the returned
 * function is called; best effort. A file that cannot be read now is left alone.
 */
export function secretFileUndo(file) {
  let before;
  try {
    before = readSecretFile(file, null);
  } catch {
    return () => {};
  }
  return () => {
    try {
      if (before) writePrivate(file, before);
      else fs.rmSync(file, { force: true });
    } catch {
      // The start's reconciliation keeps the records a marker names.
    }
  };
}
/** Whether `value` can be a key: at most 16384 visible Latin-1 characters. */
export const keyText = (value) =>
  typeof value === "string" &&
  value.length <= 16384 &&
  // Keys travel as HTTP header values, which only carry visible Latin-1 bytes.
  !/[\x00-\x1f\x7f]|[^\x00-\xff]/.test(value);
function inputValue(input, creation) {
  const allowed = [
    "name",
    "apiKey",
    "responsesAccess",
    "endpoint",
    ...(creation ? ["providerId"] : ["removeApiKey"]),
  ];
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !allowed.includes(key))
  )
    throw problem(serverMessages.providers.invalidConnectionFields);
  if (input.apiKey !== undefined && !keyText(input.apiKey))
    throw problem(serverMessages.providers.invalidApiKey);
  if (input.removeApiKey !== undefined && typeof input.removeApiKey !== "boolean")
    throw problem(serverMessages.providers.invalidKeyRemoval);
  if (input.responsesAccess !== undefined && typeof input.responsesAccess !== "boolean")
    throw problem(serverMessages.providers.responsesAccessBoolean);
  if (input.removeApiKey && input.apiKey?.trim())
    throw problem(serverMessages.accounts.keyRotationOrRemoval);
  return input.apiKey?.trim();
}
/** Whether a secret file holds a key: plaintext, or a marker naming vault records. */
export const hasKey = (secret) => !!secret?.apiKey || !!secret?.vaultRefs;
// Whether a key may stay as it is when the endpoint changes from `before` to `after`.
// A plaintext key follows its origins (one set for the whole endpoint); a marker's
// records are bound to each slot's origin and placement, so every slot must keep both.
export function keyFits(secret, providerId, after, before) {
  if (secret?.apiKey)
    return (
      !after ||
      JSON.stringify(endpointOrigins(after)) === JSON.stringify(endpointOrigins(before))
    );
  const use = (endpoint) =>
    JSON.stringify(
      connectionSlots({ providerId, endpoint })
        .map(({ slot, origin, placement }) => [slot, origin, placement])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  return use(after) === use(before);
}
export class ProviderConnections {
  constructor({ dataDir }) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.dataDir = fs.realpathSync(dataDir);
    this.file = path.join(this.dataDir, "provider-connections.json");
    this.directory = path.join(this.dataDir, "provider-connection-secrets");
    this.launches = new Map();
    // Set by the model vault's wiring: the public record as the API shows it, and the
    // model access that hands out door tokens (vault mode with a broker).
    this.view = null;
    this.modelAccess = null;
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const info = fs.lstatSync(this.directory);
    if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid()))
      throw problem(serverMessages.providers.unsafeConnectionDirectory);
    fs.chmodSync(this.directory, 0o700);
    this.invalid = [];
    this.skipped = [];
    this.records = readSecretFile(this.file, []);
    if (
      !Array.isArray(this.records) ||
      this.records.some((record) => !validId(record.id))
    )
      throw problem(serverMessages.providers.invalidConnectionStorage);
    this.records = this.records.filter((record) => {
      if (record.providerId !== "endpoint") return true;
      try {
        record.endpoint = validateEndpoint(record.endpoint);
        return true;
      } catch {
        this.invalid.push(record.id);
        this.skipped.push(record);
        return false;
      }
    });
  }
  record(id) {
    const record = validId(id) && this.records.find((value) => value.id === id);
    if (!record) throw problem(serverMessages.providers.connectionNotFound, 404);
    return record;
  }
  secret(id) {
    const record = validId(id) && this.records.find((value) => value.id === id);
    if (!record) return null;
    // Request IDs select records; only persisted or generated IDs name files.
    return readSecretFile(path.join(this.directory, `${record.id}.json`), null);
  }
  public(record) {
    const definition = providerDefinition(record.providerId);
    const hasSecret = hasKey(this.secret(record.id));
    const endpoint = definition.kind === "endpoint";
    const value = {
      id: record.id,
      name: record.name,
      providerId: record.providerId,
      hasSecret,
      launchable: hasSecret || !definition.keyRequired,
      tools: endpoint
        ? endpointTools(record.endpoint)
        : definition.tools.filter(
            (tool) =>
              cliDefinition(tool).protocol !== "responses" ||
              !definition.responsesGate ||
              record.responsesAccess === true,
          ),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      ...(definition.responsesGate
        ? { responsesAccess: record.responsesAccess === true }
        : {}),
      ...(endpoint
        ? {
            endpoint: structuredClone(record.endpoint),
            toolRoutes: toolRoutes(record.endpoint),
          }
        : {}),
    };
    return this.view ? this.view(value) : value;
  }
  list() {
    return this.records.map((record) => this.public(record));
  }
  get(id) {
    return this.public(this.record(id));
  }
  save() {
    writePrivate(this.file, [...this.records, ...this.skipped]);
  }
  acquire(id) {
    this.record(id);
    this.launches.set(id, (this.launches.get(id) || 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = this.launches.get(id) - 1;
      if (remaining) this.launches.set(id, remaining);
      else this.launches.delete(id);
    };
  }
  requireMutable(id) {
    if (this.launches.has(id))
      throw problem(serverMessages.providers.connectionPreparingSession, 409);
  }
  /**
   * The validated save of `input` (a new connection, or the connection `id`): its key,
   * provider and endpoint, without a write. An origin change without a key is refused.
   */
  input(input, id = null) {
    return id === null ? this.createInput(input) : this.updateInput(input, id);
  }
  updateInput(input, id) {
    this.requireMutable(id);
    const key = inputValue(input, false),
      current = this.record(id);
    const definition = providerDefinition(current.providerId);
    if (!definition.responsesGate && input.responsesAccess !== undefined)
      throw problem(serverMessages.providers.responsesEntitlementZaiOnly);
    if (input.endpoint !== undefined && definition.kind !== "endpoint")
      throw problem(serverMessages.providers.invalidConnectionFields);
    const endpoint =
      input.endpoint !== undefined
        ? validateEndpoint(inheritAdapterSettings(input.endpoint, current.endpoint))
        : current.endpoint;
    const secret = this.secret(current.id);
    if (
      hasKey(secret) &&
      !key &&
      !input.removeApiKey &&
      !keyFits(secret, current.providerId, endpoint, current.endpoint)
    )
      throw problem(serverMessages.providers.endpointKeyReentryRequired, 409);
    return { key, providerId: current.providerId, endpoint };
  }
  createInput(input) {
    const key = inputValue(input, true);
    nameValue(input.name);
    const definition = providerDefinition(input.providerId);
    if (!definition.responsesGate && input.responsesAccess !== undefined)
      throw problem(serverMessages.providers.responsesEntitlementZaiOnly);
    if ((definition.kind === "endpoint") !== (input.endpoint !== undefined))
      throw problem(serverMessages.providers.invalidConnectionFields);
    const endpoint =
      definition.kind === "endpoint" ? validateEndpoint(input.endpoint) : undefined;
    return { key, providerId: input.providerId, endpoint };
  }
  // The key file: a marker (`vaultRefs`), the key with the reason it stays a file, or
  // the key alone.
  writeSecret(id, key, { vaultRefs = null, fileReason = null } = {}) {
    writePrivate(
      path.join(this.directory, `${id}.json`),
      vaultRefs
        ? { vaultRefs }
        : fileReason
          ? { apiKey: key, fileReason }
          : { apiKey: key },
    );
  }
  create(input, options = {}) {
    const { key, providerId, endpoint } = this.createInput(input);
    const definition = providerDefinition(providerId);
    const now = new Date().toISOString();
    const record = {
      id: randomUUID(),
      name: nameValue(input.name),
      providerId,
      createdAt: now,
      updatedAt: now,
      ...(definition.responsesGate
        ? { responsesAccess: input.responsesAccess === true }
        : {}),
      ...(endpoint ? { endpoint } : {}),
    };
    if (key) this.writeSecret(record.id, key, options);
    this.records.push(record);
    try {
      this.save();
    } catch (error) {
      // A connection the store does not keep leaves no key file (nor a marker).
      this.records = this.records.filter((value) => value !== record);
      fs.rmSync(path.join(this.directory, `${record.id}.json`), { force: true });
      throw error;
    }
    return this.public(record);
  }
  update(id, input, options = {}) {
    const { key, endpoint } = this.updateInput(input, id);
    const current = this.record(id);
    const record = {
      ...current,
      ...(input.name !== undefined ? { name: nameValue(input.name) } : {}),
      ...(input.responsesAccess !== undefined
        ? { responsesAccess: input.responsesAccess }
        : {}),
      ...(endpoint ? { endpoint } : {}),
      updatedAt: new Date().toISOString(),
    };
    const file = path.join(this.directory, `${current.id}.json`);
    if (input.removeApiKey) fs.rmSync(file, { force: true });
    else if (key) this.writeSecret(current.id, key, options);
    const before = this.records;
    this.records = this.records.map((value) => (value.id === id ? record : value));
    try {
      this.save();
    } catch (error) {
      // The key file is the caller's to put back (model-key-vault.js saveAgain).
      this.records = before;
      throw error;
    }
    return this.public(record);
  }
  remove(id) {
    const record = this.record(id);
    this.requireMutable(record.id);
    fs.rmSync(path.join(this.directory, `${record.id}.json`), { force: true });
    this.records = this.records.filter((record) => record.id !== id);
    this.save();
  }
}
