import fs from "node:fs";
import path from "node:path";
import { keyEvent, toViewport } from "../assistants/browser-input.js";
import { locate } from "../devices/host-area.js";
import { SNAPSHOT_LIMITS, snapshotOf } from "./browser-snapshot.js";
import { MODIFIERS, SCREENSHOT_LIMITS, WAIT_LIMITS } from "./browser-tool-schemas.js";
import { centreOf, onNode, poll, refusal, viewportOf } from "./browser-page.js";

/*
 * The actions on the page of a session browser's current tab: snapshot, screenshot,
 * click, type, key, scroll, select, upload and wait. Each is `(input, call)` with the
 * input checked against its schema (browser-tool-schemas.js) and `call` from
 * BrowserActions#run: `page()` (the current tab's session), `element(n)` (the tab and
 * node of number `n` of the caller's last snapshot), `remember(tab, targets)`,
 * `area()`, `protectedRoots`, `limits` and `signal`.
 *
 * Typing goes in as text (`Input.insertText`), whatever field it is, password fields
 * included. Files to upload are handed to Chromium by their real path inside the
 * session's working folder; nothing is copied and no size is checked.
 */
const ENTER = { key: "Enter", code: "Enter", text: "", modifiers: 0 };

async function press(page, command) {
  await page.send("Input.dispatchKeyEvent", keyEvent({ ...command, action: "down" }));
  await page.send("Input.dispatchKeyEvent", keyEvent({ ...command, action: "up" }));
}

async function clickAt(page, { x, y }) {
  const base = { x, y, modifiers: 0 };
  await page.send("Input.dispatchMouseEvent", { ...base, type: "mouseMoved" });
  for (const type of ["mousePressed", "mouseReleased"])
    await page.send("Input.dispatchMouseEvent", {
      ...base,
      type,
      button: "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount: 1,
    });
}

// Runs `fn` (its source) on node `backendNodeId` with `args`; resolves its value.
async function onElement(page, backendNodeId, fn, args = []) {
  const { object } = await onNode(page, "DOM.resolveNode", { backendNodeId });
  if (!object?.objectId) throw refusal("BROWSER_ELEMENT_STALE");
  try {
    const { result, exceptionDetails } = await page.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: fn,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
    });
    if (exceptionDetails) throw refusal("BROWSER_CDP_FAILED");
    return result?.value;
  } finally {
    page.send("Runtime.releaseObject", { objectId: object.objectId }).catch(() => {});
  }
}

const CLEAR = `function () {
  if ("value" in this) {
    this.value = "";
    this.dispatchEvent(new Event("input", { bubbles: true }));
  } else if (this.isContentEditable) this.textContent = "";
}`;
const CHOOSE = `function (wanted) {
  if (!(this instanceof HTMLSelectElement)) return { ok: false, reason: "select" };
  const options = [...this.options];
  const trimmed = wanted.trim();
  const option =
    options.find((o) => o.value === wanted) ||
    options.find((o) => o.label.trim() === trimmed || o.text.trim() === trimmed);
  if (!option) return { ok: false, reason: "option" };
  this.value = option.value;
  option.selected = true;
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true };
}`;

// Marks the password fields among `nodes` (their DOM type tells; the tree does not).
async function markPasswords(page, nodes, limit) {
  const boxes = nodes
    .filter(
      (node) =>
        !node.ignored &&
        node.role?.value === "textbox" &&
        Number.isInteger(node.backendDOMNodeId),
    )
    .slice(0, limit);
  await Promise.all(
    boxes.map(async (node) => {
      const described = await page
        .send("DOM.describeNode", { backendNodeId: node.backendDOMNodeId })
        .catch(() => null);
      const attributes = described?.node?.attributes ?? [];
      for (let at = 0; at + 1 < attributes.length; at += 2)
        if (
          String(attributes[at]).toLowerCase() === "type" &&
          String(attributes[at + 1]).toLowerCase() === "password"
        )
          node.properties = [
            ...(Array.isArray(node.properties) ? node.properties : []),
            { name: "password", value: { type: "boolean", value: true } },
          ];
    }),
  );
}

// The real path of `requested` inside the caller's area, for Chromium to read.
function hostFile(area, requested, protectedRoots) {
  if (!area?.path) throw refusal("BROWSER_PATH_OUTSIDE");
  const relative = path.relative(area.path, path.resolve(area.path, requested));
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    throw refusal("BROWSER_PATH_OUTSIDE");
  let place;
  try {
    place = locate(area, requested, { protectedRoots });
  } catch (error) {
    if (error?.code === "DEVICE_FILE_NOT_FOUND") throw refusal("BROWSER_FILE_NOT_FOUND");
    throw refusal("BROWSER_PATH_OUTSIDE", {
      ...(typeof error?.detail === "string" && { detail: error.detail }),
    });
  }
  const file = path.join(place.root, place.folder, place.name);
  let info;
  try {
    info = fs.statSync(file);
  } catch {
    throw refusal("BROWSER_FILE_NOT_FOUND");
  }
  if (!info.isFile()) throw refusal("BROWSER_FILE_NOT_FOUND");
  // A second name may be a hard link to a file outside the folder.
  if (info.nlink !== 1) throw refusal("BROWSER_PATH_OUTSIDE");
  return { file, shown: place.folder ? `${place.folder}/${place.name}` : place.name };
}

const isFileInput = (node) => {
  const attributes = node?.attributes ?? [];
  if (String(node?.nodeName).toUpperCase() !== "INPUT") return false;
  for (let at = 0; at + 1 < attributes.length; at += 2)
    if (String(attributes[at]).toLowerCase() === "type")
      return String(attributes[at + 1]).toLowerCase() === "file";
  return false;
};

async function screenshot(page, limits) {
  const { metrics } = await viewportOf(page);
  const visual = metrics?.cssVisualViewport ?? {};
  const width = visual.clientWidth,
    height = visual.clientHeight;
  if (!(width > 0) || !(height > 0)) throw refusal("BROWSER_CDP_FAILED");
  const ratio = metrics?.visualViewport?.clientWidth / width;
  const density = Number.isFinite(ratio) && ratio >= 1 ? Math.min(ratio, 4) : 1;
  const scale = Math.min(1, limits.pixels / (Math.max(width, height) * density));
  for (const quality of [80, 60, 40, 25]) {
    const { data } = await page.send("Page.captureScreenshot", {
      format: "jpeg",
      quality,
      captureBeyondViewport: false,
      clip: { x: visual.pageX ?? 0, y: visual.pageY ?? 0, width, height, scale },
    });
    const image = Buffer.from(String(data ?? ""), "base64");
    if (image.length && image.length <= limits.bytes)
      return {
        image,
        mimeType: "image/jpeg",
        width: Math.round(width * scale * density),
        height: Math.round(height * scale * density),
      };
  }
  throw refusal("BROWSER_CDP_FAILED");
}

export const pageActions = Object.freeze({
  async snapshot(input, call) {
    const tab = await call.tab();
    const page = await call.page(tab);
    const { nodes } = await page.send("Accessibility.getFullAXTree");
    const list = Array.isArray(nodes) ? nodes : [];
    const limits = call.limits.snapshot ?? SNAPSHOT_LIMITS;
    await markPasswords(page, list, limits.entries * 2);
    const { targets, ...snapshot } = snapshotOf(list, limits, {
      url: tab.url,
      ...(tab.title && { title: tab.title }),
    });
    call.remember(tab.targetId, targets);
    return { tab: tab.targetId, ...snapshot };
  },

  async screenshot(input, call) {
    const page = await call.page(await call.tab());
    return screenshot(page, call.limits.screenshot ?? SCREENSHOT_LIMITS);
  },

  async click(input, call) {
    if (input.element !== undefined) {
      const { page, backendNodeId } = await call.element(input.element);
      await clickAt(page, await centreOf(page, backendNodeId));
      return { clicked: input.element };
    }
    if (input.x === undefined || input.y === undefined)
      throw refusal("BROWSER_INPUT_INVALID", {
        detail: "Name an element number, or both x and y.",
      });
    const page = await call.page(await call.tab());
    const point = toViewport(input, await viewportOf(page));
    if (!point) throw refusal("BROWSER_CDP_FAILED");
    await clickAt(page, point);
    return { clicked: point };
  },

  async type(input, call) {
    if (input.clear && input.element === undefined)
      throw refusal("BROWSER_INPUT_INVALID", {
        detail: "clear needs an element number: name the field to empty.",
      });
    let page;
    if (input.element !== undefined) {
      const found = await call.element(input.element);
      page = found.page;
      await onNode(page, "DOM.focus", { backendNodeId: found.backendNodeId });
      if (input.clear) await onElement(page, found.backendNodeId, CLEAR);
    } else page = await call.page(await call.tab());
    await page.send("Input.insertText", { text: input.text });
    if (input.submit) await press(page, ENTER);
    return { typed: input.text.length };
  },

  async key(input, call) {
    const page = await call.page(await call.tab());
    const key = input.key === "Space" ? " " : input.key;
    const modifiers = (input.modifiers ?? []).reduce(
      (sum, name) => sum | MODIFIERS[name],
      0,
    );
    const code =
      input.key === "Space"
        ? "Space"
        : /^[a-z]$/i.test(key)
          ? `Key${key.toUpperCase()}`
          : /^[0-9]$/.test(key)
            ? `Digit${key}`
            : key.length > 1
              ? key
              : "";
    await press(page, { key, code, text: "", modifiers });
    return { pressed: input.key };
  },

  async scroll(input, call) {
    if (!input.direction && input.element === undefined)
      throw refusal("BROWSER_INPUT_INVALID", {
        detail: "Name a direction, an element number, or both.",
      });
    let page, point;
    if (input.element !== undefined) {
      const found = await call.element(input.element);
      page = found.page;
      await onNode(page, "DOM.scrollIntoViewIfNeeded", {
        backendNodeId: found.backendNodeId,
      });
      if (!input.direction) return { scrolled: input.element };
      point = await centreOf(page, found.backendNodeId);
    } else page = await call.page(await call.tab());
    const { cssWidth, cssHeight } = await viewportOf(page);
    if (!(cssWidth > 0) || !(cssHeight > 0)) throw refusal("BROWSER_CDP_FAILED");
    point ??= { x: Math.round(cssWidth / 2), y: Math.round(cssHeight / 2) };
    const step = { x: Math.round(cssWidth * 0.8), y: Math.round(cssHeight * 0.8) };
    const delta = {
      up: [0, -step.y],
      down: [0, step.y],
      left: [-step.x, 0],
      right: [step.x, 0],
    }[input.direction];
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      ...point,
      deltaX: delta[0],
      deltaY: delta[1],
      modifiers: 0,
    });
    return { scrolled: input.direction };
  },

  async select(input, call) {
    const { page, backendNodeId } = await call.element(input.element);
    const answer = await onElement(page, backendNodeId, CHOOSE, [input.option]);
    if (answer?.ok) return { selected: input.option };
    throw refusal("BROWSER_INPUT_INVALID", {
      detail:
        answer?.reason === "option"
          ? "The list has no option with that value or label. Take a snapshot to see them."
          : "That element is not a list to choose from (a select). Click it and then the option instead.",
    });
  },

  async upload(input, call) {
    const area = await call.area();
    const files = input.paths.map((requested) =>
      hostFile(area, requested, call.protectedRoots),
    );
    const { page, backendNodeId } = await call.element(input.element);
    const { node } = await onNode(page, "DOM.describeNode", { backendNodeId });
    if (!isFileInput(node)) throw refusal("BROWSER_NOT_FILE_INPUT");
    await onNode(page, "DOM.setFileInputFiles", {
      files: files.map((entry) => entry.file),
      backendNodeId,
    }).catch((error) => {
      throw error?.code === "BROWSER_ELEMENT_STALE"
        ? error
        : refusal("BROWSER_NOT_FILE_INPUT");
    });
    return { files: files.map((entry) => entry.shown) };
  },

  async wait(input, call) {
    const page = await call.page(await call.tab());
    const timeoutMs = input.timeoutMs ?? WAIT_LIMITS.defaultMs;
    const expression = input.text
      ? `document.body ? document.body.innerText.includes(${JSON.stringify(input.text)}) : false`
      : 'document.readyState === "complete"';
    const found = await poll(page, expression, { timeoutMs, signal: call.signal });
    return { found };
  },
});
