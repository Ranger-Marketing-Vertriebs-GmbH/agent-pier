import { useCallback, useEffect, useRef, useState } from "react";
import api from "../../lib/api.js";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import { refusalText, validBrowsers } from "./browser-view.js";

// A refusal in words (browser-view.js), with the code kept for callers that branch.
const worded = (error) =>
  Object.assign(Error(refusalText(error)), { code: error?.code, status: error?.status });

const one = (id) => `/browsers/${encodeURIComponent(id)}`;

/**
 * The owner's browsers for coding sessions and the host's browser app, followed over
 * the live topic `browsers` (owner only): a start, a lease, a takeover request or a
 * change made elsewhere shows without a request. `enabled` false follows nothing.
 *
 * The actions send one request each and resolve once the pushed list shows the
 * result; they reject with the refusal in words. `pending` holds the keys of the
 * requests that are running (`create`, `update:<id>`, `start:<id>`, `stop:<id>`,
 * `reset:<id>`, `delete:<id>`, `dismiss:<id>`, `install`): a control stays disabled
 * from its click until the answer, and a second click sends nothing.
 */
export default function useBrowsers(enabled = true) {
  const topic = useLiveTopic(enabled ? "browsers" : null);
  const { written } = topic;
  const [pending, setPending] = useState(() => new Set());
  const locks = useRef(new Set());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const run = useCallback(
    async (key, request) => {
      if (locks.current.has(key)) return undefined;
      locks.current.add(key);
      setPending(new Set(locks.current));
      try {
        const answer = await request();
        await written();
        return answer;
      } catch (error) {
        throw worded(error);
      } finally {
        locks.current.delete(key);
        if (alive.current) setPending(new Set(locks.current));
      }
    },
    [written],
  );
  return {
    view: validBrowsers(topic.data) ? topic.data : null,
    loading: topic.loading,
    error: topic.error,
    refresh: topic.refresh,
    pending,
    create: (fields) =>
      run("create", async () => (await api("/browsers", "POST", fields)).browser),
    update: (id, fields) =>
      run(`update:${id}`, async () => (await api(one(id), "PATCH", fields)).browser),
    start: (id) => run(`start:${id}`, () => api(`${one(id)}/start`, "POST")),
    stop: (id) => run(`stop:${id}`, () => api(`${one(id)}/stop`, "POST")),
    reset: (id) => run(`reset:${id}`, () => api(`${one(id)}/reset`, "POST")),
    remove: (id) => run(`delete:${id}`, () => api(one(id), "DELETE")),
    dismiss: (id) =>
      run(`dismiss:${id}`, () => api(`${one(id)}/takeover-requests`, "DELETE")),
    // The managed browser app: the tools' install job (Ruling 6); `host.installing`
    // follows it over the same topic.
    install: () => run("install", () => api("/tools/chromium/install", "POST", {})),
  };
}
