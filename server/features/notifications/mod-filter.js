import { acceptedNoticeText } from "./push-validation.js";
import { modTitle } from "./push-origin.js";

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
export async function filterByMods({ hooks, logger }, event, lazy) {
  const point = "notification.beforeSend";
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
    const { value: result, vetoedBy } = await hooks.filter(point, value, {
      ...(event.sessionId ? { sessionId: event.sessionId } : {}),
      ...(event.projectId ? { projectId: event.projectId } : {}),
      label: `"${event.kind}" notification`,
      accept: (candidate) => acceptedNoticeText(candidate),
    });
    if (vetoedBy) return { vetoed: true, resolved: !!lazy };
    if (typeof result?.title === "string" && result.title.trim()) {
      if (result.title !== value.title) event[modTitle] = result.title;
    }
    if (typeof result?.preview === "string" && result.preview.trim())
      event.preview = result.preview;
    else delete event.preview;
    return { vetoed: false, resolved: !!lazy };
  } catch (error) {
    logger?.warn?.("A notification filter failed.", error?.message);
    return { vetoed: false, resolved: false };
  }
}
