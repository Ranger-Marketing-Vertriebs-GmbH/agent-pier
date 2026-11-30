import { useCallback, useEffect, useRef, useState } from "react";
import api from "../../../lib/api.js";
import useLiveTopic from "../../../lib/live/useLiveTopic.js";
import { refusalText } from "../device-view.js";
import { validBridges } from "./bridge-view.js";

const worded = (error) =>
  Object.assign(Error(refusalText(error)), { code: error?.code, status: error?.status });

/**
 * The owner's paired computers (device bridges), their found phones and the open
 * pairing codes: the live topic `devices.bridges`, so a claim, a connection, a
 * plugged-in phone or an update shows without a request. The actions send one
 * request each and resolve once the topic shows their result; they reject with the
 * refusal in words. `pending` holds the keys of the running ones (`update:<id>`,
 * `rename:<id>`, `unpair:<id>`, `add:<id>:<identity>` for a phone and
 * `add:<id>:<udid>` for a simulator or an iPhone, `prepare:<id>` for
 * WebDriverAgent's download, `apps:<id>` for the simulator apps switch,
 * `team:<id>` for the Apple team, `prepare-iphone:<id>` for the iPhones' UI
 * driver). `pair` is not locked: each
 * opening of the pairing dialog wants a code of its own; its answer gets `deadline`,
 * the local time the code runs out (receipt plus the server's `expiresInMs`).
 */
export default function useBridges() {
  const topic = useLiveTopic("devices.bridges");
  const [pending, setPending] = useState(() => new Set());
  const locks = useRef(new Set());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const refresh = topic.refresh;
  const run = useCallback(
    async (key, request) => {
      if (locks.current.has(key)) return undefined;
      locks.current.add(key);
      setPending(new Set(locks.current));
      try {
        const answer = await request();
        await refresh();
        return answer;
      } catch (error) {
        await refresh().catch(() => {});
        throw worded(error);
      } finally {
        locks.current.delete(key);
        if (alive.current) setPending(new Set(locks.current));
      }
    },
    [refresh],
  );
  const bridge = (id) => `/devices/bridges/${encodeURIComponent(id)}`;
  const data = validBridges(topic.data) ? topic.data : null;
  return {
    view: data,
    bridges: data?.bridges ?? [],
    codes: data?.codes ?? [],
    kit: data?.kit ?? null,
    loading: topic.loading,
    error: topic.error,
    pending,
    refresh,
    pair: async () => {
      try {
        const answer = await api("/devices/bridges/pairing", "POST", {});
        const received = Date.now();
        await refresh();
        return {
          ...answer,
          deadline: Number.isFinite(answer?.expiresInMs)
            ? received + answer.expiresInMs
            : answer?.expiresAt,
        };
      } catch (error) {
        throw worded(error);
      }
    },
    rename: (id, name) => run(`rename:${id}`, () => api(bridge(id), "PATCH", { name })),
    unpair: (id) => run(`unpair:${id}`, () => api(bridge(id), "DELETE")),
    update: (id, { force = false } = {}) =>
      run(`update:${id}`, () =>
        api(`${bridge(id)}/update`, "POST", force ? { force: true } : {}),
      ),
    addPhone: (id, identity, name) =>
      run(`add:${id}:${identity}`, () =>
        api(`${bridge(id)}/phones`, "POST", { identity, ...(name ? { name } : {}) }),
      ),
    addSimulator: (id, udid, name) =>
      run(`add:${id}:${udid}`, () =>
        api(`${bridge(id)}/simulators`, "POST", { udid, ...(name ? { name } : {}) }),
      ),
    // WebDriverAgent's download failed on that Mac: fetch it again.
    prepareIos: (id) =>
      run(`prepare:${id}`, () =>
        api(`${bridge(id)}/ios/prepare`, "POST", { retry: true }),
      ),
    addIphone: (id, udid, name) =>
      run(`add:${id}:${udid}`, () =>
        api(`${bridge(id)}/iphones`, "POST", { udid, ...(name ? { name } : {}) }),
      ),
    // The Apple team that signs for that Mac's iPhones (null: none); the topic
    // follows from its capability.
    setIosTeam: (id, team) =>
      run(`team:${id}`, () => api(`${bridge(id)}/ios-team`, "PUT", { team })),
    // The iPhones' UI driver failed to build on that Mac: build it again.
    prepareIphones: (id) =>
      run(`prepare-iphone:${id}`, () =>
        api(`${bridge(id)}/ios/prepare`, "POST", { target: "iphone", retry: true }),
      ),
    // Simulator apps on or off on that Mac; the topic follows from its capability.
    setSimulatorApps: (id, allowed) =>
      run(`apps:${id}`, () =>
        api(`${bridge(id)}/simulator-apps`, "PUT", { allowed: allowed === true }),
      ),
  };
}
