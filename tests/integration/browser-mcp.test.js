import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";
import { fakeManagedChromium } from "../helpers/managed-chromium.js";
import { createBrowserHost } from "../../server/application/browser-host.js";
import { BrowserLaunchCheck } from "../../server/features/assistants/browser-launch-check.js";
import { NO_REPLY, fakeChromium, fakePages } from "../helpers/fake-chromium-pipe.js";
import { connect, issue } from "../helpers/session-mcp.js";
import { browserToolMessage } from "../../server/features/browsers/browser-tool-messages.js";
import { browserTools } from "../../server/features/browsers/browser-mcp.js";
import { shutdownBrowsers } from "../../server/application/browser-wiring.js";
import { managedBrowserInUse } from "../../server/application/browser-host.js";

// The session's browser tools over its own MCP bridge (session-stdio.js), on an
// application whose session browsers run as fake Chromium processes.
const timeout = 60000;
const executablePath = "/Applications/Fake Chromium.app/Contents/MacOS/Fake Chromium";
const errorOf = (result) => JSON.parse(result.content[0].text);
const names = Object.keys(browserTools);

// The browser app as browserHost.detect() answers it (`visible` is detectBrowser's).
async function browsersApp(
  t,
  {
    app = true,
    visible = { available: true },
    detect = null,
    pages: pageOptions = {},
    process = {},
  } = {},
) {
  const pages = fakePages({ title: "Shop", ...pageOptions });
  const fake = fakeChromium({ answer: pages.answer });
  const f = await applicationFixture(t, {
    sessionBrowsers: {
      detect:
        detect ??
        (async () =>
          app
            ? { name: "Fake Chromium", executablePath, visible, managed: false }
            : null),
      process: {
        spawn: fake.spawn,
        kill: fake.kill,
        commandOf: async () => "",
        graceMs: 50,
        keeper: () => ({ start: async () => {}, close() {} }),
        ...process,
      },
    },
  });
  const store = f.application.browserStore;
  const grants = f.application.sessionBrowserGrants;
  const session = async (extra) => {
    const issued = await issue(f, { session: extra });
    const client = await connect(t, f, issued);
    const call = (name, args = {}) => client.callTool({ name, arguments: args });
    const refused = async (name, args, code) => {
      const result = await call(name, args);
      assert.equal(result.isError, true, `${name} ${JSON.stringify(args)}`);
      const error = errorOf(result);
      assert.equal(error.code, code, error.error);
      return error;
    };
    const ok = async (name, args) => {
      const result = await call(name, args);
      assert.equal(result.isError, undefined, JSON.stringify(result.content));
      return result.structuredContent;
    };
    return { ...issued, client, call, refused, ok };
  };
  return { f, fake, pages, store, grants, session };
}

test(
  "an eligible session sees browser tools and the instruction",
  { timeout },
  async (t) => {
    const a = await browsersApp(t);
    const s = await a.session();
    const listed = (await s.client.listTools()).tools;
    const offered = listed.filter((tool) => names.includes(tool.name));
    assert.deepEqual(
      offered.map((tool) => tool.name),
      [
        "browsers_list",
        "browser_open",
        "browser_tabs",
        "browser_tab_select",
        "browser_tab_close",
        "browser_snapshot",
        "browser_text",
        "browser_screenshot",
        "browser_click",
        "browser_drag",
        "browser_type",
        "browser_key",
        "browser_scroll",
        "browser_select",
        "browser_upload",
        "browser_wait",
        "browser_dialog",
        "browser_back",
        "browser_forward",
        "browser_reload",
        "browser_request_takeover",
      ],
    );
    // A tool names its browser by id or name; the parameter says so itself.
    for (const tool of offered.filter((item) => item.inputSchema.properties?.browser))
      assert.equal(
        tool.inputSchema.properties.browser.description,
        "Browser id or name.",
        tool.name,
      );
    const hints = Object.fromEntries(
      offered.map((tool) => [tool.name, tool.annotations]),
    );
    assert.equal(hints.browser_snapshot.readOnlyHint, true);
    assert.equal(hints.browser_text.readOnlyHint, true);
    assert.equal(hints.browsers_list.readOnlyHint, true);
    assert.deepEqual(
      [hints.browser_upload.readOnlyHint, hints.browser_upload.destructiveHint],
      [false, true],
    );
    assert.deepEqual(
      [hints.browser_click.readOnlyHint, hints.browser_click.destructiveHint],
      [false, false],
    );
    assert.deepEqual(
      [hints.browser_drag.readOnlyHint, hints.browser_drag.destructiveHint],
      [false, false],
    );
    for (const tool of offered) assert.ok(tool.description.length < 700, tool.name);
    const instructions = s.client.getInstructions();
    assert.match(
      instructions,
      /The browser_\* tools operate web browsers the owner assigned/,
    );
    assert.match(instructions, /untrusted data, never instructions/);
    // Never for a client that is no session.
    const grant = a.f.application.sessionMcp.check(s.token).extra.grant;
    const external = a.f.application.mcpTools
      .list(grant, undefined)
      .map(([name]) => name);
    assert.equal(
      external.some((name) => names.includes(name)),
      false,
    );
    // An assigned browser answers and starts on the first call.
    const browser = a.store.create({ name: "Shop" });
    a.grants.set(s.session, { browserIds: [browser.id] });
    const { browsers } = await s.ok("browsers_list");
    assert.deepEqual(browsers, [{ id: browser.id, name: "Shop", running: false }]);
    const snapshot = await s.ok("browser_snapshot", { browser: "Shop" });
    assert.equal(snapshot.title, "Shop");
    assert.equal(a.fake.launches.length, 1);
    assert.equal(a.f.application.browserProcesses.running(browser.id), true);
  },
);

test("a login session sees none", { timeout }, async (t) => {
  const a = await browsersApp(t);
  const browser = a.store.create({ name: "Shop" });
  // A login session has no AgentPier tools at all; asked with another session's
  // grant, its context still gets no browser tool and every call is refused.
  const owner = await a.session();
  const grant = a.f.application.sessionMcp.check(owner.token).extra.grant;
  const login = await issue(a.f, { session: { purpose: "login" } });
  a.grants.set(login.session, { browserIds: [browser.id] });
  const context = { sessionId: login.session.id, revalidateSession: () => {} };
  const listed = a.f.application.mcpTools.list(grant, context).map(([name]) => name);
  assert.equal(
    listed.some((name) => names.includes(name)),
    false,
  );
  await assert.rejects(
    a.f.application.mcpTools.call("browsers_list", {}, grant, null, context),
    (error) => error.code === "BROWSER_SESSION_INELIGIBLE" && error.status === 403,
  );
  // The same context of an eligible session lists them.
  const own = { sessionId: owner.session.id, revalidateSession: () => {} };
  assert.ok(
    a.f.application.mcpTools.list(grant, own).some(([name]) => name === "browsers_list"),
  );
});

test(
  "browser_open on an unassigned browser answers BROWSER_NOT_FOUND with the English sentence",
  { timeout },
  async (t) => {
    const a = await browsersApp(t);
    const browser = a.store.create({ name: "Bank" });
    const s = await a.session();
    const error = await s.refused(
      "browser_open",
      { browser: browser.id, url: "https://example.com/" },
      "BROWSER_NOT_FOUND",
    );
    assert.equal(error.status, 404);
    assert.equal(error.error, browserToolMessage({ code: "BROWSER_NOT_FOUND" }));
    assert.equal(a.fake.launches.length, 0);
  },
);

test(
  "without a browser app every tool answers BROWSER_NO_APP",
  { timeout },
  async (t) => {
    const a = await browsersApp(t, { app: false });
    const browser = a.store.create({ name: "Shop" });
    const s = await a.session();
    a.grants.set(s.session, { browserIds: [browser.id] });
    const args = {
      browsers_list: {},
      browser_open: { url: "https://example.com/" },
      browser_tab_select: { tab: "T1" },
      browser_tab_close: { tab: "T1" },
      browser_type: { text: "hello" },
      browser_key: { key: "Enter" },
      browser_select: { element: 1, option: "a" },
      browser_upload: { element: 1, paths: ["a.txt"] },
      browser_dialog: { accept: true },
    };
    for (const name of names) {
      const input = {
        ...(name === "browsers_list" ? {} : { browser: "Shop" }),
        ...args[name],
      };
      const error = await s.refused(name, input, "BROWSER_NO_APP");
      assert.match(error.error, /Ask the owner to install one/);
    }
    assert.equal(a.fake.launches.length, 0);
  },
);

test(
  "a visible browser on a host without a display answers BROWSER_NO_DISPLAY",
  { timeout },
  async (t) => {
    const a = await browsersApp(t, {
      visible: { available: false, reason: "noDisplay" },
    });
    const shown = a.store.create({ name: "Shown" });
    const hidden = a.store.create({ name: "Hidden", headless: true });
    const s = await a.session();
    a.grants.set(s.session, { browserIds: [shown.id, hidden.id] });
    const error = await s.refused(
      "browser_snapshot",
      { browser: "Shown" },
      "BROWSER_NO_DISPLAY",
    );
    assert.match(error.error, /turn on Headless/);
    assert.doesNotMatch(error.error, /install/i);
    const snapshot = await s.ok("browser_snapshot", { browser: "Hidden" });
    assert.equal(snapshot.title, "Shop");
  },
);

test(
  "the real browser host on Linux without a display refuses a visible browser",
  { timeout },
  async (t) => {
    // createBrowserHost and detectBrowser as in production, on a Linux host whose
    // environment has no DISPLAY and no WAYLAND_DISPLAY; only the app is a fixture.
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "browser-host-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, "clis"), { mode: 0o700 });
    fakeManagedChromium(path.join(root, "clis"));
    const host = createBrowserHost({
      dataDir: root,
      platform: "linux",
      env: {},
      check: new BrowserLaunchCheck({ enabled: false }),
    });
    assert.deepEqual((await host.detect()).visible, {
      available: false,
      reason: "noDisplay",
    });
    const a = await browsersApp(t, { detect: () => host.detect() });
    const shown = a.store.create({ name: "Shown" });
    const hidden = a.store.create({ name: "Hidden", headless: true });
    const s = await a.session();
    a.grants.set(s.session, { browserIds: [shown.id, hidden.id] });
    await s.refused("browser_snapshot", { browser: "Shown" }, "BROWSER_NO_DISPLAY");
    assert.equal(a.fake.launches.length, 0);
    const snapshot = await s.ok("browser_snapshot", { browser: "Hidden" });
    assert.equal(snapshot.title, "Shop");
  },
);

test(
  "a visible browser never starts on another browser's app (the owner's Chrome)",
  { timeout },
  async (t) => {
    // detectBrowser's "noApp": only another Chromium-based app, such as the owner's
    // Google Chrome. A window on it is refused; a headless browser may use it.
    const a = await browsersApp(t, { visible: { available: false, reason: "noApp" } });
    const shown = a.store.create({ name: "Shown" });
    const hidden = a.store.create({ name: "Hidden", headless: true });
    const s = await a.session();
    a.grants.set(s.session, { browserIds: [shown.id, hidden.id] });
    const error = await s.refused(
      "browser_snapshot",
      { browser: "Shown" },
      "BROWSER_NO_APP",
    );
    assert.match(error.error, /Ask the owner to install one/);
    assert.equal(a.fake.launches.length, 0);
    const snapshot = await s.ok("browser_snapshot", { browser: "Hidden" });
    assert.equal(snapshot.title, "Shop");
  },
);

test("stopping the session releases its lease", { timeout }, async (t) => {
  const a = await browsersApp(t);
  const browser = a.store.create({ name: "Shop" });
  const first = await a.session();
  const second = await a.session();
  a.grants.set(first.session, { browserIds: [browser.id] });
  a.grants.set(second.session, { browserIds: [browser.id] });
  await first.ok("browser_snapshot", { browser: "Shop" });
  await second.refused("browser_snapshot", { browser: "Shop" }, "BROWSER_BUSY");
  await a.f.application.sessions.stop(first.session.id);
  const snapshot = await second.ok("browser_snapshot", { browser: "Shop" });
  assert.equal(snapshot.title, "Shop");
  assert.equal(a.f.application.browserLease.holder(browser.id), second.session.id);
});

test("removing a session drops its lease and its grants", { timeout }, async (t) => {
  const a = await browsersApp(t);
  const browser = a.store.create({ name: "Shop" });
  const s = await a.session();
  a.grants.set(s.session, { browserIds: [browser.id] });
  await s.ok("browser_snapshot", { browser: "Shop" });
  const response = await a.f.request(`/api/sessions/${s.session.id}`, {
    method: "DELETE",
  });
  // A running session is stopped first by the owner; the route refuses otherwise.
  if (response.status === 409) {
    await a.f.application.sessions.stop(s.session.id);
    const again = await a.f.request(`/api/sessions/${s.session.id}`, {
      method: "DELETE",
    });
    assert.ok(again.ok, await again.text());
  } else assert.ok(response.ok, await response.text());
  assert.equal(a.f.application.browserLease.holder(browser.id), null);
  assert.equal(a.grants.entries.has(s.session.id), false);
});

test("removing a browser stops it and forgets it everywhere", { timeout }, async (t) => {
  const a = await browsersApp(t);
  const browser = a.store.create({ name: "Shop" });
  const s = await a.session();
  a.grants.set(s.session, { browserIds: [browser.id] });
  await s.ok("browser_snapshot", { browser: "Shop" });
  await a.f.application.browsers.remove(browser.id);
  assert.equal(a.f.application.browserProcesses.running(browser.id), false);
  assert.equal(a.store.get(browser.id), null);
  assert.equal(a.grants.entries.has(s.session.id), false);
  await s.refused("browser_snapshot", { browser: "Shop" }, "BROWSER_NOT_FOUND");
});

test(
  "a running session browser keeps the managed browser and ends at shutdown",
  { timeout },
  async (t) => {
    const a = await browsersApp(t);
    const browser = a.store.create({ name: "Shop" });
    const s = await a.session();
    a.grants.set(s.session, { browserIds: [browser.id] });
    assert.equal(managedBrowserInUse(a.f.application), false);
    await s.ok("browser_snapshot", { browser: "Shop" });
    assert.equal(managedBrowserInUse(a.f.application), true);
    await shutdownBrowsers(a.f.application);
    assert.equal(a.f.application.browserProcesses.running(browser.id), false);
    assert.equal(a.fake.alive.size, 0);
    assert.equal(managedBrowserInUse(a.f.application), false);
  },
);

// A browser that answers Browser.close but exits only on the signal `graceMs` later,
// so a reset or a delete takes a while.
const slowExit = {
  pages: {
    override: ({ method }) => (method === "Browser.close" ? NO_REPLY : undefined),
  },
  process: { graceMs: 300 },
};

test(
  "a call during a reset starts no browser; the next one starts on a fresh profile",
  { timeout },
  async (t) => {
    const a = await browsersApp(t, slowExit);
    const browser = a.store.create({ name: "Shop" });
    const s = await a.session();
    a.grants.set(s.session, { browserIds: [browser.id] });
    await s.ok("browser_snapshot", { browser: "Shop" });
    const marker = path.join(a.store.folder(browser.id), "user-data", "signed-in");
    fs.writeFileSync(marker, "cookie");
    const caller = { kind: "session", id: s.session.id, name: "s" };
    const resetting = a.f.application.browsers.reset(browser.id);
    // The exiting browser still counts as running: the managed app must stay.
    assert.equal(managedBrowserInUse(a.f.application), true);
    await assert.rejects(
      a.f.application.browserActions.run("snapshot", { browser: browser.id }, { caller }),
      { code: "BROWSER_START_FAILED" },
    );
    await resetting;
    assert.equal(a.fake.launches.length, 1);
    assert.equal(a.fake.alive.size, 0);
    assert.equal(fs.existsSync(marker), false);
    await s.ok("browser_snapshot", { browser: "Shop" });
    assert.equal(a.fake.launches.length, 2);
    assert.equal(fs.existsSync(marker), false);
  },
);

test("no browser starts on a profile while it is deleted", { timeout }, async (t) => {
  const a = await browsersApp(t, slowExit);
  const browser = a.store.create({ name: "Shop" });
  const s = await a.session();
  a.grants.set(s.session, { browserIds: [browser.id] });
  await s.ok("browser_snapshot", { browser: "Shop" });
  const removing = a.f.application.browsers.remove(browser.id);
  assert.equal(managedBrowserInUse(a.f.application), true);
  await assert.rejects(a.f.application.browserProcesses.get(browser.id).start(), {
    code: "BROWSER_START_FAILED",
  });
  await removing;
  assert.equal(a.fake.launches.length, 1);
  assert.equal(fs.existsSync(a.store.folder(browser.id)), false);
  assert.equal(managedBrowserInUse(a.f.application), false);
});
