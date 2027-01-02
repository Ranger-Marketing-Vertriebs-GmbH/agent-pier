import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

/**
 * A fake Chromium spoken to over `--remote-debugging-pipe`: `spawn` returns a child
 * whose fd 3 (our input) and fd 4 (its output) are PassThroughs answering CDP.
 * `answer(message, child)` may return a result, `{ error }`, or undefined for `{}`;
 * `Browser.close` answers and exits (unless `quitOnClose` is false). `kill(pid, signal)` ends a fake child for any
 * signal but 0 and throws ESRCH for a pid that is not alive.
 */
/** What an `answer` returns for a call the fake browser never answers. */
export const NO_REPLY = Symbol("no reply");

export function fakeChromium({
  answer = () => undefined,
  firstPid = 4000,
  // false: a browser that answers Browser.close but keeps running.
  quitOnClose = true,
} = {}) {
  const launches = [];
  const kills = [];
  const alive = new Map();
  let nextPid = firstPid;

  function exit(child, signal = null) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    alive.delete(child.pid);
    if (signal) child.signalCode = signal;
    else child.exitCode = 0;
    child.input.end();
    child.output.end();
    child.emit("exit", child.exitCode, child.signalCode);
    child.stderr.end();
  }

  function spawn(command, args, options) {
    const child = new EventEmitter();
    const input = new PassThrough();
    const output = new PassThrough();
    const stderr = new PassThrough();
    Object.assign(child, {
      pid: nextPid++,
      exitCode: null,
      signalCode: null,
      input,
      output,
      stderr,
      stdio: [null, null, stderr, input, output],
      unref() {},
      received: [],
      event(method, params, sessionId) {
        output.write(`${JSON.stringify({ method, params, sessionId })}\0`);
      },
      exit: (signal) => exit(child, signal),
    });
    const reply = (message) => {
      const answered = answer(message, child);
      if (answered === NO_REPLY || output.writableEnded) return;
      const result = answered ?? {};
      const { id, sessionId } = message;
      output.write(
        `${JSON.stringify(result.error ? { id, error: result.error, sessionId } : { id, result, sessionId })}\0`,
      );
      if (message.method === "Browser.close" && quitOnClose)
        setImmediate(() => exit(child));
    };
    let buffer = "";
    input.setEncoding("utf8");
    input.on("data", (chunk) => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf("\0")) >= 0) {
        const message = JSON.parse(buffer.slice(0, at));
        buffer = buffer.slice(at + 1);
        child.received.push(message);
        // A real pipe answers on a later turn, never within the write.
        setImmediate(() => reply(message));
      }
    });
    alive.set(child.pid, child);
    launches.push({ command, args, options, child });
    return child;
  }

  function kill(pid, signal) {
    kills.push([pid, signal]);
    const child = alive.get(Math.abs(pid));
    if (!child) throw Object.assign(Error("ESRCH"), { code: "ESRCH" });
    if (signal !== 0) exit(child, signal);
  }

  // A browser of an earlier AgentPier run: alive until a signal ends it.
  function orphan(pid) {
    const child = new EventEmitter();
    Object.assign(child, { pid, exitCode: null, signalCode: null });
    child.input = child.output = new PassThrough();
    alive.set(pid, child);
    return child;
  }

  return { spawn, kill, orphan, launches, kills, alive };
}

const noNode = { error: { code: -32000, message: "No node with given id found" } };
const attr = (node, name) => {
  const list = node.attributes || [];
  const at = list.indexOf(name);
  return at >= 0 && at % 2 === 0 ? list[at + 1] : undefined;
};

/**
 * A page model for `fakeChromium({ answer })`: tabs (Target.*), the accessibility
 * tree (`axNodes`), DOM nodes by backendNodeId (`nodes`: `{ nodeName, attributes,
 * box: [x, y, width, height] }`), input, file inputs, screenshots and the page's
 * text (`text`, for waits) and one scroll area (`state.scroll`). Everything the page received is recorded in `state`.
 * `state.onNavigate` is called when the page is told to navigate or reload.
 * `override(message, state, child)` may answer first (a result, `{ error }`,
 * NO_REPLY), else undefined.
 */
export function fakePages({
  axNodes = [],
  nodes = {},
  url = "https://example.com/",
  title = "Example",
  text = "",
  override = () => undefined,
} = {}) {
  const state = {
    targets: [{ targetId: "T1", type: "page", url, title, attached: false }],
    axNodes,
    nodes,
    text,
    inputs: [],
    files: [],
    navigations: [],
    attached: [],
    detached: [],
    activated: [],
    sessions: 0,
    created: 0,
    scroll: [0, 0, 0, 1600],
  };
  const node = (params) => state.nodes[params?.backendNodeId];
  function answer(message, child) {
    const own = override(message, state, child);
    if (own !== undefined) return own;
    const { method, params = {} } = message;
    switch (method) {
      case "Target.getTargets":
        return { targetInfos: state.targets.map((t) => ({ ...t })) };
      case "Target.createTarget": {
        const targetId = `N${++state.created}`;
        state.targets.push({ targetId, type: "page", url: params.url, title: "" });
        return { targetId };
      }
      case "Target.attachToTarget": {
        if (!state.targets.some((t) => t.targetId === params.targetId))
          return { error: { code: -32602, message: "No target with given id found" } };
        const sessionId = `S${++state.sessions}-${params.targetId}`;
        state.attached.push({ targetId: params.targetId, sessionId });
        return { sessionId };
      }
      case "Target.detachFromTarget":
        state.detached.push(params.sessionId);
        return {};
      case "Target.activateTarget":
        state.activated.push(params.targetId);
        return {};
      case "Target.closeTarget":
        state.targets = state.targets.filter((t) => t.targetId !== params.targetId);
        return { success: true };
      case "Accessibility.getFullAXTree":
        return { nodes: state.axNodes };
      case "DOM.describeNode": {
        const found = node(params);
        if (!found) return noNode;
        return {
          node: {
            backendNodeId: params.backendNodeId,
            nodeName: found.nodeName || "DIV",
            localName: (found.nodeName || "div").toLowerCase(),
            attributes: found.attributes || [],
          },
        };
      }
      case "DOM.getBoxModel": {
        const found = node(params);
        if (!found) return noNode;
        const [x, y, w, h] = found.box || [10, 20, 100, 40];
        const quad = [x, y, x + w, y, x + w, y + h, x, y + h];
        return { model: { content: quad, border: quad, width: w, height: h } };
      }
      case "DOM.scrollIntoViewIfNeeded":
      case "DOM.focus":
        return node(params) ? {} : noNode;
      case "DOM.resolveNode":
        return node(params)
          ? { object: { objectId: `obj-${params.backendNodeId}` } }
          : noNode;
      case "DOM.setFileInputFiles": {
        const found = node(params);
        if (!found) return noNode;
        if (found.nodeName !== "INPUT" || attr(found, "type") !== "file")
          return { error: { code: -32000, message: "Node is not a file input element" } };
        state.files.push({ backendNodeId: params.backendNodeId, files: params.files });
        return {};
      }
      case "Input.dispatchMouseEvent":
        // A wheel scrolls the one area, within its range.
        // `state.wheel`: "grow" when the content only gets longer (a list that loads
        // more) and nothing scrolls.
        if (params.type === "mouseWheel" && state.wheel === "grow")
          state.scroll[3] += 500;
        else if (params.type === "mouseWheel" && state.wheel !== false) {
          const within = (value, max) => Math.max(0, Math.min(max, value));
          state.scroll[0] = within(state.scroll[0] + params.deltaX, state.scroll[2]);
          state.scroll[1] = within(state.scroll[1] + params.deltaY, state.scroll[3]);
        }
        state.inputs.push({ method, params, sessionId: message.sessionId });
        return {};
      case "Input.insertText":
      case "Input.dispatchKeyEvent":
        state.inputs.push({ method, params, sessionId: message.sessionId });
        return {};
      case "Runtime.callFunctionOn": {
        state.inputs.push({ method, params, sessionId: message.sessionId });
        // Where typed text goes (`type`): the watcher of a field, and what it saw.
        // `state.focus === false` is a field without the focus, `state.typedInto`
        // where the text went ("field" unless said).
        if (/beforeinput/.test(params.functionDeclaration ?? ""))
          return state.focus === false
            ? { result: { type: "string", value: "unfocused" } }
            : { result: { type: "object", objectId: "watch" } };
        if (params.objectId === "watch")
          return { result: { type: "string", value: state.typedInto ?? "field" } };
        // Whether a field has the focus.
        if (/activeElement/.test(params.functionDeclaration ?? ""))
          return { result: { type: "boolean", value: state.focus !== false } };
        // A function that answers an object of the page (the scroll areas of a place).
        if (!params.returnByValue)
          return { result: { type: "object", objectId: "areas" } };
        // Where the scroll areas stand: `state.scroll` is [left, top, max left, max top].
        if (params.objectId === "areas" && !params.arguments?.length)
          return {
            result: {
              type: "object",
              value: { frame: state.frame === true, areas: [[...state.scroll]] },
            },
          };
        if (params.objectId === "areas") {
          state.scroll[1] = params.arguments[0].value === "top" ? 0 : state.scroll[3];
          return { result: { type: "undefined" } };
        }
        // Where the page shows a text (`wait`): `state.text` is what it shows, and
        // `state.unseen` what it holds without showing it.
        if (
          params.objectId === "document" &&
          typeof params.arguments?.[0]?.value === "string"
        ) {
          const flat = (value) => String(value).replace(/\s+/g, " ").trim().toLowerCase();
          const wanted = flat(params.arguments[0].value);
          const found = flat(state.text).includes(wanted);
          const hidden = !found && flat(state.unseen ?? "").includes(wanted);
          return {
            result: {
              type: "object",
              value: found
                ? { found, inViewport: true, snippet: state.text }
                : { found, ...(hidden && { hidden }) },
            },
          };
        }
        return { result: { type: "object", value: { ok: true } } };
      }
      case "Runtime.releaseObject":
      case "Runtime.releaseObjectGroup":
        return {};
      case "Runtime.evaluate": {
        const expression = String(params.expression || "");
        if (expression === "document")
          return { result: { type: "object", objectId: "document" } };
        if (expression.includes("readyState"))
          return { result: { type: "boolean", value: state.loaded !== false } };
        // Which document the page shows: another one after every reload.
        if (expression.includes("timeOrigin"))
          return { result: { type: "number", value: state.origin ?? 1 } };
        return { result: { type: "boolean", value: false } };
      }
      case "Page.getLayoutMetrics": {
        const viewport = { pageX: 0, pageY: 0, clientWidth: 1000, clientHeight: 800 };
        return {
          cssLayoutViewport: viewport,
          cssVisualViewport: { ...viewport, scale: 1 },
          cssContentSize: { x: 0, y: 0, width: 1000, height: 2400 },
        };
      }
      case "Emulation.setPageScaleFactor":
        (state.scaled ??= []).push(params.pageScaleFactor);
        return {};
      case "Page.navigate": {
        state.navigations.push({ url: params.url, sessionId: message.sessionId });
        state.onNavigate?.();
        const targetId = /-(\w+)$/.exec(message.sessionId || "")?.[1];
        const target = state.targets.find((t) => t.targetId === targetId);
        if (target) target.url = params.url;
        return { frameId: "F1", loaderId: "L1" };
      }
      case "Page.getNavigationHistory":
        return {
          currentIndex: state.historyIndex ?? 1,
          entries: [
            { id: 1, url: "https://example.com/a" },
            { id: 2, url: "https://example.com/b" },
          ],
        };
      case "Page.navigateToHistoryEntry":
      case "Page.reload":
        state.navigations.push({ method, params, sessionId: message.sessionId });
        state.onNavigate?.();
        if (method === "Page.reload") state.origin = (state.origin ?? 1) + 1;
        else state.historyIndex = params.entryId - 1;
        return {};
      case "Page.captureScreenshot":
        state.screenshots = (state.screenshots || 0) + 1;
        return { data: Buffer.from("fake-jpeg").toString("base64") };
      default:
        return undefined;
    }
  }
  return { answer, state };
}
