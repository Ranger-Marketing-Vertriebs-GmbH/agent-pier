// The parts of OpenCode 2's configuration format AgentPier writes for a model. OpenCode
// also reads the OpenCode 1 format (`provider`, `options`, a `model` string) and merges
// both, a `providers.<id>` replacing `provider.<id>` whole.
import { readJSON, writePrivate } from "../../../lib/storage.js";

export const SCHEMA = "https://opencode.ai/config.json";

/** `provider/model#variant` as the `model` of the configuration. */
export function modelRef(id) {
  const [, providerID, model, variant] = /^([^/#]+)\/([^#]+)(?:#(.+))?$/.exec(id) ?? [];
  // OpenCode also takes the plain string, which keeps a name without a provider.
  return providerID ? { providerID, model, ...(variant && { variant }) } : id;
}

/**
 * Writes `config` (`model` and `providers`) into the account's `file`, keeping the
 * rest. A provider written here replaces its old-format entry; other entries, old or
 * new, stay where they are. Throws when the file is not JSON.
 */
export function writeProviderConfig(file, config) {
  const current = readJSON(file, {});
  const old = { ...current.provider };
  for (const id of Object.keys(config.providers)) delete old[id];
  const next = {
    ...current,
    ...config,
    providers: { ...current.providers, ...config.providers },
  };
  if (Object.keys(old).length) next.provider = old;
  else delete next.provider;
  writePrivate(file, next);
}
