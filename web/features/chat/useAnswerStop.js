import { useEffect, useRef, useState } from "react";

/**
 * Stopping the answer the session's CLI is writing. `data.answer` (`{ turn, stopping }`,
 * from the server) names it; `stop()` ends that turn and never a later one.
 *
 * - `available`: an answer is running, so the composer shows its Stop button.
 * - `stopping`: this browser or another one asked; the button waits for the turn's end.
 * - `stopped`: this browser's stop ended the last answer, until the next one begins.
 * - `error`: why the stop of the answer still running failed; it can be tried again.
 */
export default function useAnswerStop({ session, data, request }) {
  const answer =
    session.status === "running" && !data?.restored ? data?.answer || null : null;
  const turn = answer?.turn ?? null;
  // What became of this browser's last stop: { turn, state, error? }.
  const [own, setOwn] = useState(null);
  const asked = useRef(null);
  useEffect(() => {
    if (turn) setOwn((last) => (last?.turn === turn ? last : null));
  }, [turn]);
  const mine = own && (!turn || own.turn === turn) ? own : null;
  const stop = async () => {
    // A double click must not ask twice before the state updates.
    if (!turn || answer.stopping || asked.current === turn) return;
    asked.current = turn;
    setOwn({ turn, state: "stopping" });
    const settle = (next) =>
      setOwn((last) => (last?.turn === turn ? { turn, ...next } : last));
    try {
      const path = `/sessions/${encodeURIComponent(session.id)}/answer/stop`;
      const { stopped } = await request(path, "POST", { turn });
      settle({ state: stopped ? "stopped" : "ended" });
    } catch (error) {
      settle({ state: "failed", error: error.message });
    } finally {
      asked.current = null;
    }
  };
  return {
    available: Boolean(turn),
    // Once confirmed, the button waits for the snapshot without the turn.
    stopping: Boolean(
      turn && (answer.stopping || ["stopping", "stopped", "ended"].includes(mine?.state)),
    ),
    stopped: !turn && mine?.state === "stopped",
    error: (turn && mine?.state === "failed" && mine.error) || "",
    stop,
  };
}
