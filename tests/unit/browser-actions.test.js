import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { areaOf } from "../../server/features/devices/host-area.js";
import {
  ACTION_LIMITS,
  BROWSER_ACTIONS,
  BrowserActions,
} from "../../server/features/browsers/browser-actions.js";
import { dragPath } from "../../server/features/browsers/browser-drag.js";
import { BrowserLease } from "../../server/features/browsers/browser-lease.js";
import { BrowserProcess } from "../../server/features/browsers/browser-process.js";
import { BrowserStore } from "../../server/features/browsers/browser-store.js";
import { NO_REPLY, fakeChromium, fakePages } from "../helpers/fake-chromium-pipe.js";

const executablePath = "/Applications/Fake Chromium.app/Contents/MacOS/Fake Chromium";
const prop = (name, value) => ({ name, value: { type: "boolean", value } });
const ax = (id, role, name, extra = {}) => ({
  nodeId: String(id),
  ignored: false,
  role: { type: "role", value: role },
  ...(name && { name: { value: name } }),
  childIds: [],
  backendDOMNodeId: id,
  ...extra,
});
const tree = (...children) => [
  ax(1, "RootWebArea", "Shop", { childIds: children.map((c) => c.nodeId) }),
  ...children,
];
const form = () =>
  tree(
    ax(2, "heading", "Sign in"),
    ax(3, "textbox", "Email", { properties: [prop("focusable", true)] }),
    ax(4, "textbox", "Password", { properties: [prop("focusable", true)] }),
    ax(5, "button", "Upload", { properties: [prop("focusable", true)] }),
    ax(6, "button", "Continue", { properties: [prop("focusable", true)] }),
  );
const formNodes = () => ({
  2: { nodeName: "H1" },
  3: { nodeName: "INPUT", attributes: ["type", "email"] },
  4: { nodeName: "INPUT", attributes: ["type", "password"] },
  5: { nodeName: "INPUT", attributes: ["type", "file"], box: [0, 0, 50, 50] },
  6: { nodeName: "BUTTON", box: [100, 200, 80, 30] },
});

function temp(t, prefix) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function fixture(
  t,
  { pages: pageOptions = {}, callTimeoutMs, limits, platform, app = () => true } = {},
) {
  const pages = fakePages({ axNodes: form(), nodes: formNodes(), ...pageOptions });
  const fake = fakeChromium({ answer: pages.answer });
  const dataDir = temp(t, "browser-actions-data-");
  const store = new BrowserStore({ dataDir });
  const browser = store.create({ name: "Shop" });
  const granted = new Map([
    ["s1", [browser.id]],
    ["s2", [browser.id]],
  ]);
  const grants = { effectiveFor: async (id) => granted.get(id) ?? [] };
  const lease = new BrowserLease();
  const processes = new Map();
  const processFor = (id) => {
    if (!processes.has(id))
      processes.set(
        id,
        new BrowserProcess({
          directory: store.folder(id),
          settings: () => ({
            executablePath: app() ? executablePath : null,
            headless: true,
            allowPrivateNetwork: store.get(id)?.allowPrivateNetwork === true,
          }),
          spawn: fake.spawn,
          kill: fake.kill,
          commandOf: async () => "",
          graceMs: 50,
        }),
      );
    return processes.get(id);
  };
  const actions = new BrowserActions({
    store,
    grants,
    lease,
    processes: processFor,
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    ...(callTimeoutMs && { callTimeoutMs }),
    ...(limits && { limits }),
    ...(platform && { platform }),
  });
  const work = temp(t, "browser-actions-work-");
  const area = areaOf(work);
  const run = (action, input = {}, id = "s1") =>
    actions.run(action, action === "list" ? input : { browser: browser.id, ...input }, {
      caller: { kind: "session", id, name: id },
      area: () => area,
    });
  t.after(async () => {
    for (const process of processes.values()) await process.stop();
  });
  return { pages, fake, store, browser, granted, lease, actions, processFor, work, run };
}

const mine = (pages, method) => pages.state.inputs.filter((i) => i.method === method);

test("BROWSER_ACTIONS lists every action", () => {
  assert.deepEqual(BROWSER_ACTIONS, [
    "list",
    "open",
    "tabs",
    "tab_select",
    "tab_close",
    "snapshot",
    "text",
    "screenshot",
    "click",
    "drag",
    "type",
    "key",
    "scroll",
    "select",
    "upload",
    "wait",
    "dialog",
    "back",
    "forward",
    "reload",
    "request_takeover",
  ]);
});

test("snapshot numbers the page and click hits the element's centre", async (t) => {
  const { pages, run } = fixture(t);
  const snapshot = await run("snapshot");
  // The tab's title (the tree's root names the same document).
  assert.equal(snapshot.title, "Example");
  assert.equal(snapshot.url, "https://example.com/");
  assert.equal(snapshot.tab, "T1");
  assert.match(snapshot.elements, /^1 heading "Sign in"$/m);
  // The password field is found from its DOM type.
  assert.match(snapshot.elements, /^3 textbox "Password" password$/m);
  assert.equal(snapshot.targets, undefined);
  await run("click", { element: 5 });
  const mouse = mine(pages, "Input.dispatchMouseEvent").map((i) => i.params);
  assert.deepEqual(
    mouse.map(({ type, x, y }) => [type, x, y]),
    [
      ["mouseMoved", 140, 215],
      ["mousePressed", 140, 215],
      ["mouseReleased", 140, 215],
    ],
  );
  assert.equal(mouse[1].button, "left");
  assert.equal(mouse[1].clickCount, 1);
});

test("click at a point takes fractions of the viewport", async (t) => {
  const { pages, run } = fixture(t);
  await run("click", { x: 0.5, y: 0.25 });
  const [moved] = mine(pages, "Input.dispatchMouseEvent").map((i) => i.params);
  assert.deepEqual([moved.x, moved.y], [500, 200]);
  await assert.rejects(run("click", {}), { code: "BROWSER_INPUT_INVALID" });
});

test("a point is a place in the part of the viewport that is shown", async (t) => {
  // Zoomed in by a pinch: the visual viewport is a part of the layout viewport.
  const { pages, run } = fixture(t, {
    pages: {
      override(message) {
        if (message.method !== "Page.getLayoutMetrics") return undefined;
        const layout = { pageX: 0, pageY: 300, clientWidth: 1000, clientHeight: 800 };
        return {
          cssLayoutViewport: layout,
          cssVisualViewport: {
            offsetX: 200,
            offsetY: 100,
            pageX: 200,
            pageY: 400,
            clientWidth: 500,
            clientHeight: 400,
            scale: 2,
          },
        };
      },
    },
  });
  await run("click", { x: 0.5, y: 0.25 });
  const [moved] = mine(pages, "Input.dispatchMouseEvent").map((i) => i.params);
  assert.deepEqual([moved.x, moved.y], [450, 200]);
  // A screenshot undoes the zoom before it is taken.
  await run("screenshot");
  assert.deepEqual(pages.state.scaled, [1]);
});

// A page whose accessibility tree knows what lies at a point: the button of node 6
// at the centre of its box, a dialog of node 50 everywhere else.
function hitPage(extra = {}) {
  const part = (id, role, name, parentId) => ({
    nodeId: `a${id}`,
    backendDOMNodeId: id,
    ignored: false,
    role: { value: role },
    name: { value: name },
    ...(parentId && { parentId: `a${parentId}` }),
  });
  const trees = {
    6: [part(6, "button", "Continue", 1), part(1, "RootWebArea", "Shop")],
    50: [part(50, "dialog", "Cookie notice", 1), part(1, "RootWebArea", "Shop")],
  };
  return {
    override(message, state, child) {
      const { method, params } = message;
      if (method === "DOM.getNodeForLocation")
        return { backendNodeId: params.x === 140 && params.y === 215 ? 6 : 50 };
      if (method === "Accessibility.getPartialAXTree")
        return { nodes: trees[params.backendNodeId] ?? [] };
      return extra.override?.(message, state, child);
    },
  };
}

test("a click says what it landed on", async (t) => {
  const { run } = fixture(t, { pages: hitPage() });
  await run("snapshot");
  assert.deepEqual(await run("click", { element: 5 }), {
    clicked: 5,
    hit: 'button "Continue"',
  });
  assert.deepEqual(await run("click", { x: 0.5, y: 0.5 }), {
    clicked: { x: 500, y: 400 },
    hit: 'dialog "Cookie notice"',
  });
});

test("an upload that opens no file dialog says what its click landed on", async (t) => {
  const { work, run } = fixture(t, { pages: hitPage(), limits: quick });
  fs.writeFileSync(path.join(work, "logo.png"), "png");
  await run("snapshot");
  const refused = (input) =>
    run("upload", { ...input, paths: ["logo.png"] }).then(
      () => assert.fail("not refused"),
      (error) => {
        assert.equal(error.code, "BROWSER_NOT_FILE_INPUT");
        return error.detail;
      },
    );
  assert.match(await refused({ element: 5 }), /^Element 5 \(button "Continue"\) is not/);
  assert.match(
    await refused({ x: 0.5, y: 0.5 }),
    /^The click at x 0\.5, y 0\.5 landed on dialog "Cookie notice", and no file dialog/,
  );
  // Something else lies over the element's centre.
  const { run: covered, work: other } = fixture(t, {
    pages: {
      ...hitPage(),
      nodes: { ...formNodes(), 6: { nodeName: "BUTTON", box: [0, 0, 10, 10] } },
    },
    limits: quick,
  });
  fs.writeFileSync(path.join(other, "logo.png"), "png");
  await covered("snapshot");
  await assert.rejects(covered("upload", { element: 5, paths: ["logo.png"] }), {
    code: "BROWSER_NOT_FILE_INPUT",
    detail:
      /^The click on element 5 landed on dialog "Cookie notice" instead of button "Continue", which it seems to cover/,
  });
});

// A page that records drag interception and drag events, and with `intercept` hands
// over an HTML5 drag on the first move with the button down (from `from`, its own
// session by default) or fails the second one with `failMove`.
// With `late`, the drag is handed over only as the button is released.
function dragPage({ intercept = false, from, failMove = false, late = false } = {}) {
  let moves = 0;
  return {
    override(message, state, child) {
      const { method, params, sessionId } = message;
      if (method === "Input.setInterceptDrags" || method === "Input.dispatchDragEvent") {
        state.inputs.push({ method, params, sessionId });
        return {};
      }
      if (
        late &&
        method === "Input.dispatchMouseEvent" &&
        params.type === "mouseReleased"
      )
        child.event(
          "Input.dragIntercepted",
          { data: { items: [], dragOperationsMask: 1 } },
          sessionId,
        );
      if (method === "Input.dispatchMouseEvent" && params.type === "mouseMoved") {
        if (params.buttons !== 1) return undefined;
        moves++;
        if (failMove && moves === 2) return { error: { code: -32000, message: "gone" } };
        if (intercept && moves === 1)
          setImmediate(() =>
            child.event(
              "Input.dragIntercepted",
              { data: { items: [], dragOperationsMask: 1 } },
              from ?? sessionId,
            ),
          );
      }
      return undefined;
    },
  };
}
const dragged = (pages) =>
  pages.state.inputs
    .filter((i) => i.method !== "Runtime.callFunctionOn")
    .map(({ method, params }) =>
      method === "Input.setInterceptDrags"
        ? ["intercept", params.enabled]
        : method === "Input.dispatchDragEvent"
          ? [params.type, params.x, params.y]
          : [params.type, params.x, params.y, params.buttons],
    );

test("dragPath moves in even steps of about 20 ms, 5 to 50 of them", () => {
  const from = { x: 0, y: 100 };
  assert.deepEqual(dragPath(from, { x: 100, y: 0 }, 100), {
    points: [
      { x: 20, y: 80 },
      { x: 40, y: 60 },
      { x: 60, y: 40 },
      { x: 80, y: 20 },
      { x: 100, y: 0 },
    ],
    everyMs: 20,
  });
  assert.equal(dragPath(from, from).points.length, 15);
  assert.equal(dragPath(from, from, 50).points.length, 5);
  assert.equal(dragPath(from, from, 5000).points.length, 50);
});

test("drag presses, moves in steps with the button down and releases", async (t) => {
  const { pages, run } = fixture(t, { pages: dragPage() });
  await run("snapshot");
  const answer = await run("drag", { element: 5, dx: 0.1, dy: -0.1, durationMs: 100 });
  assert.deepEqual(answer, {
    dragged: { from: { x: 140, y: 215 }, to: { x: 240, y: 135 } },
    html5Drag: false,
  });
  assert.deepEqual(dragged(pages), [
    ["intercept", true],
    ["mouseMoved", 140, 215, 0],
    ["mousePressed", 140, 215, 1],
    ["mouseMoved", 160, 199, 1],
    ["mouseMoved", 180, 183, 1],
    ["mouseMoved", 200, 167, 1],
    ["mouseMoved", 220, 151, 1],
    ["mouseMoved", 240, 135, 1],
    ["mouseReleased", 240, 135, 0],
    ["intercept", false],
  ]);
  const press = mine(pages, "Input.dispatchMouseEvent")[1].params;
  assert.equal(press.button, "left");
  // To a point by fractions, and an offset that leaves the viewport stops at its edge.
  pages.state.inputs = [];
  const point = await run("drag", { x: 0.5, y: 0.5, toX: 0.25, toY: 1 });
  assert.deepEqual(point.dragged, { from: { x: 500, y: 400 }, to: { x: 250, y: 799 } });
  const edge = await run("drag", { x: 0.5, y: 0.5, dx: -1 });
  assert.deepEqual(edge.dragged.to, { x: 0, y: 400 });
  // To another element by number.
  const element = await run("drag", { x: 0, y: 0, toElement: 5, holdMs: 10 });
  assert.deepEqual(element.dragged.to, { x: 140, y: 215 });
});

test("an HTML5 drag the page starts is dropped by drag events", async (t) => {
  const { pages, run } = fixture(t, { pages: dragPage({ intercept: true }) });
  const answer = await run("drag", { x: 0, y: 0, toX: 0.1, toY: 0.1, durationMs: 100 });
  assert.equal(answer.html5Drag, true);
  const events = dragged(pages);
  assert.deepEqual(events.slice(0, 4), [
    ["intercept", true],
    ["mouseMoved", 0, 0, 0],
    ["mousePressed", 0, 0, 1],
    ["mouseMoved", 20, 16, 1],
  ]);
  assert.deepEqual(events.slice(4, 8), [
    ["dragEnter", 40, 32],
    ["dragOver", 60, 48],
    ["dragOver", 80, 64],
    ["dragOver", 100, 80],
  ]);
  assert.deepEqual(events.slice(-4), [
    ["dragOver", 100, 80],
    ["drop", 100, 80],
    ["mouseReleased", 100, 80, 0],
    ["intercept", false],
  ]);
  const drop = pages.state.inputs.find((i) => i.params.type === "drop");
  assert.deepEqual(drop.params.data, { items: [], dragOperationsMask: 1 });
});

test("a drag of another tab's session is not this drag's", async (t) => {
  const { pages, run } = fixture(t, { pages: dragPage({ intercept: true, from: "G9" }) });
  const answer = await run("drag", { x: 0, y: 0, dx: 0.1, durationMs: 50 });
  assert.equal(answer.html5Drag, false);
  assert.equal(mine(pages, "Input.dispatchDragEvent").length, 0);
});

test("drag refuses a missing or mixed destination and an end outside the view", async (t) => {
  const { pages, run } = fixture(t, { pages: dragPage({ failMove: true }) });
  for (const input of [
    { x: 0.1, y: 0.1 },
    { x: 0.1, y: 0.1, toX: 0.2 },
    { x: 0.1, y: 0.1, toX: 0.2, toY: 0.2, dx: 0.1 },
    { x: 0.1, y: 0.1, toElement: 1, dy: 0.1 },
    { x: 0.1, dx: 0.1 },
    { x: 0.1, y: 0.1, dx: 2 },
    { x: 0.1, y: 0.1, dx: 0.1, durationMs: 10 },
    { x: 0.1, y: 0.1, dx: 0.1, durationMs: 6000 },
    { x: 0.1, y: 0.1, dx: 0.1, holdMs: 5000 },
  ])
    await assert.rejects(run("drag", input), { code: "BROWSER_INPUT_INVALID" }, input);
  await assert.rejects(run("drag", { x: 0.1, y: 0.1, toElement: 5 }), {
    code: "BROWSER_ELEMENT_STALE",
  });
  await run("snapshot");
  pages.state.nodes[6].box = [10, 2000, 10, 10];
  await assert.rejects(run("drag", { x: 0.1, y: 0.1, toElement: 5 }), (error) => {
    assert.equal(error.code, "BROWSER_INPUT_INVALID");
    assert.match(error.detail, /outside the viewport/);
    return true;
  });
  assert.equal(mine(pages, "Input.dispatchMouseEvent").length, 0);
  // A step that fails releases the button where it is and turns interception off.
  await assert.rejects(run("drag", { x: 0.1, y: 0.1, dx: 0.1, durationMs: 100 }), {
    code: "BROWSER_CDP_FAILED",
  });
  // (The failed move to 140,80 never reached the page.)
  assert.deepEqual(dragged(pages).slice(-5), [
    ["mouseMoved", 100, 80, 0],
    ["mousePressed", 100, 80, 1],
    ["mouseMoved", 120, 80, 1],
    ["mouseReleased", 120, 80, 0],
    ["intercept", false],
  ]);
});

test("a drag that is cancelled while it holds the button releases it", async (t) => {
  const { pages, run } = fixture(t, { pages: dragPage(), callTimeoutMs: 1000 });
  await assert.rejects(run("drag", { x: 0.1, y: 0.1, dx: 0.1, holdMs: 3000 }), {
    code: "BROWSER_CALL_TIMEOUT",
  });
  // The cleanup runs after the call ended.
  await cleanedUp(pages);
  assert.deepEqual(dragged(pages).slice(1), [
    ["mouseMoved", 100, 80, 0],
    ["mousePressed", 100, 80, 1],
    ["mouseReleased", 100, 80, 0],
    ["intercept", false],
  ]);
});

// Waits until the cleanup that runs after a call ended turned interception off.
async function cleanedUp(pages) {
  const end = Date.now() + 10000;
  while (dragged(pages).at(-1)?.[0] !== "intercept" && Date.now() < end)
    await new Promise((resolve) => setTimeout(resolve, 10));
}

test("an HTML5 drag cancelled midway is cancelled in the page too", async (t) => {
  const { pages, run } = fixture(t, {
    pages: dragPage({ intercept: true }),
    callTimeoutMs: 1000,
  });
  await assert.rejects(
    run("drag", { x: 0, y: 0, toX: 0.5, toY: 0.5, durationMs: 3000 }),
    { code: "BROWSER_CALL_TIMEOUT" },
  );
  await cleanedUp(pages);
  const events = dragged(pages);
  const at = events.findIndex(([type]) => type === "dragCancel");
  assert.ok(at > 0, JSON.stringify(events));
  assert.ok(!events.some(([type]) => type === "drop"));
  const [, x, y] = events[at - 1];
  // Cancelled and released where the drag was, then interception off.
  assert.deepEqual(events.slice(at), [
    ["dragCancel", x, y],
    ["mouseReleased", x, y, 0],
    ["intercept", false],
  ]);
});

test("a drag handed over after the last look is cancelled, not left open", async (t) => {
  const { pages, run } = fixture(t, { pages: dragPage({ late: true }) });
  const answer = await run("drag", { x: 0, y: 0, dx: 0.1, durationMs: 50 });
  assert.equal(answer.html5Drag, false);
  assert.deepEqual(dragged(pages).slice(-3), [
    ["mouseReleased", 100, 0, 0],
    ["dragCancel", 100, 0],
    ["intercept", false],
  ]);
});

test("drags in one browser run one at a time", async (t) => {
  const { pages, run } = fixture(t, { pages: dragPage() });
  const [first, second] = await Promise.all([
    run("drag", { x: 0, y: 0, dx: 0.1, durationMs: 200 }),
    run("drag", { x: 0.5, y: 0.5, dy: 0.1, durationMs: 50 }),
  ]);
  assert.deepEqual(first.dragged.to, { x: 100, y: 0 });
  assert.deepEqual(second.dragged.to, { x: 500, y: 480 });
  const types = dragged(pages).map(([type]) => type);
  // The second turns interception on only after the first turned it off.
  const flags = dragged(pages)
    .filter(([type]) => type === "intercept")
    .map(([, enabled]) => enabled);
  assert.deepEqual(flags, [true, false, true, false]);
  const firstEnd = types.indexOf("intercept", 1);
  assert.equal(types.indexOf("mousePressed", firstEnd) > firstEnd, true);
  assert.equal(types.slice(0, firstEnd).filter((t) => t === "mousePressed").length, 1);
});

test("toElement of another tab than the start is stale, with a detail", async (t) => {
  const { run } = fixture(t, { pages: dragPage() });
  await run("snapshot");
  await run("open", { url: "https://example.com/other", newTab: true });
  await assert.rejects(run("drag", { x: 0.1, y: 0.1, toElement: 5 }), (error) => {
    assert.equal(error.code, "BROWSER_ELEMENT_STALE");
    assert.match(error.detail, /another tab/);
    return true;
  });
});

test("a drag that fails before its press releases nothing", async (t) => {
  const { pages, run } = fixture(t, {
    pages: {
      override: (message, state) => {
        const { method, params, sessionId } = message;
        if (method === "Input.setInterceptDrags") {
          state.inputs.push({ method, params, sessionId });
          return {};
        }
        if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed")
          return { error: { code: -32000, message: "gone" } };
        return undefined;
      },
    },
  });
  await assert.rejects(run("drag", { x: 0.1, y: 0.1, dx: 0.1 }), {
    code: "BROWSER_CDP_FAILED",
  });
  assert.deepEqual(
    dragged(pages).map(([type]) => type),
    ["intercept", "mouseMoved", "intercept"],
  );
});

test("click with a number from an older snapshot is BROWSER_ELEMENT_STALE", async (t) => {
  const { pages, run } = fixture(t);
  await assert.rejects(run("click", { element: 1 }), { code: "BROWSER_ELEMENT_STALE" });
  await run("snapshot");
  pages.state.axNodes = tree(ax(2, "heading", "Other"));
  await run("snapshot");
  await assert.rejects(run("click", { element: 4 }), { code: "BROWSER_ELEMENT_STALE" });
  // A node the page dropped since its snapshot.
  pages.state.axNodes = tree(ax(9, "button", "Gone"));
  await run("snapshot");
  await assert.rejects(run("click", { element: 1 }), { code: "BROWSER_ELEMENT_STALE" });
});

test("a process exit clears numbers and the next call relaunches", async (t) => {
  let crash = false;
  const { fake, lease, browser, run } = fixture(t, {
    pages: {
      override: ({ method }, state, child) => {
        if (!crash || method !== "Accessibility.getFullAXTree") return undefined;
        crash = false;
        child.exit("SIGKILL");
        return NO_REPLY;
      },
    },
  });
  await run("snapshot");
  crash = true;
  await assert.rejects(run("snapshot"), { code: "BROWSER_CLOSED" });
  assert.equal(lease.holder(browser.id), null);
  await assert.rejects(run("click", { element: 1 }), { code: "BROWSER_ELEMENT_STALE" });
  assert.equal(fake.launches.length, 2);
  const again = await run("snapshot");
  assert.match(again.elements, /^1 heading/m);
});

test("open of http://127.0.0.1 is BROWSER_NAVIGATION_BLOCKED unless allowPrivateNetwork", async (t) => {
  const { pages, store, browser, run } = fixture(t);
  await assert.rejects(run("open", { url: "http://127.0.0.1:8080/" }), {
    code: "BROWSER_NAVIGATION_BLOCKED",
  });
  await assert.rejects(run("open", { url: "file:///etc/passwd" }), {
    code: "BROWSER_NAVIGATION_BLOCKED",
  });
  assert.equal(pages.state.navigations.length, 0);
  store.update(browser.id, { allowPrivateNetwork: true });
  const opened = await run("open", { url: "http://127.0.0.1:8080/" });
  assert.equal(opened.url, "http://127.0.0.1:8080/");
  assert.equal(pages.state.navigations[0].url, "http://127.0.0.1:8080/");
});

test("a navigation the guard blocks answers BROWSER_NAVIGATION_BLOCKED", async (t) => {
  const { run } = fixture(t, {
    pages: {
      override: ({ method }) =>
        method === "Page.navigate"
          ? { frameId: "F", errorText: "net::ERR_BLOCKED_BY_CLIENT" }
          : undefined,
    },
  });
  await assert.rejects(run("open", { url: "https://example.com/x" }), {
    code: "BROWSER_NAVIGATION_BLOCKED",
  });
});

test("upload outside the working folder is BROWSER_PATH_OUTSIDE", async (t) => {
  const { pages, work, run } = fixture(t, { limits: quick });
  const elsewhere = temp(t, "browser-actions-elsewhere-");
  fs.writeFileSync(path.join(elsewhere, "secret.txt"), "x");
  fs.writeFileSync(path.join(work, "report.pdf"), "pdf");
  fs.symlinkSync(path.join(elsewhere, "secret.txt"), path.join(work, "link.txt"));
  await run("snapshot");
  for (const paths of [
    [path.join(elsewhere, "secret.txt")],
    ["../secret.txt"],
    ["link.txt"],
  ])
    await assert.rejects(run("upload", { element: 4, paths }), {
      code: "BROWSER_PATH_OUTSIDE",
    });
  await assert.rejects(run("upload", { element: 4, paths: ["missing.pdf"] }), {
    code: "BROWSER_FILE_NOT_FOUND",
  });
  await assert.rejects(run("upload", { element: 3, paths: ["report.pdf"] }), {
    code: "BROWSER_NOT_FILE_INPUT",
  });
  assert.equal(pages.state.files.length, 0);
  const done = await run("upload", { element: 4, paths: ["report.pdf"] });
  assert.deepEqual(done, {
    files: ["report.pdf"],
    uploads: { running: 0, finished: 0, failed: 0 },
  });
  assert.deepEqual(pages.state.files, [
    { backendNodeId: 5, files: [path.join(work, "report.pdf")] },
  ]);
});

test("a browser not in effective grants is BROWSER_NOT_FOUND", async (t) => {
  const { fake, store, browser, run } = fixture(t);
  await assert.rejects(run("snapshot", {}, "s3"), { code: "BROWSER_NOT_FOUND" });
  await assert.rejects(run("snapshot", { browser: "b-000000000000" }), {
    code: "BROWSER_NOT_FOUND",
  });
  assert.equal(fake.launches.length, 0);
  // By name too.
  await run("tabs", { browser: "Shop" });
  store.remove(browser.id);
  await assert.rejects(run("snapshot"), { code: "BROWSER_NOT_FOUND" });
  assert.deepEqual(await run("list"), { browsers: [] });
});

test("another session is BROWSER_BUSY and the owner's takeover BROWSER_HELD", async (t) => {
  const { lease, browser, run } = fixture(t);
  await run("tabs");
  await assert.rejects(run("tabs", {}, "s2"), (error) => {
    assert.equal(error.code, "BROWSER_BUSY");
    assert.ok(error.retryAfterMs > 0);
    return true;
  });
  lease.ownerTake(browser.id);
  await assert.rejects(run("tabs"), { code: "BROWSER_HELD" });
});

test("type focuses the element, inserts the text and submits", async (t) => {
  const { pages, run } = fixture(t);
  await run("snapshot");
  await run("type", { element: 3, text: "hunter2", submit: true });
  assert.deepEqual(
    mine(pages, "Input.insertText").map((i) => i.params.text),
    ["hunter2"],
  );
  const keys = mine(pages, "Input.dispatchKeyEvent").map((i) => i.params);
  assert.deepEqual(
    keys.map(({ type, key }) => [type, key]),
    [
      ["keyDown", "Enter"],
      ["keyUp", "Enter"],
    ],
  );
  await run("key", { key: "a", modifiers: ["Control"] });
  const shortcut = mine(pages, "Input.dispatchKeyEvent").at(-2).params;
  assert.equal(shortcut.modifiers, 2);
  assert.equal(shortcut.type, "rawKeyDown");
});

test("type answers what the named field took, never what it sent", async (t) => {
  // The field does not have the focus: nothing is sent at all.
  const away = fixture(t);
  away.pages.state.focus = false;
  await away.run("snapshot");
  const none = await away.run("type", { element: 3, text: "abc", submit: true });
  assert.equal(none.typed, 0);
  assert.match(none.note, /does not have the focus/);
  assert.deepEqual(mine(away.pages, "Input.insertText"), []);
  assert.deepEqual(mine(away.pages, "Input.dispatchKeyEvent"), []);
  // The text went elsewhere, or nowhere: said, and no Enter after it.
  for (const [typedInto, words] of [
    ["elsewhere", /went to another element/],
    ["none", /took no text/],
  ]) {
    const { pages, run } = fixture(t);
    pages.state.typedInto = typedInto;
    await run("snapshot");
    const answer = await run("type", { element: 3, text: "abc", submit: true });
    assert.equal(answer.typed, 0, typedInto);
    assert.match(answer.note, words);
    assert.deepEqual(mine(pages, "Input.dispatchKeyEvent"), [], typedInto);
  }
  // Without an element the text goes to whatever has the focus, as asked.
  const free = fixture(t);
  free.pages.state.focus = false;
  assert.deepEqual(await free.run("type", { text: "abc" }), { typed: 3 });
});

test("tabs, open in a new tab, select and close", async (t) => {
  const { pages, run } = fixture(t);
  assert.deepEqual((await run("tabs")).tabs, [
    { tab: "T1", title: "Example", url: "https://example.com/", current: true },
  ]);
  const opened = await run("open", { url: "https://example.com/new", newTab: true });
  assert.equal(opened.tab, "N1");
  assert.deepEqual(
    (await run("tabs")).tabs.map((tab) => [tab.tab, tab.current]),
    [
      ["T1", false],
      ["N1", true],
    ],
  );
  await run("tab_select", { tab: "T1" });
  assert.deepEqual(pages.state.activated, ["T1"]);
  await assert.rejects(run("tab_select", { tab: "nope" }), {
    code: "BROWSER_INPUT_INVALID",
  });
  await run("tab_close", { tab: "N1" });
  assert.deepEqual(
    (await run("tabs")).tabs.map((tab) => tab.tab),
    ["T1"],
  );
});

test("a detached tab session is attached again", async (t) => {
  const { pages, fake, run } = fixture(t);
  await run("snapshot");
  await run("snapshot");
  assert.equal(pages.state.attached.length, 1);
  const child = fake.launches[0].child;
  child.event("Target.detachedFromTarget", {
    sessionId: pages.state.attached[0].sessionId,
  });
  await new Promise((resolve) => setImmediate(resolve));
  await run("snapshot");
  assert.equal(pages.state.attached.length, 2);
});

test("actions never touch the guard's browser-level switches", async (t) => {
  const { fake, store, browser, run } = fixture(t);
  store.update(browser.id, { allowPrivateNetwork: true });
  await run("tabs");
  const child = fake.launches[0].child;
  const before = child.received.length;
  await run("open", { url: "http://127.0.0.1/", newTab: true });
  await run("snapshot");
  await run("screenshot");
  await run("scroll", { direction: "down" });
  await run("back");
  await run("reload");
  await run("wait", { text: "x", timeoutMs: 100 });
  const after = child.received.slice(before).map((m) => m.method);
  for (const method of after)
    assert.ok(
      !/^Fetch\.|^Target\.setAutoAttach$|^Target\.setDiscoverTargets$/.test(method),
      method,
    );
});

test("screenshot answers a JPEG of the viewport", async (t) => {
  const { fake, run } = fixture(t);
  const shot = await run("screenshot");
  assert.equal(shot.mimeType, "image/jpeg");
  assert.ok(Buffer.isBuffer(shot.image));
  const call = fake.launches[0].child.received.find(
    (m) => m.method === "Page.captureScreenshot",
  );
  assert.equal(call.params.format, "jpeg");
  assert.equal(call.params.clip.scale, 1);
  assert.deepEqual([shot.width, shot.height], [1000, 800]);
});

test("wait finds text the page shows, or answers that it did not appear", async (t) => {
  const { pages, run } = fixture(t, { pages: { text: "Order placed" } });
  assert.deepEqual(await run("wait", { text: "order  PLACED" }), {
    found: true,
    inViewport: true,
    snippet: "Order placed",
  });
  assert.deepEqual(await run("wait", { text: "Nope", timeoutMs: 300 }), { found: false });
  // Text the page holds without showing it is not found.
  pages.state.unseen = "Saved for screen readers";
  assert.deepEqual(await run("wait", { text: "saved", timeoutMs: 300 }), {
    found: false,
    hidden: true,
  });
  // Until a text is gone.
  setTimeout(() => (pages.state.text = ""), 150);
  assert.deepEqual(await run("wait", { text: "Order placed", gone: true }), {
    gone: true,
    found: false,
  });
  pages.state.text = "Order placed";
  const still = await run("wait", { text: "Order placed", gone: true, timeoutMs: 300 });
  assert.deepEqual([still.gone, still.found], [false, true]);
  for (const input of [{ gone: true }, { element: 1 }, { text: " " }])
    await assert.rejects(run("wait", input), { code: "BROWSER_INPUT_INVALID" });
});

test("wait without text answers whether the page has loaded and its requests rest", async (t) => {
  const rules = { quietMs: 80, dwellMs: 20, longMs: 400, everyMs: 10 };
  const { pages, fake, run } = fixture(t, {
    pages: dialogPage({}),
    limits: { ...ACTION_LIMITS, wait: { ...ACTION_LIMITS.wait, ...rules } },
  });
  await run("snapshot");
  const child = fake.launches[0].child;
  const event = async (method, params) => {
    child.event(method, params, "G1");
    await new Promise((resolve) => setImmediate(resolve));
  };
  const settled = await run("wait", {});
  assert.equal("found" in settled, false);
  assert.deepEqual(
    [settled.settled, settled.loaded, settled.pendingRequests, settled.quietMs >= 80],
    [true, true, 0, true],
  );
  // A request of the tab is running: not settled, and the answer says why.
  const request = { requestId: "r1", type: "XHR", request: {} };
  await event("Network.requestWillBeSent", request);
  assert.deepEqual(await run("wait", { timeoutMs: 100 }), {
    settled: false,
    loaded: true,
    quietMs: 0,
    pendingRequests: 1,
  });
  // It ends during the wait: settled once it has been quiet for long enough.
  setTimeout(() => event("Network.loadingFinished", { requestId: "r1" }), 60);
  const after = await run("wait", { timeoutMs: 2000 });
  assert.deepEqual([after.settled, after.pendingRequests], [true, 0]);
  // A document that has not loaded is not settled, however quiet.
  pages.state.loaded = false;
  assert.deepEqual(Object.entries(await run("wait", { timeoutMs: 150 })).slice(0, 2), [
    ["settled", false],
    ["loaded", false],
  ]);
  pages.state.loaded = true;
  // A request that runs on and on stops counting, and shows as ignored.
  await event("Network.requestWillBeSent", { ...request, requestId: "r2" });
  const patient = await run("wait", { timeoutMs: 3000 });
  assert.deepEqual(
    [patient.settled, patient.pendingRequests, patient.ignoredRequests],
    [true, 0, 1],
  );
});

test("back, forward and reload use the tab's history", async (t) => {
  const { pages, run } = fixture(t);
  await run("back");
  await run("reload");
  assert.deepEqual(
    pages.state.navigations.map((n) => [n.method, n.params?.entryId]),
    [
      ["Page.navigateToHistoryEntry", 1],
      ["Page.reload", undefined],
    ],
  );
  // Forward again to where it came from, and no further: the history ends there.
  assert.equal((await run("forward")).moved, true);
  assert.deepEqual(pages.state.navigations.at(-1).params, { entryId: 2 });
  assert.equal((await run("forward")).moved, false);
  assert.equal(pages.state.navigations.length, 3);
});

// A tab whose page answers nothing (`hung`), and optionally a browser that does not
// answer either (`dead`).
function hungPage(state) {
  return {
    override(message) {
      if (message.method === "Browser.getVersion") return state.dead ? NO_REPLY : {};
      if (!state.hung || !message.sessionId?.endsWith(`-${state.hung}`)) return undefined;
      // The browser process answers these itself.
      if (["Page.getNavigationHistory", "Page.reload"].includes(message.method))
        return undefined;
      return NO_REPLY;
    },
  };
}
const shortWaits = (process) => {
  process.callMs = 60;
};
const quickTabs = {
  ...ACTION_LIMITS,
  tab: { heavyMs: 200, browserMs: 60, aliveMs: 60, listedMs: 60, listed: 30 },
};

test("a tab that does not answer is told apart from a browser that does not", async (t) => {
  const state = {};
  const { run, processFor, browser } = fixture(t, {
    pages: hungPage(state),
    limits: quickTabs,
  });
  shortWaits(processFor(browser.id));
  await run("snapshot");
  state.hung = "T1";
  await assert.rejects(run("click", { element: 5 }), {
    code: "BROWSER_TAB_UNRESPONSIVE",
    status: 504,
  });
  assert.deepEqual(
    (await run("tabs")).tabs.map((tab) => [tab.tab, tab.state]),
    [["T1", "unresponsive"]],
  );
  // Nothing answers: that is the browser, not the tab.
  state.dead = true;
  await assert.rejects(run("click", { element: 5 }), { code: "BROWSER_CDP_FAILED" });
});

test("reload replaces a tab that does not answer and says so", async (t) => {
  const state = {};
  const { pages, run, processFor, browser } = fixture(t, {
    pages: hungPage(state),
    limits: quickTabs,
  });
  shortWaits(processFor(browser.id));
  await run("snapshot");
  state.hung = "T1";
  const answer = await run("reload");
  assert.equal(answer.replaced, true);
  assert.equal(answer.tab, "N1");
  assert.match(answer.note, /did not answer.*new tab/);
  assert.deepEqual(
    pages.state.targets.map((target) => target.targetId),
    ["N1"],
  );
  // The new tab opened the address the old one was at, by its history.
  assert.deepEqual(
    pages.state.navigations.map((n) => n.url),
    ["https://example.com/b"],
  );
  assert.deepEqual(
    (await run("tabs")).tabs.map((tab) => [tab.tab, tab.current, tab.state]),
    [["N1", true, undefined]],
  );
  await assert.rejects(run("click", { element: 5 }), { code: "BROWSER_ELEMENT_STALE" });
});

test("a crashed tab answers BROWSER_TAB_CRASHED at once and reloads in place", async (t) => {
  const { pages, fake, run } = fixture(t);
  await run("snapshot");
  const child = fake.launches[0].child;
  child.event("Target.targetCrashed", { targetId: "T1", status: "crashed" });
  await new Promise((resolve) => setImmediate(resolve));
  const sent = child.received.length;
  await assert.rejects(run("snapshot"), { code: "BROWSER_TAB_CRASHED", status: 502 });
  // Nothing was sent to the tab's page.
  assert.deepEqual(
    child.received.slice(sent).filter((message) => message.sessionId),
    [],
  );
  assert.equal((await run("tabs")).tabs[0].state, "crashed");
  const answer = await run("reload");
  assert.deepEqual([answer.tab, answer.replaced], ["T1", undefined]);
  assert.deepEqual(
    pages.state.navigations.map((n) => n.method),
    ["Page.reload"],
  );
  assert.equal((await run("tabs")).tabs[0].state, undefined);
  await run("snapshot");
});

test("a tab marked crashed is free again once it was reloaded by someone else", async (t) => {
  // The guard's session G1 is on tab T1; the tools hold no session that hears of it.
  const { fake, run } = fixture(t, { pages: dialogPage({}) });
  await run("snapshot");
  const child = fake.launches[0].child;
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  for (const [method, params] of [
    // The owner reloads the crashed tab in the live view.
    ["Inspector.targetReloadedAfterCrash", {}],
    // Or it loads a document again.
    ["Page.frameNavigated", { frame: { id: "main", loaderId: "L2" } }],
  ]) {
    child.event("Target.targetCrashed", { targetId: "T1", status: "crashed" });
    await tick();
    await assert.rejects(run("snapshot"), { code: "BROWSER_TAB_CRASHED" });
    child.event(method, params, "G1");
    await tick();
    assert.equal((await run("tabs")).tabs[0].state, undefined, method);
    await run("snapshot");
  }
  // A frame inside the tab that navigates says nothing about the tab.
  child.event("Target.targetCrashed", { targetId: "T1", status: "crashed" });
  child.event("Page.frameNavigated", { frame: { id: "f", parentId: "main" } }, "G1");
  await tick();
  await assert.rejects(run("snapshot"), { code: "BROWSER_TAB_CRASHED" });
});

test("a heavy read ends with its call and asks the browser nothing afterwards", async (t) => {
  const { fake, run, processFor, browser } = fixture(t, {
    callTimeoutMs: 300,
    limits: {
      ...ACTION_LIMITS,
      tab: { heavyMs: 5000, browserMs: 2000, aliveMs: 60, listedMs: 60, listed: 30 },
    },
    pages: {
      override: (message) =>
        message.method === "Accessibility.getFullAXTree" ? NO_REPLY : undefined,
    },
  });
  await run("tabs");
  const child = fake.launches[0].child;
  await assert.rejects(run("snapshot"), { code: "BROWSER_CALL_TIMEOUT" });
  await new Promise((resolve) => setTimeout(resolve, 150));
  // The read's own wait ended with the call, not after its thirty seconds.
  assert.equal(processFor(browser.id).pipe().pending.size, 0);
  assert.deepEqual(
    child.received.filter((message) => message.method === "Browser.getVersion"),
    [],
  );
});

test("objects of the page are released also when the call ended meanwhile", async (t) => {
  // The page answers one command only after the call's deadline.
  const late = (method, when = () => true) => {
    const state = { done: null };
    state.override = (message, pages, child) => {
      if (message.method !== method || !when(message) || state.done) return undefined;
      state.done = new Promise((resolve) =>
        setTimeout(() => {
          child.output.write(
            `${JSON.stringify({ id: message.id, result: { result: { value: {} } }, sessionId: message.sessionId })}\0`,
          );
          resolve();
        }, 450),
      );
      return NO_REPLY;
    };
    return state;
  };
  const released = (fake, method) =>
    fake.launches[0].child.received.filter((message) => message.method === method);
  // `select` runs a function on the element's object.
  const select = late("Runtime.callFunctionOn");
  const first = fixture(t, { callTimeoutMs: 300, pages: { override: select.override } });
  await first.run("snapshot");
  await assert.rejects(first.run("select", { element: 2, option: "Germany" }), {
    code: "BROWSER_CALL_TIMEOUT",
  });
  await select.done;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(released(first.fake, "Runtime.releaseObject").length, 1);
  // `scroll` holds the areas around its place as a group of objects.
  const wheel = late(
    "Input.dispatchMouseEvent",
    (message) => message.params.type === "mouseWheel",
  );
  const second = fixture(t, { callTimeoutMs: 300, pages: { override: wheel.override } });
  await second.run("tabs");
  await assert.rejects(second.run("scroll", { direction: "down" }), {
    code: "BROWSER_CALL_TIMEOUT",
  });
  await wheel.done;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(released(second.fake, "Runtime.releaseObjectGroup").length, 1);
});

test("a tab that shows a dialog says so at once and is answered, not replaced", async (t) => {
  // The guard's session G1 is on tab T1 and reports the page's dialogs. While one is
  // open the page answers nothing, as a page that hangs.
  const state = {};
  const announced = dialogPage({});
  const hung = hungPage(state);
  const { pages, fake, run, processFor, browser } = fixture(t, {
    pages: {
      override(message, pageState, child) {
        announced.override(message, pageState, child);
        if (message.method === "Page.handleJavaScriptDialog") {
          state.hung = null;
          state.answers = [...(state.answers ?? []), [message.sessionId, message.params]];
          child.event("Page.javascriptDialogClosed", { result: true }, "G1");
          return {};
        }
        return hung.override(message);
      },
    },
    limits: quickTabs,
  });
  shortWaits(processFor(browser.id));
  await run("snapshot");
  const child = fake.launches[0].child;
  const open = async (type, message) => {
    state.hung = "T1";
    child.event("Page.javascriptDialogOpening", { type, message }, "G1");
    // A second session of the tab reports the same dialog.
    child.event("Page.javascriptDialogOpening", { type, message }, "G2");
    await new Promise((resolve) => setImmediate(resolve));
  };
  await open("confirm", `Delete ${"x".repeat(400)}`);
  const sent = child.received.length;
  const refused = await run("snapshot").catch((error) => error);
  assert.deepEqual([refused.code, refused.status], ["BROWSER_DIALOG_OPEN", 409]);
  assert.match(refused.detail, /^It is a confirm dialog\. Its text is data of the page/);
  // The page's text is quoted and bounded.
  assert.ok(refused.detail.length < 420, `${refused.detail.length}`);
  await assert.rejects(run("reload"), { code: "BROWSER_DIALOG_OPEN" });
  await assert.rejects(run("click", { element: 5 }), { code: "BROWSER_DIALOG_OPEN" });
  // Nothing was sent to the page, and nothing replaced the tab.
  assert.deepEqual(
    child.received.slice(sent).filter((message) => message.sessionId),
    [],
  );
  const [tab] = (await run("tabs")).tabs;
  assert.deepEqual([tab.tab, tab.state, tab.dialog.kind], ["T1", "dialog", "confirm"]);
  assert.equal(tab.dialog.message.length, 301);
  const answer = await run("dialog", { accept: false });
  assert.deepEqual([answer.dialog, answer.accepted], ["confirm", false]);
  assert.deepEqual(state.answers, [["G1", { accept: false }]]);
  assert.equal((await run("tabs")).tabs[0].state, undefined);
  await run("snapshot");
  await assert.rejects(run("dialog", { accept: true }), {
    code: "BROWSER_INPUT_INVALID",
  });
  // A prompt gets its text.
  await open("prompt", "Name?");
  await run("dialog", { accept: true, text: "Ada" });
  assert.deepEqual(state.answers[1], ["G1", { accept: true, promptText: "Ada" }]);
  // A dialog that opens while a command waits for the page ends the wait at once.
  state.hung = "T1";
  setTimeout(
    () =>
      child.event("Page.javascriptDialogOpening", { type: "alert", message: "Hi" }, "G1"),
    20,
  );
  const waiting = await run("click", { element: 5 }).catch((error) => error);
  assert.equal(waiting.code, "BROWSER_DIALOG_OPEN");
  assert.match(waiting.detail, /alert dialog.*"Hi"$/);
  // Without that, the tab would have been reported as not answering.
  await run("dialog", { accept: true });
  // The question before leaving a page is accepted for a navigation the caller asked
  // for, and is the session's to answer otherwise.
  state.answers = [];
  const leave = { type: "beforeunload", message: "" };
  pages.state.onNavigate = () => child.event("Page.javascriptDialogOpening", leave, "G1");
  await run("open", { url: "https://example.com/next" });
  await run("reload");
  assert.deepEqual(state.answers, [
    ["G1", { accept: true }],
    ["G1", { accept: true }],
  ]);
  pages.state.onNavigate = null;
  await open("beforeunload", "");
  const leaving = await run("snapshot").catch((error) => error);
  assert.match(leaving.detail, /^It is a leave-page dialog/);
  assert.equal((await run("dialog", { accept: false })).dialog, "beforeunload");
});

test("select and scroll reach the element", async (t) => {
  const { pages, run } = fixture(t);
  await run("snapshot");
  await run("select", { element: 2, option: "Germany" });
  const call = mine(pages, "Runtime.callFunctionOn")[0].params;
  assert.equal(call.objectId, "obj-3");
  assert.deepEqual(call.arguments, [{ value: "Germany" }]);
  assert.deepEqual(await run("scroll", { element: 5 }), { scrolled: 5, moved: false });
  await assert.rejects(run("scroll", {}), { code: "BROWSER_INPUT_INVALID" });
});

test("scroll sends the wheel by the amount and answers what it measured", async (t) => {
  const { pages, run } = fixture(t, {
    limits: { ...ACTION_LIMITS, scroll: { startMs: 60, restMs: 300, everyMs: 10 } },
  });
  const wheels = () =>
    mine(pages, "Input.dispatchMouseEvent")
      .map((i) => i.params)
      .filter((p) => p.type === "mouseWheel")
      .map(({ x, y, deltaX, deltaY }) => [x, y, deltaX, deltaY]);
  // The fake viewport is 1000 by 800 and its one area scrolls 1600 down.
  assert.deepEqual(await run("scroll", { direction: "down" }), {
    scrolled: "down",
    moved: true,
    atStart: false,
    atEnd: false,
  });
  assert.deepEqual(
    await run("scroll", { direction: "down", amount: 2, x: 0.1, y: 0.25 }),
    { scrolled: "down", moved: true, atStart: false, atEnd: true },
  );
  assert.deepEqual(wheels(), [
    [500, 400, 0, 640],
    [100, 200, 0, 1600],
  ]);
  assert.deepEqual(await run("scroll", { direction: "down" }), {
    scrolled: "down",
    moved: false,
    atStart: false,
    atEnd: true,
  });
  assert.deepEqual(await run("scroll", { to: "top" }), {
    scrolled: "top",
    moved: true,
    atStart: true,
    atEnd: false,
  });
  // Content that only grew did not move: `moved` is about the position.
  pages.state.wheel = "grow";
  assert.deepEqual(await run("scroll", { direction: "down" }), {
    scrolled: "down",
    moved: false,
    atStart: true,
    atEnd: false,
  });
  pages.state.wheel = true;
  // Sideways the area has no range: nothing moves and it is at both ends.
  assert.deepEqual(await run("scroll", { direction: "right", amount: 0.5 }), {
    scrolled: "right",
    moved: false,
    atStart: true,
    atEnd: true,
  });
  // A frame under the point that did not move the page: no guess.
  pages.state.frame = true;
  pages.state.wheel = false;
  const framed = await run("scroll", { direction: "down" });
  assert.equal("moved" in framed, false);
  assert.match(framed.note, /frame/);
  for (const input of [
    { amount: 1 },
    { direction: "up", to: "top" },
    { direction: "up", x: 0.5 },
    { direction: "up", amount: 11 },
    { to: "middle" },
  ])
    await assert.rejects(run("scroll", input), { code: "BROWSER_INPUT_INVALID" });
});

test("request_takeover asks the owner and needs no running browser", async (t) => {
  const { fake, lease, browser, run } = fixture(t);
  const answer = await run("request_takeover", { reason: "Captcha" });
  assert.deepEqual(answer, {
    link: `/browsers/${browser.id}/live?take=1`,
    markdown: `[Take over the browser](agentpier:browser-takeover/${browser.id})`,
  });
  assert.deepEqual(
    lease.requests(browser.id).map((r) => [r.sessionId, r.reason]),
    [["s1", "Captcha"]],
  );
  assert.equal(fake.launches.length, 0);
});

test("list shows the session's browsers without starting them", async (t) => {
  const { fake, browser, run } = fixture(t);
  assert.deepEqual(await run("list"), {
    browsers: [{ id: browser.id, name: "Shop", running: false }],
  });
  await run("tabs");
  const [entry] = (await run("list")).browsers;
  assert.equal(entry.running, true);
  assert.deepEqual(entry.tab, { title: "Example", url: "https://example.com/" });
  assert.equal(fake.launches.length, 1);
});

test("bad input is BROWSER_INPUT_INVALID and a caller that is no session is refused", async (t) => {
  const { actions, run } = fixture(t);
  await assert.rejects(run("click", { element: 0 }), { code: "BROWSER_INPUT_INVALID" });
  await assert.rejects(run("open", { url: 3 }), { code: "BROWSER_INPUT_INVALID" });
  await assert.rejects(run("nothing"), { code: "BROWSER_INPUT_INVALID" });
  await assert.rejects(actions.run("list", {}, { caller: { kind: "agent", id: "a" } }), {
    code: "BROWSER_SESSION_INELIGIBLE",
  });
});

test("a call that takes too long is BROWSER_CALL_TIMEOUT", async (t) => {
  let hang = false;
  const { run } = fixture(t, {
    callTimeoutMs: 200,
    pages: {
      override: ({ method }) =>
        hang && method === "Accessibility.getFullAXTree" ? NO_REPLY : undefined,
    },
  });
  await run("tabs");
  hang = true;
  await assert.rejects(run("snapshot"), { code: "BROWSER_CALL_TIMEOUT" });
});

test("a start that fails frees the lease it took, not one held before", async (t) => {
  let present = false;
  const { lease, browser, run } = fixture(t, { app: () => present });
  await assert.rejects(run("tabs"), { code: "BROWSER_NO_APP" });
  assert.equal(lease.holder(browser.id), null);
  // Another session may call at once.
  present = true;
  await run("tabs", {}, "s2");
  assert.equal(lease.holder(browser.id), "s2");
});

test("a start that fails keeps a lease the session held before the call", async (t) => {
  let present = false;
  const { lease, browser, run } = fixture(t, { app: () => present });
  lease.acquire(browser.id, "s1");
  await assert.rejects(run("tabs"), { code: "BROWSER_NO_APP" });
  assert.equal(lease.holder(browser.id), "s1");
});

test("a call past its deadline sends no further command to the page", async (t) => {
  let slow = null;
  const { pages, run } = fixture(t, {
    callTimeoutMs: 300,
    pages: {
      override: (message, state, child) => {
        if (message.method !== "DOM.scrollIntoViewIfNeeded") return undefined;
        // Answered only after the call's deadline.
        slow = new Promise((resolve) =>
          setTimeout(() => {
            child.output.write(
              `${JSON.stringify({ id: message.id, result: {}, sessionId: message.sessionId })}\0`,
            );
            resolve();
          }, 500),
        );
        return NO_REPLY;
      },
    },
  });
  await run("snapshot");
  await assert.rejects(run("click", { element: 5 }), { code: "BROWSER_CALL_TIMEOUT" });
  await slow;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(mine(pages, "Input.dispatchMouseEvent"), []);
});

test("a cancelled call sends no further command to the page", async (t) => {
  const controller = new AbortController();
  const { pages, actions, browser } = fixture(t, {
    pages: {
      override: (message, state, child) => {
        if (message.method !== "DOM.focus") return undefined;
        controller.abort();
        setTimeout(() => {
          child.output.write(
            `${JSON.stringify({ id: message.id, result: {}, sessionId: message.sessionId })}\0`,
          );
        }, 50);
        return NO_REPLY;
      },
    },
  });
  const caller = { kind: "session", id: "s1", name: "s1" };
  await actions.run("snapshot", { browser: browser.id }, { caller });
  await assert.rejects(
    actions.run(
      "type",
      { browser: browser.id, element: 3, text: "secret" },
      { caller, signal: controller.signal },
    ),
    { code: "BROWSER_CALL_CANCELLED" },
  );
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(mine(pages, "Input.insertText"), []);
});

test("list names no tab while the owner holds the browser", async (t) => {
  const { lease, browser, run } = fixture(t);
  await run("tabs");
  lease.ownerTake(browser.id);
  assert.deepEqual(await run("list"), {
    browsers: [{ id: browser.id, name: "Shop", running: true }],
  });
  lease.ownerHandBack(browser.id);
  assert.equal((await run("list")).browsers[0].tab.url, "https://example.com/");
});

// A field the page models: `state.field` is what it holds. Selecting and Backspace
// empty it unless it is `stubborn`; only setting its value empties a stubborn one,
// unless it is `locked`.
function fieldPage(field) {
  return {
    override(message, state) {
      const { method, params } = message;
      if (method === "Input.dispatchKeyEvent") {
        const deletes = params.key === "Backspace" || params.key === "Delete";
        if (params.type !== "keyUp" && deletes && !field.stubborn) field.text = "";
        return undefined;
      }
      if (method !== "Runtime.callFunctionOn" || !params.objectId?.startsWith("obj-"))
        return undefined;
      state.inputs.push({ method, params, sessionId: message.sessionId });
      const source = params.functionDeclaration;
      if (/selectAllChildren/.test(source))
        return { result: { type: "string", value: field.kind ?? "field" } };
      if (/getOwnPropertyDescriptor/.test(source)) {
        if (!field.locked) field.text = "";
        return { result: { type: "undefined" } };
      }
      // Where the text goes, and whether the field has the focus: the fake's own.
      if (!/u200b/.test(source)) return undefined;
      return { result: { type: "boolean", value: field.text === "" } };
    },
  };
}
const quickClear = { ...ACTION_LIMITS, clear: { emptyMs: 30, everyMs: 10 } };
const keysOf = (pages) =>
  mine(pages, "Input.dispatchKeyEvent")
    .filter((i) => i.params.type !== "keyUp")
    .map((i) => [i.params.key, i.params.commands?.[0]].filter(Boolean).join(":"));

test("type with clear empties the field by selecting and Backspace, then types", async (t) => {
  const field = { text: "old" };
  const { pages, run } = fixture(t, { pages: fieldPage(field), limits: quickClear });
  await run("snapshot");
  assert.deepEqual(await run("type", { element: 2, text: "new", clear: true }), {
    typed: 3,
    cleared: true,
  });
  assert.deepEqual(keysOf(pages), ["Backspace"]);
  assert.deepEqual(
    mine(pages, "Input.insertText").map((i) => i.params.text),
    ["new"],
  );
});

test("a field that stays full is emptied another way, or not typed into", async (t) => {
  // A plain field that ignores the keys: its value is set.
  const stubborn = { text: "old", stubborn: true };
  const first = fixture(t, {
    pages: fieldPage(stubborn),
    limits: quickClear,
    platform: "darwin",
  });
  await first.run("snapshot");
  assert.deepEqual(await first.run("type", { element: 2, text: "new", clear: true }), {
    typed: 3,
    cleared: true,
  });
  assert.deepEqual(keysOf(first.pages), ["Backspace", "a:selectAll", "Delete"]);
  // The select all is the platform's shortcut, its modifier held: on no platform can
  // the key type a character where the editing command is not taken.
  for (const [platform, modifiers, command] of [
    ["darwin", 4, "selectAll"],
    ["linux", 2, undefined],
    ["win32", 2, undefined],
  ]) {
    const field = { text: "old", stubborn: true };
    const { pages, run } = fixture(t, {
      pages: fieldPage(field),
      limits: quickClear,
      platform,
    });
    await run("snapshot");
    await run("type", { element: 2, text: "new", clear: true });
    const keys = mine(pages, "Input.dispatchKeyEvent").map((i) => i.params);
    const a = keys.filter((params) => params.key === "a");
    assert.equal(a.length, 2, platform);
    assert.deepEqual(
      [a[0].type, a[0].modifiers, a[0].commands?.[0]],
      ["rawKeyDown", modifiers, command],
      platform,
    );
    for (const params of keys) assert.equal("text" in params, false, platform);
  }
  // One that nothing empties: the answer says so and nothing is typed.
  const locked = { text: "old", stubborn: true, locked: true };
  const second = fixture(t, { pages: fieldPage(locked), limits: quickClear });
  await second.run("snapshot");
  const answer = await second.run("type", { element: 2, text: "new", clear: true });
  assert.deepEqual([answer.typed, answer.cleared], [0, false]);
  assert.match(answer.note, /still holds text/);
  assert.deepEqual(mine(second.pages, "Input.insertText"), []);
  // A field that did not take the focus gets no key at all: it would go elsewhere.
  const away = { text: "old", stubborn: true, kind: "unfocused" };
  const fourth = fixture(t, { pages: fieldPage(away), limits: quickClear });
  await fourth.run("snapshot");
  const unfocused = await fourth.run("type", { element: 2, text: "new", clear: true });
  assert.deepEqual([unfocused.typed, unfocused.cleared], [0, false]);
  assert.match(unfocused.note, /does not have the focus/);
  assert.deepEqual(keysOf(fourth.pages), []);
  assert.deepEqual(mine(fourth.pages, "Input.insertText"), []);
  // An editor has no value to set.
  const editor = { text: "old", stubborn: true, kind: "editor" };
  const third = fixture(t, { pages: fieldPage(editor), limits: quickClear });
  await third.run("snapshot");
  assert.equal(
    (await third.run("type", { element: 2, text: "new", clear: true })).cleared,
    false,
  );
  assert.equal(editor.text, "old");
});

test("key sends the editing command of the platform's shortcuts on macOS only", async (t) => {
  const mac = fixture(t, { platform: "darwin" });
  for (const [key, modifiers] of [
    ["a", ["Meta"]],
    ["z", ["Meta"]],
    ["z", ["Meta", "Shift"]],
    ["a", ["Control"]],
    ["a", []],
  ])
    await mac.run("key", { key, modifiers });
  assert.deepEqual(keysOf(mac.pages), ["a:selectAll", "z:undo", "z:redo", "a", "a"]);
  // Elsewhere Chromium's own key bindings act on Control+A: no command is named.
  const linux = fixture(t, { platform: "linux" });
  await linux.run("key", { key: "a", modifiers: ["Control"] });
  await linux.run("key", { key: "a", modifiers: ["Meta"] });
  assert.deepEqual(keysOf(linux.pages), ["a", "a"]);
  const [down] = mine(linux.pages, "Input.dispatchKeyEvent");
  assert.deepEqual([down.params.type, down.params.modifiers], ["rawKeyDown", 2]);
});

test("key refuses the clipboard shortcuts on every platform and sends nothing", async (t) => {
  // A visible browser shares its host's clipboard, which is the owner's.
  const refused = [
    ["c", ["Meta"]],
    ["x", ["Meta"]],
    ["v", ["Meta"]],
    ["V", ["Meta"]],
    ["C", ["Control"]],
    ["x", ["Control"]],
    ["v", ["Control"]],
    ["v", ["Meta", "Shift"]],
    ["V", ["Control", "Shift"]],
    ["v", ["Control", "Alt"]],
    ["c", ["Meta", "Control"]],
  ];
  for (const platform of ["darwin", "linux", "win32"]) {
    const { pages, run } = fixture(t, { platform });
    await run("tabs");
    for (const [key, modifiers] of refused)
      await assert.rejects(
        run("key", { key, modifiers }),
        (error) =>
          error.code === "BROWSER_INPUT_INVALID" &&
          /owner's clipboard/.test(error.detail) &&
          /browser_type/.test(error.detail),
        `${platform} ${modifiers.join("+")}+${key}`,
      );
    // Where Chromium's own bindings act, Shift+Delete cuts.
    const cut = run("key", { key: "Delete", modifiers: ["Shift"] });
    if (platform === "darwin") await cut;
    else await assert.rejects(cut, { code: "BROWSER_INPUT_INVALID" });
    // The keys themselves stay: c, x and v as characters, and with Alt or Shift alone.
    for (const [key, modifiers] of [
      ["c", []],
      ["V", ["Shift"]],
      ["x", ["Alt"]],
      ["Delete", []],
    ])
      await run("key", { key, modifiers });
    const sent = keysOf(pages);
    assert.deepEqual(sent, [
      ...(platform === "darwin" ? ["Delete"] : []),
      "c",
      "V",
      "x",
      "Delete",
    ]);
  }
  // Insert has no key name: Shift+Insert and Control+Insert cannot be pressed at all.
  const { run } = fixture(t);
  await assert.rejects(run("key", { key: "Insert", modifiers: ["Shift"] }), {
    code: "BROWSER_INPUT_INVALID",
  });
});

test("type with clear but no element is BROWSER_INPUT_INVALID", async (t) => {
  const { pages, run } = fixture(t);
  await run("tabs");
  await assert.rejects(run("type", { text: "x", clear: true }), (error) => {
    assert.equal(error.code, "BROWSER_INPUT_INVALID");
    assert.match(error.detail, /element/);
    return true;
  });
  assert.deepEqual(mine(pages, "Input.insertText"), []);
});

// A page whose upload button opens a hidden file input. The navigation guard holds
// the tab's page session `G1`, a frame session `G2` under it and the page session `G9`
// of another tab; `dialog.session` (G1 by default) reports the dialog, after
// `dialog.delayMs`.
function dialogPage(dialog) {
  let announced = false;
  return {
    override(message, state, child) {
      if (!announced) {
        announced = true;
        state.targets.push({ targetId: "T9", type: "page", url: "https://b.example/" });
        child.event("Target.attachedToTarget", {
          sessionId: "G1",
          targetInfo: { targetId: "T1", type: "page", url: "https://example.com/" },
        });
        child.event(
          "Target.attachedToTarget",
          { sessionId: "G2", targetInfo: { targetId: "F2", type: "iframe", url: "" } },
          "G1",
        );
        child.event("Target.attachedToTarget", {
          sessionId: "G9",
          targetInfo: { targetId: "T9", type: "page", url: "https://b.example/" },
        });
      }
      if (
        message.method === "Input.dispatchMouseEvent" &&
        message.params.type === "mouseReleased" &&
        dialog.mode
      ) {
        state.nodes[77] = {
          nodeName: "INPUT",
          attributes: ["type", "file", ...(dialog.folder ? ["webkitdirectory", ""] : [])],
        };
        const open = () =>
          child.event(
            "Page.fileChooserOpened",
            {
              frameId: "F2",
              mode: dialog.mode,
              ...(dialog.node !== false && { backendNodeId: 77 }),
            },
            dialog.session ?? "G1",
          );
        if (dialog.delayMs) setTimeout(open, dialog.delayMs);
        else open();
      }
      return undefined;
    },
  };
}
const quick = {
  ...ACTION_LIMITS,
  fileDialog: { uploadMs: 150, clickMs: 50, promptMs: 60, earlierMs: 5000 },
};

test("upload on a button answers the file dialog its click opens", async (t) => {
  const dialog = { mode: "selectMultiple" };
  const { pages, fake, work, run } = fixture(t, {
    pages: dialogPage(dialog),
    limits: quick,
  });
  fs.writeFileSync(path.join(work, "logo.png"), "png");
  fs.writeFileSync(path.join(work, "banner.png"), "png");
  await run("snapshot");
  // A path outside the folder is refused before anything is clicked.
  await assert.rejects(run("upload", { element: 5, paths: ["../x.png"] }), {
    code: "BROWSER_PATH_OUTSIDE",
  });
  assert.equal(mine(pages, "Input.dispatchMouseEvent").length, 0);

  const both = ["logo.png", "banner.png"];
  assert.deepEqual(await run("upload", { element: 5, paths: both }), {
    files: both,
    uploads: { running: 0, finished: 0, failed: 0 },
  });
  assert.deepEqual(pages.state.files, [
    { backendNodeId: 77, files: both.map((name) => path.join(work, name)) },
  ]);
  const set = () =>
    fake.launches[0].child.received.filter((m) => m.method === "DOM.setFileInputFiles");
  assert.equal(set().at(-1).sessionId, "G1");
  // The button was clicked at its centre.
  const released = mine(pages, "Input.dispatchMouseEvent").at(-1).params;
  assert.deepEqual([released.type, released.x, released.y], ["mouseReleased", 140, 215]);

  // A dialog of a frame of the tab is answered in that frame; a point works as well.
  dialog.session = "G2";
  assert.deepEqual(await run("upload", { x: 0.5, y: 0.25, paths: ["logo.png"] }), {
    files: ["logo.png"],
    uploads: { running: 0, finished: 0, failed: 0 },
  });
  assert.equal(set().at(-1).sessionId, "G2");
  await assert.rejects(run("upload", { x: 0.5, paths: ["logo.png"] }), {
    code: "BROWSER_INPUT_INVALID",
  });

  // A dialog for one file takes one file.
  dialog.session = "G1";
  dialog.mode = "selectSingle";
  await assert.rejects(run("upload", { element: 5, paths: both }), (error) => {
    assert.equal(error.code, "BROWSER_INPUT_INVALID");
    assert.match(error.detail, /one file only/);
    return true;
  });
  // A folder input (Chromium reports it as selectSingle), a save or folder dialog, and
  // one the page's script opened without a file input take none.
  const count = set().length;
  for (const [changed, detail] of [
    [{ folder: true }, /folder \(webkitdirectory\)/],
    [{ mode: "uploadFolder" }, /folder or a place to save/],
    [{ node: false }, /script/],
  ]) {
    Object.assign(dialog, { mode: "selectSingle", folder: false, node: true }, changed);
    await assert.rejects(run("upload", { element: 5, paths: ["logo.png"] }), (error) => {
      assert.equal(error.code, "BROWSER_NOT_FILE_INPUT");
      assert.match(error.detail, detail);
      return true;
    });
  }
  assert.equal(set().length, count);
});

test("upload answers no dialog of another tab, and none an earlier click may have opened", async (t) => {
  const dialog = { mode: null };
  const { pages, work, run } = fixture(t, { pages: dialogPage(dialog), limits: quick });
  fs.writeFileSync(path.join(work, "logo.png"), "png");
  await run("snapshot");
  // No dialog in the tab: refused, and this click counts as one that opened none.
  await assert.rejects(run("upload", { element: 5, paths: ["logo.png"] }), (error) => {
    assert.equal(error.code, "BROWSER_NOT_FILE_INPUT");
    assert.match(error.detail, /opened no file dialog/);
    return true;
  });
  // A dialog of another tab is not this click's.
  Object.assign(dialog, { mode: "selectSingle", session: "G9" });
  await assert.rejects(run("upload", { element: 5, paths: ["logo.png"] }), {
    code: "BROWSER_NOT_FILE_INPUT",
  });
  // A late dialog right after a click that opened none may be that click's.
  Object.assign(dialog, { session: "G1", delayMs: 100 });
  await assert.rejects(run("upload", { element: 5, paths: ["logo.png"] }), (error) => {
    assert.equal(error.code, "BROWSER_NOT_FILE_INPUT");
    assert.match(error.detail, /earlier click/);
    return true;
  });
  // A prompt dialog is the click's own.
  dialog.delayMs = 0;
  assert.deepEqual(await run("upload", { element: 5, paths: ["logo.png"] }), {
    files: ["logo.png"],
    uploads: { running: 0, finished: 0, failed: 0 },
  });
  assert.equal(pages.state.files.length, 1);
});

test("upload and wait report the requests with a body the tab sent since", async (t) => {
  // The page posts the file as soon as its input got it (guard session G1 of T1).
  let refuse = false;
  const sending = {
    override(message, state, child) {
      if (message.method === "DOM.setFileInputFiles" && refuse)
        return { error: { code: -32000, message: "Node is not a file input element" } };
      if (message.method === "DOM.setFileInputFiles")
        setImmediate(() =>
          child.event(
            "Network.requestWillBeSent",
            { requestId: "up1", type: "Fetch", request: { hasPostData: true } },
            "G1",
          ),
        );
      return undefined;
    },
  };
  const announced = dialogPage({});
  const { fake, work, run } = fixture(t, {
    pages: {
      override(message, state, child) {
        announced.override(message, state, child);
        return sending.override(message, state, child);
      },
    },
    limits: { ...quick, fileDialog: { ...quick.fileDialog, sendMs: 500 } },
  });
  fs.writeFileSync(path.join(work, "report.pdf"), "pdf");
  await run("snapshot");
  assert.equal("uploads" in (await run("wait", { timeoutMs: 100 })), false);
  // The answer waits a moment for the page to begin sending.
  assert.deepEqual(await run("upload", { element: 4, paths: ["report.pdf"] }), {
    files: ["report.pdf"],
    uploads: { running: 1, finished: 0, failed: 0 },
  });
  const child = fake.launches[0].child;
  child.event("Network.loadingFinished", { requestId: "up1" }, "G1");
  await new Promise((resolve) => setImmediate(resolve));
  const stored = { running: 0, finished: 1, failed: 0 };
  assert.deepEqual((await run("wait", { timeoutMs: 100 })).uploads, stored);
  // Files the page did not take start no new count: the earlier one stays.
  refuse = true;
  await assert.rejects(run("upload", { element: 4, paths: ["report.pdf"] }), {
    code: "BROWSER_NOT_FILE_INPUT",
  });
  assert.deepEqual((await run("wait", { timeoutMs: 100 })).uploads, stored);
});

test("a click that opens a file dialog says so", async (t) => {
  const dialog = { mode: "selectSingle" };
  const { run } = fixture(t, { pages: dialogPage(dialog), limits: quick });
  await run("snapshot");
  const opened = await run("click", { element: 5 });
  assert.equal(opened.clicked, 5);
  assert.match(opened.fileDialog, /browser_upload/);
  // One of another tab is not this click's.
  dialog.session = "G9";
  assert.deepEqual(await run("click", { element: 5 }), { clicked: 5 });
  dialog.mode = null;
  assert.deepEqual(await run("click", { element: 5 }), { clicked: 5 });
});

test("a folder file input named directly takes no files", async (t) => {
  const nodes = formNodes();
  nodes[5].attributes = ["type", "file", "webkitdirectory", ""];
  const { pages, work, run } = fixture(t, { pages: { nodes }, limits: quick });
  fs.writeFileSync(path.join(work, "a.txt"), "a");
  await run("snapshot");
  await assert.rejects(run("upload", { element: 4, paths: ["a.txt"] }), (error) => {
    assert.equal(error.code, "BROWSER_NOT_FILE_INPUT");
    assert.match(error.detail, /webkitdirectory/);
    return true;
  });
  assert.equal(pages.state.files.length, 0);
});
