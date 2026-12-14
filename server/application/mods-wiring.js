import { createModService } from "../features/mods/mod-service.js";

/** `{ mods }` for `services` (live changes reach `services.live` once it exists). */
export function createMods(services, config) {
  return { mods: createModService(services, { dataDir: config.dataDir }) };
}
