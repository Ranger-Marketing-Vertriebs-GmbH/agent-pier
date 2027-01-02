import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { reportBrowserExits } from "./session-test-browser.js";
import { areaOf } from "../../server/features/devices/host-area.js";
import { BrowserActions } from "../../server/features/browsers/browser-actions.js";
import { BrowserLease } from "../../server/features/browsers/browser-lease.js";
import { BrowserProcess } from "../../server/features/browsers/browser-process.js";
import { BrowserStore } from "../../server/features/browsers/browser-store.js";

/*
 * One real session browser on local fixture pages, for the real-Chromium tests of the
 * browser tools: a loopback server that answers `routes`, a browser of its own in a
 * temporary data folder, and `run(action, input)` as session "s1" calls the actions.
 *
 * `routes`: `{ "/path": html | (request, response, base) => void }`; a string is
 * answered as an HTML document. `files`: `{ "name": content }` written into the
 * session's working folder. Everything is removed when the test ends.
 */
const temp = (t, prefix) => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  // Runs before the browser's stop (hooks run first to last): a profile Chromium still
  // writes to may not be empty yet, and a throw here would skip that stop.
  t.after(() => {
    try {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Left in the temporary folder.
    }
  });
  return folder;
};

export async function sessionBrowserPages(
  t,
  { browser, routes = {}, files = {}, ...options },
) {
  const sockets = new Set();
  const server = http.createServer((request, response) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    const route = routes[new URL(request.url, base).pathname];
    if (typeof route === "function") return route(request, response, base);
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.statusCode = route === undefined ? 404 : 200;
    response.end(route ?? "");
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  // A page may hold a request open (a stream, a slow upload): end those too.
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const dataDir = temp(t, "session-browser-data-");
  const work = temp(t, "session-browser-work-");
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(work, name)), { recursive: true });
    fs.writeFileSync(path.join(work, name), content);
  }
  const store = new BrowserStore({ dataDir });
  const entry = store.create({ name: "Test", headless: true, allowPrivateNetwork: true });
  const process = reportBrowserExits(
    new BrowserProcess({
      directory: store.folder(entry.id),
      settings: async () => ({
        executablePath: browser.executablePath,
        headless: true,
        allowPrivateNetwork: true,
      }),
    }),
    t.name,
  );
  t.after(() => process.stop());
  const actions = new BrowserActions({
    store,
    grants: { effectiveFor: async (id) => (id === "s1" ? [entry.id] : []) },
    lease: new BrowserLease(),
    processes: () => process,
    ...options,
  });
  const area = areaOf(work);
  const run = (action, input = {}) =>
    actions.run(
      action,
      { browser: entry.id, ...input },
      { caller: { kind: "session", id: "s1", name: "s1" }, area: () => area },
    );
  return { base, run, actions, process, store, entry, work };
}

/** The number of the first line of `snapshot` that matches `pattern`. */
export function numberOf(snapshot, pattern) {
  const found = snapshot.elements.split("\n").find((line) => pattern.test(line));
  assert.ok(found, `${pattern} in\n${snapshot.elements}`);
  return Number(found.split(" ")[0]);
}
