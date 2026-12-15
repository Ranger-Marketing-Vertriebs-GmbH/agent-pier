import { createModService } from "../features/mods/mod-service.js";
import { modsRoutes } from "../http/routes/mods.js";

/**
 * AgentPier mods (docs/mods.md): `services.mods`, the owner's routes under /api/mods,
 * and every enabled mod started once AgentPier listens, unless AGENTPIER_MODS=off.
 * Live changes reach `services.live`; shutdown.js closes the service. A restore
 * writes a new data folder, never the live one, so no cached mod storage goes stale.
 */
export function connectMods(services, config, { mount, whenListening }) {
  services.mods = createModService(services, { dataDir: config.dataDir });
  services.hooks = services.mods.hooks;
  // The notifications filter through the hooks (the hook service logs a veto), read late.
  services.notifications.host = services;
  mount(modsRoutes(services));
  whenListening.push(() => services.mods.start());
  // A backup reads mods/storage only after the mods' pending writes are on disk.
  services.operations.backup.beforeCapture = () => services.mods.flushStorage();
}
