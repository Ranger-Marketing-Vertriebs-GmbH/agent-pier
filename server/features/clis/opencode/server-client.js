/**
 * Authenticated client of one OpenCode server (`opencode serve`): its JSON routes and
 * its event stream. The password only travels in the Authorization header; no error
 * carries it.
 */
const FIRST_RETRY_MS = 250;
const MAX_RETRY_MS = 5000;

const pause = (ms, signal) =>
  new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });

/** Calls `onEvent` for every server-sent event of `body` until the stream ends. */
async function readEvents(body, onEvent) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop();
    for (const frame of frames) {
      const data = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5))
        .join("\n");
      if (data) onEvent(JSON.parse(data));
    }
  }
}

export function openCodeClient({ url, password, fetch = globalThis.fetch }) {
  const base = url.replace(/\/+$/, "");
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;

  /**
   * Resolves `{ status, data }`: `data` is the answer's `data` field, the whole answer
   * where a route does not wrap it (`/api/info`, `interrupt`), and null without a
   * body. A paged answer also carries its `cursor`.
   */
  async function call(method, path, body) {
    const response = await fetch(base + path, {
      method,
      headers: {
        authorization,
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const { status } = response;
    const text = await response.text();
    if (status >= 400)
      throw Object.assign(
        new Error(`OpenCode server answered ${status} to ${method} ${path}`),
        { status },
      );
    if (!text) return { status, data: null };
    const answer = JSON.parse(text);
    return {
      status,
      data: Object.hasOwn(answer, "data") ? answer.data : answer,
      ...(answer.cursor && { cursor: answer.cursor }),
    };
  }

  /**
   * Follows `/api/event` until `signal` aborts, reconnecting with backoff. The stream
   * is volatile: events sent while it was down are lost, so `onOpen` runs after every
   * (re)connect for the caller to read the current state again. A callback that
   * throws drops the connection, which leads to the same rereading.
   */
  async function events({ onEvent, onOpen, onClose, signal }) {
    let delay = FIRST_RETRY_MS;
    while (!signal?.aborted) {
      let open = false;
      try {
        const response = await fetch(`${base}/api/event`, {
          headers: { authorization, accept: "text/event-stream" },
          // A signal of its own per connection, so listeners do not pile up.
          signal: signal && AbortSignal.any([signal]),
        });
        if (response.ok) {
          open = true;
          delay = FIRST_RETRY_MS;
          onOpen?.();
          await readEvents(response.body, onEvent);
        } else await response.body?.cancel();
      } catch {
        // Refused, dropped or aborted: the loop decides what comes next.
      }
      if (open) onClose?.();
      if (signal?.aborted) break;
      await pause(delay, signal);
      delay = Math.min(delay * 2, MAX_RETRY_MS);
    }
  }

  return {
    get: (path) => call("GET", path),
    post: (path, body) => call("POST", path, body),
    del: (path) => call("DELETE", path),
    events,
  };
}
