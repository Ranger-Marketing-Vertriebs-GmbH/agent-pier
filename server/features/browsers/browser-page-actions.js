import fs from "node:fs";
import path from "node:path";
import { keyEvent, toViewport } from "../assistants/browser-input.js";
import { locate } from "../devices/host-area.js";
import { SNAPSHOT_LIMITS, snapshotOf } from "./browser-snapshot.js";
import { MODIFIERS, SCREENSHOT_LIMITS, WAIT_LIMITS } from "./browser-tool-schemas.js";
import { centreOf, nodeGone, onNode, poll, refusal, viewportOf } from "./browser-page.js";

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
 *
 * File dialogs never open natively: the navigation guard intercepts them on every page
 * and frame (browser-process.js). `upload` on a file input sets the files on it
 * directly; on anything else (the button or label that opens a page's hidden file
 * input, or a point by x and y, also inside a frame) it clicks and answers the file
 * dialog that click opens in the same tab, within `limits.fileDialog.uploadMs`. A
 * `click` that opens a file dialog says so in its result; the dialog itself is dropped.
 *
 * A page may open a dialog late, from a timer of an earlier click. A dialog that
 * arrives later than `promptMs` after the upload's own click, while a click in the same
 * tab that opened no dialog lies less than `earlierMs` back, may be that click's: it is
 * refused rather than given files meant for another input. A folder input
 * (`webkitdirectory`) takes no files from here and is refused too.
 */
/** How long `upload` and `click` wait for a file dialog, and when one is ambiguous. */
export const FILE_DIALOG_LIMITS = Object.freeze({
  uploadMs: 5000,
  clickMs: 50,
  promptMs: 300,
  earlierMs: 5000,
});
const DIALOG_MODES = new Set(["selectSingle", "selectMultiple"]);
const notFileInput = (detail) => refusal("BROWSER_NOT_FILE_INPUT", { detail });
const FOLDER_INPUT =
  "That file input asks for a folder (webkitdirectory); folders cannot be uploaded.";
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

// How many text fields of a page are asked for their type, at most.
const MARKED_PASSWORDS = 2000;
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

const attributeOf = (node, name) => {
  const attributes = node?.attributes ?? [];
  for (let at = 0; at + 1 < attributes.length; at += 2)
    if (String(attributes[at]).toLowerCase() === name) return String(attributes[at + 1]);
  return undefined;
};
const isFileInput = (node) =>
  String(node?.nodeName).toUpperCase() === "INPUT" &&
  attributeOf(node, "type")?.toLowerCase() === "file";
const isFolderInput = (node) => attributeOf(node, "webkitdirectory") !== undefined;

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

// The page and viewport point of an element number or of x and y (both, as fractions).
export async function target(input, call) {
  if (input.element !== undefined) {
    const { page, backendNodeId } = await call.element(input.element);
    return {
      page,
      backendNodeId,
      point: await centreOf(page, backendNodeId),
      label: input.element,
    };
  }
  if (input.x === undefined || input.y === undefined)
    throw refusal("BROWSER_INPUT_INVALID", {
      detail: "Name an element number, or both x and y.",
    });
  const page = await call.page(await call.tab());
  const point = toViewport(input, await viewportOf(page));
  if (!point) throw refusal("BROWSER_CDP_FAILED");
  return { page, point, label: point };
}

// Sets `files` on the file input `backendNodeId` through `send` (a page's or frame's).
async function setFiles(send, backendNodeId, files) {
  try {
    await send("DOM.setFileInputFiles", { files, backendNodeId });
  } catch (error) {
    if (nodeGone(error)) throw refusal("BROWSER_ELEMENT_STALE");
    // Chromium refused the node as no file input; anything else is passed on.
    if (/not a file input/i.test(String(error?.cdp?.message ?? "")))
      throw notFileInput("Chromium did not take that element as a file input.");
    throw error;
  }
}

export const pageActions = Object.freeze({
  async snapshot(input, call) {
    // One area alone: the element of that number and what it contains, in its tab.
    const within = input.element === undefined ? null : await call.element(input.element);
    const tabs = within ? await call.tabs().tabs() : [];
    const tab = within
      ? (tabs.find((entry) => entry.targetId === within.page.targetId) ?? {
          targetId: within.page.targetId,
        })
      : await call.tab();
    const page = within ? within.page : await call.page(tab);
    const { nodes } = await page.send("Accessibility.getFullAXTree");
    const list = Array.isArray(nodes) ? nodes : [];
    const limits = call.limits.snapshot ?? SNAPSHOT_LIMITS;
    await markPasswords(page, list, MARKED_PASSWORDS);
    const listed = snapshotOf(
      list,
      limits,
      { url: tab.url, ...(tab.title && { title: tab.title }) },
      { offset: input.offset, ...(within && { within: within.backendNodeId }) },
    );
    // The page no longer has that element.
    if (!listed) throw refusal("BROWSER_ELEMENT_STALE");
    const { targets, ...snapshot } = listed;
    call.remember(tab.targetId, targets);
    return { tab: tab.targetId, ...snapshot };
  },

  async screenshot(input, call) {
    const page = await call.page(await call.tab());
    return screenshot(page, call.limits.screenshot ?? SCREENSHOT_LIMITS);
  },

  async click(input, call) {
    const { page, point, label } = await target(input, call);
    const dialogs = call.fileDialogs(page.targetId);
    try {
      const at = Date.now();
      await clickAt(page, point);
      const limits = call.limits.fileDialog ?? FILE_DIALOG_LIMITS;
      const dialog = await dialogs.opened(limits.clickMs, call.signal);
      if (!dialog) call.quietClick(page.targetId, at);
      return {
        clicked: label,
        ...(dialog && {
          fileDialog:
            "This click opened a file dialog; it was not shown and nothing was chosen. To pick files, call browser_upload with this same element (or x and y) and the paths.",
        }),
      };
    } finally {
      dialogs.stop();
    }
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
    const paths = files.map((entry) => entry.file);
    const answer = { files: files.map((entry) => entry.shown) };
    if (input.element !== undefined) {
      const { page, backendNodeId } = await call.element(input.element);
      const { node } = await onNode(page, "DOM.describeNode", { backendNodeId });
      if (isFileInput(node)) {
        if (isFolderInput(node)) throw notFileInput(FOLDER_INPUT);
        await setFiles(page.send, backendNodeId, paths);
        return answer;
      }
    }
    // Not a file input: click it and answer the file dialog the click opens.
    const { page, point } = await target(input, call);
    const limits = call.limits.fileDialog ?? FILE_DIALOG_LIMITS;
    const earlier = call.lastQuietClick(page.targetId);
    const dialogs = call.fileDialogs(page.targetId);
    let dialog, at;
    try {
      at = Date.now();
      await clickAt(page, point);
      dialog = await dialogs.opened(limits.uploadMs, call.signal);
    } finally {
      dialogs.stop();
    }
    if (call.signal?.aborted) throw refusal("BROWSER_CALL_CANCELLED");
    if (!dialog) {
      call.quietClick(page.targetId, at);
      throw notFileInput(
        "That element is not a file input, and clicking it opened no file dialog within 5 seconds (the click itself went through). Take a new snapshot and name the button or link that opens the page's file dialog, or the file field itself; for a button inside a frame, use x and y from a screenshot.",
      );
    }
    if (dialog.at - at > limits.promptMs && at - earlier < limits.earlierMs)
      throw notFileInput(
        "A file dialog opened only some time after this click, and an earlier click on this page may have opened it; it was not given the files. Wait 5 seconds and try again.",
      );
    if (!DIALOG_MODES.has(dialog.mode))
      throw notFileInput(
        "The click opened a dialog that asks for a folder or a place to save, not for files to upload.",
      );
    // A dialog from the page's script (showOpenFilePicker) has no file input to set.
    if (!Number.isInteger(dialog.backendNodeId))
      throw notFileInput(
        "The click opened a file picker of the page's script, not of a file input; it cannot be given files.",
      );
    const send = (method, params) => call.pipe.send(method, params, dialog.sessionId);
    const { node } = await send("DOM.describeNode", {
      backendNodeId: dialog.backendNodeId,
    });
    if (isFolderInput(node)) throw notFileInput(FOLDER_INPUT);
    if (dialog.mode === "selectSingle" && paths.length > 1)
      throw refusal("BROWSER_INPUT_INVALID", {
        detail: "The file dialog this click opened takes one file only. Upload one file.",
      });
    await setFiles(send, dialog.backendNodeId, paths);
    return answer;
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
