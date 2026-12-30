// Where a session's private OpenCode server answers: `{ url, password, pid }`. The
// launch wrapper (requests/opencode-launch.js) reports it over the session's native
// request channel and the request broker keeps it in memory (native-commands.js). The
// password goes into no file, no log and no browser answer.
const URL_SHAPE = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/;
const PASSWORD = /^[0-9a-f]{64}$/;

/**
 * The shape of an OpenCode session id: 26 letters and digits after `ses_`, both in
 * those 2.7.0 makes and in the one a launch pins (binding.js). Only such an id goes
 * into a route of the server or on to the browser.
 */
export const SESSION_ID = /^ses_[A-Za-z0-9]{1,96}$/;

/** The validated state of a `server` push, or null when it is none. */
export function serverStateValue({ url, password, pid }) {
  if (typeof url !== "string" || typeof password !== "string") return null;
  const port = Number(URL_SHAPE.exec(url)?.[1]);
  if (!(port <= 65535) || !PASSWORD.test(password)) return null;
  return Number.isSafeInteger(pid) && pid > 1 ? { url, password, pid } : null;
}

/** Whether the process of the server behind `state` still runs. */
export function serverRuns({ pid }) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
