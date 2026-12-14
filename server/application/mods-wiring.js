import { createModService } from "../features/mods/mod-service.js";
import { modsRoutes } from "../http/routes/mods.js";

/**
 * AgentPier mods (docs/mods.md): `services.mods`, the owner's routes under /api/mods,
 * and every enabled mod started once AgentPier listens, unless AGENTPIER_MODS=off.
 * Live changes reach `services.live`; shutdown.js closes the service.
 */
export function connectMods(services, config, { mount, whenListening }) {
  services.mods = createModService(services, { dataDir: config.dataDir });
  mount(modsRoutes(services));
  whenListening.push(() => services.mods.start());
}
