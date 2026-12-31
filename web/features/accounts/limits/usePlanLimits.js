import { useEffect, useRef, useState } from "react";
import api from "../../../lib/api.js";
import useLiveTopic from "../../../lib/live/useLiveTopic.js";
import { planLimitsCopy as copy } from "../../../lib/i18n/messages/plan-limits.js";
import { nextChangeIn, usablePlanLimits } from "./plan-limits-view.js";

const none = [];

/**
 * The plan limits the server pushes: `accounts` (null until known, or when they cannot
 * be read), `loading` before the first answer, `now` for the view functions, renewed
 * each minute and when a limit ends, and `refresh()`, which asks the CLIs again;
 * `refreshing` while they answer, `error` when the request failed.
 */
export default function usePlanLimits() {
  const live = useLiveTopic("accounts.limits");
  const view = usablePlanLimits(live.data);
  const accounts = view?.accounts ?? null;
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  const now = Date.now();
  useEffect(() => {
    // Only the clock: nothing is requested.
    const delay = Math.max(1000, nextChangeIn(accounts ?? none, Date.now()));
    const timer = setTimeout(() => setTick((value) => value + 1), delay);
    return () => clearTimeout(timer);
  }, [accounts, tick]);
  const refresh = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await api("/accounts/limits/refresh", "POST");
      // Busy until the pushed `refreshing` takes over.
      await live.written();
    } catch (failure) {
      setError(copy.refreshFailed(failure.message));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return {
    accounts,
    loading: live.loading && !view,
    refreshing: busy || view?.refreshing === true,
    error,
    now,
    refresh,
  };
}
