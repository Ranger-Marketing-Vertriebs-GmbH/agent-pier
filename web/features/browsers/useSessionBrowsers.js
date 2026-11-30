import { useCallback } from "react";
import api from "../../lib/api.js";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import { refusalText, validSessionAccess } from "./browser-view.js";

const path = (sessionId) => `/sessions/${encodeURIComponent(sessionId)}/browsers`;

/**
 * The browsers one session may use (server/features/browsers/browser-views.js):
 * `{ browserIds, inherited, tools, eligible }`, followed over the live topic
 * `session.browsers:<sessionId>` (owner only), which pushes every assignment and every
 * change of a browser. `save(browserIds)` replaces the session's explicit browsers and
 * resolves with the server's answer once the pushed value shows it; it rejects with
 * the refusal in words.
 */
export default function useSessionBrowsers(sessionId) {
  const topic = useLiveTopic(sessionId ? `session.browsers:${sessionId}` : null);
  const { written } = topic;
  const save = useCallback(
    async (browserIds) => {
      try {
        const result = await api(path(sessionId), "PUT", { browserIds });
        await written();
        return result;
      } catch (error) {
        throw Object.assign(Error(refusalText(error)), { code: error?.code });
      }
    },
    [sessionId, written],
  );
  return {
    data: validSessionAccess(topic.data) ? topic.data : null,
    error: topic.error,
    loading: topic.loading,
    refresh: topic.refresh,
    save,
  };
}
