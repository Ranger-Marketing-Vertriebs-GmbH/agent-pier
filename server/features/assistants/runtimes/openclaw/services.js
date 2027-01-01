import { openClawDreamFormat } from "./dreams/openclaw-dream-format.js";

// What OpenClaw brings to features AgentPier shares between runtimes
// (../runtime-services.js): how its agents' memory is dreamed over at night. Its tool
// hooks and workspaces are the shared ones feature code knows.
export const openClawServices = Object.freeze({ dreams: openClawDreamFormat });
