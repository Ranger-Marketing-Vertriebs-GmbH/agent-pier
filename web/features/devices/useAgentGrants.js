import { useCallback } from "react";
import api from "../../lib/api.js";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import { refusalText } from "./device-view.js";
import { validGrants } from "./agent-grants.js";

const path = (agentId) => `/assistants/${encodeURIComponent(agentId)}/devices`;

/**
 * Every agent's device grant for the Devices page (agent-grants.js), followed over
 * the live topic `devices.agent-grants` (owner only). `enabled` is false while the
 * page shows no devices: nothing is read then. `save(changes)` stores
 * `[[agent id, access]]` one agent after another through the agent's own route and
 * resolves once the pushed value shows them; it rejects with the refusal in words,
 * after the agents before it were saved.
 */
export default function useAgentGrants(enabled = true) {
  const topic = useLiveTopic(enabled ? "devices.agent-grants" : null);
  const { written } = topic;
  const save = useCallback(
    async (changes) => {
      try {
        for (const [id, access] of changes) await api(path(id), "PUT", access);
      } catch (error) {
        await written().catch(() => {});
        throw Object.assign(Error(refusalText(error)), {
          code: error?.code,
          status: error?.status,
        });
      }
      await written();
      return true;
    },
    [written],
  );
  return {
    overview: validGrants(topic.data) ? topic.data : null,
    error: enabled ? topic.error : "",
    save,
  };
}
