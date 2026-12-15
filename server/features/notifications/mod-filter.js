import { acceptedNoticeText } from "./push-validation.js";
import { modOrigin } from "./push-origin.js";
import { modFilterableKinds } from "./push-preferences.js";

const POINT = "notification.beforeSend";

/**
 * Whether a notice passes through the mods' filters: an informational kind, not sent
 * by a mod (or announcing one), not addressed to a restricted user (the mods are the
 * owner's, and see only the owner's notices), and only when a mod filters at all.
 */
export function filterableByMods(input, event, hooks) {
  return (
    input?.[modOrigin] !== true &&
    modFilterableKinds.includes(event.kind) &&
    input?.audience?.kind !== "user" &&
    !!hooks?.has?.(POINT)
  );
}

/** A lookup for a notice, given up (undefined) after a failure or the time limit. */
export async function bounded(read, ms) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(read),
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms);
        timer.unref?.();
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Hands `{ kind, title, preview }` to the mods' `notification.beforeSend` filters and
 * applies what they accepted to `event`. A lazy preview is read (within 2 s) only when
 * a mod filters; `resolved` then says it was. Never throws: a failure sends the notice
 * unchanged.
 */
export async function filterByMods({ hooks, logger }, input, event, lazy) {
  const point = POINT;
  try {
    if (!hooks?.has?.(point)) return { vetoed: false, resolved: false };
    if (lazy) {
      const preview = await bounded(lazy, 2000);
      if (typeof preview === "string" && preview.trim())
        event.preview = preview.slice(0, 4000);
    }
    // A title is the emitter's own only for a session's message; for the other
    // kinds a device's title is AgentPier's pick, so a mod starts from none.
    const value = {
      kind: event.kind,
      title: event.kind === "session-message" ? (event.title ?? "") : "",
      preview: event.preview ?? "",
    };
    // The project a notice belongs to, where it has one: a run's, a ticket's. A notice
    // with neither a session nor a project goes only to the mods of all projects.
    const project = [event.projectId, input?.projectId].find(
      (id) => typeof id === "string" && id,
    );
    const { value: result, vetoedBy } = await hooks.filter(point, value, {
      ...(event.sessionId ? { sessionId: event.sessionId } : {}),
      ...(project ? { projectId: project } : {}),
      label: `"${event.kind}" notification`,
      accept: acceptedNoticeText,
    });
    if (vetoedBy) return { vetoed: true, resolved: !!lazy };
    // A title takes effect only where AgentPier shows one: a session's message. It then
    // goes the way the emitter's own title goes (push-content.js), so a device shows it
    // exactly as it would have shown the original, and no more.
    if (
      event.kind === "session-message" &&
      typeof result?.title === "string" &&
      result.title.trim()
    )
      event.title = result.title;
    if (typeof result?.preview === "string" && result.preview.trim())
      event.preview = result.preview;
    else delete event.preview;
    return { vetoed: false, resolved: !!lazy };
  } catch (error) {
    logger?.warn?.("A notification filter failed.", error?.message);
    return { vetoed: false, resolved: false };
  }
}
