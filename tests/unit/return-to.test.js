import test from "node:test";
import assert from "node:assert/strict";
import {
  crossLinkRoute,
  readRoute,
  returnRoute,
  routePath,
} from "../../web/app/routes.js";
import { appPathParts, withoutReturnParam } from "../../web/app/return-to.js";

const read = (path) => readRoute(new URL(path, "http://localhost"));
const withReturn = (path, returnTo) =>
  `${path}${path.includes("?") ? "&" : "?"}${new URLSearchParams({ returnTo })}`;
const telegram = {
  view: "agents",
  assistantId: "home",
  agentSettings: true,
  agentTab: "telegram",
};

test("a cross-link from agent settings carries the exact origin tab", () => {
  const target = crossLinkRoute(
    { view: "accounts", section: "services", item: "speech" },
    telegram,
  );
  // The old Telegram tab is the Channels tab; Accounts › Dienste is in Zugänge.
  assert.equal(target.returnTo, "/agents/home/settings?tab=channels");
  const path = routePath(target);
  assert.equal(
    path,
    "/connections?section=services&item=speech&returnTo=%2Fagents%2Fhome%2Fsettings%3Ftab%3Dchannels",
  );
  const reloaded = read(path);
  assert.deepEqual(reloaded, target);
  assert.equal(reloaded.view, "connections");
  assert.equal(routePath(reloaded), path);
  assert.deepEqual(returnRoute(reloaded), {
    view: "agents",
    assistantId: "home",
    agentSettings: true,
    agentTab: "channels",
  });
});

test("settings subpages keep returnTo through a reload", () => {
  const target = crossLinkRoute(
    { view: "settings", settingsSection: "assistants" },
    { view: "agents", assistantId: "home", agentSettings: true },
  );
  const reloaded = read(routePath(target));
  // The agent service settings are the agents hub's Runtime tab.
  assert.equal(reloaded.agentsTab, "runtime");
  assert.equal(reloaded.returnTo, "/agents/home/settings");
  assert.equal(routePath(returnRoute(reloaded)), "/agents/home/settings");
});

test("links inside one area, to other views or without an origin stay plain", () => {
  const accounts = { view: "accounts", section: "models" };
  assert.equal(crossLinkRoute(accounts, null), accounts);
  assert.equal(crossLinkRoute(accounts, { view: "accounts" }), accounts);
  const chat = { view: "agents", assistantId: "home", conversationId: "c1" };
  assert.equal(crossLinkRoute(chat, { view: "settings" }), chat);
  // A session is no origin a cross-link returns to.
  assert.equal(
    crossLinkRoute(accounts, { view: "workspace", sessionId: "s1", mode: "terminal" }),
    accounts,
  );
  assert.equal(read("/accounts?section=models").returnTo, undefined);
  // Zugänge is one page: a link from model access to SSH stays plain.
  const ssh = { view: "connections", section: "ssh" };
  assert.equal(crossLinkRoute(ssh, accounts), ssh);
  assert.equal(crossLinkRoute(ssh, { view: "connections", section: "models" }), ssh);
  // An agent's own pages never carry returnTo, but its Runtime tab does.
  const agent = { view: "agents", assistantId: "home", agentSettings: true };
  assert.equal(crossLinkRoute(agent, accounts), agent);
  assert.equal(
    crossLinkRoute({ view: "agents", agentsTab: "runtime" }, agent).returnTo,
    "/agents/home/settings",
  );
  assert.equal(
    routePath({ view: "agents", agentsTab: "teams", returnTo: "/settings" }),
    "/agents?tab=teams",
  );
  assert.equal(routePath({ view: "agents", returnTo: "/settings" }), "/agents");
});

test("malicious or foreign returnTo values are dropped", () => {
  for (const value of [
    "https://evil.example/agents/home/settings",
    "//evil.example/agents/home/settings",
    "/\\evil.example",
    "\\\\evil.example",
    "javascript:alert(1)",
    "JavaScript:alert(1)//",
    "data:text/html,<script>alert(1)</script>",
    "agents/home/settings",
    "/agents/home/settings\n",
    "/agents/home%0a/settings",
    "/agents/../settings",
    "/api/state",
    "/sessions/s1/terminal",
    "/artifacts",
    "/nowhere",
    "",
    `/settings?x=${"a".repeat(3000)}`,
  ]) {
    const route = read(withReturn("/accounts", value));
    assert.equal(route.returnTo, undefined, value);
    assert.equal(returnRoute({ returnTo: value }), null, value);
    assert.equal(routePath(route), "/connections", value);
  }
});

test("returnTo is rebuilt from the parsed origin, never echoed", () => {
  const route = read(
    withReturn("/settings/assistants", "/agents/home/settings?tab=work&evil=<x>#frag"),
  );
  assert.equal(route.returnTo, "/agents/home/settings?tab=overview");
});

test("chained cross-links keep the first origin, one level deep", () => {
  const agent = {
    view: "agents",
    assistantId: "home",
    agentSettings: true,
    agentTab: "channels",
  };
  const speech = crossLinkRoute(
    { view: "accounts", section: "services", item: "speech" },
    agent,
  );
  const service = crossLinkRoute(
    { view: "settings", settingsSection: "assistants" },
    speech,
  );
  const reloaded = read(routePath(service));
  const accounts = returnRoute(reloaded);
  assert.deepEqual(accounts, speech);
  assert.deepEqual(returnRoute(accounts), agent);
  // Back on Accounts, the address still leads on to the agent after a reload.
  assert.deepEqual(read(routePath(accounts)), speech);
  // A third link drops the oldest origin instead of nesting without bound.
  const third = crossLinkRoute({ view: "accounts", section: "models" }, reloaded);
  const settings = returnRoute(read(routePath(third)));
  assert.equal(settings.agentsTab, "runtime");
  assert.deepEqual(returnRoute(settings), {
    view: "connections",
    section: "services",
    item: "speech",
  });
  // Origins that do not honour returnTo never carry one.
  const forged = read(
    withReturn("/accounts", withReturn("/agents/home/settings", "/settings/assistants")),
  );
  assert.equal(forged.returnTo, "/agents/home/settings");
  // Three hand-made levels are cut to two.
  const deep = read(
    withReturn(
      "/accounts",
      withReturn("/settings/assistants", withReturn("/accounts?section=cli", "/agents")),
    ),
  );
  assert.equal(returnRoute(returnRoute(deep)).returnTo, undefined);
  assert.equal(returnRoute(returnRoute(deep)).codingTab, "accounts");
});

test("appPathParts accepts only same-origin app paths", () => {
  assert.deepEqual(appPathParts("/accounts?section=models#top"), {
    pathname: "/accounts",
    search: "?section=models",
    hash: "#top",
  });
  for (const value of [null, undefined, 42, "", "accounts", "//x", "/a\\b", "/a\tb"])
    assert.equal(appPathParts(value), null, String(value));
  assert.equal(withoutReturnParam("?tab=work&returnTo=%2Fx"), "?tab=work");
  assert.equal(withoutReturnParam("?returnTo=%2Fx"), "");
});

// A device's live view (/devices/<id>) is opened from a session's or an agent's chat
// (the strip, the take-over button) and returns there.
const pixel = "d-0000000000a1";
const deviceView = (takeover = false) => ({
  view: "devices",
  deviceId: pixel,
  ...(takeover ? { takeover: true } : {}),
});

test("a device's live view returns to the session, agent chat or split view it was opened from", () => {
  for (const [origin, address] of [
    [{ view: "workspace", sessionId: "shop", mode: "reader" }, "/sessions/shop/chat"],
    [{ view: "workspace", sessionId: "shop", mode: null }, "/sessions/shop"],
    [
      { view: "agents", assistantId: "home", conversationId: "dinner" },
      "/agents/home/chats/dinner",
    ],
    [{ view: "agents", assistantId: "home", agentMain: true }, "/agents/home"],
    [{ view: "agents", assistantId: "home", teamId: "t1" }, "/agents/home/teams/t1"],
    // An agent's settings: its Access tab leads to the devices.
    [
      { view: "agents", assistantId: "home", agentSettings: true, agentTab: "access" },
      "/agents/home/settings?tab=access",
    ],
    [{ view: "split", viewId: "v1" }, "/views/v1"],
  ]) {
    for (const takeover of [false, true]) {
      const target = crossLinkRoute(deviceView(takeover), origin);
      assert.equal(target.returnTo, address);
      // The real address carries it, beside ?takeover=1: a new tab returns as well.
      const path = routePath(target);
      assert.equal(
        path,
        `/devices/${pixel}?${takeover ? "takeover=1&" : ""}${new URLSearchParams({ returnTo: address })}`,
      );
      const reloaded = read(path);
      assert.deepEqual(reloaded, target);
      assert.equal(routePath(returnRoute(reloaded)), address);
      // The view drops the take-over request from its address and keeps the origin.
      const watching = { ...deviceView(), returnTo: reloaded.returnTo };
      assert.equal(
        routePath(watching),
        `/devices/${pixel}?${new URLSearchParams({ returnTo: address })}`,
      );
      assert.equal(routePath(returnRoute(read(routePath(watching)))), address);
    }
  }
});

test("a device's live view opened from the list, the search or its address has no origin", () => {
  const list = { view: "devices" };
  assert.deepEqual(crossLinkRoute(deviceView(), list), deviceView());
  assert.deepEqual(crossLinkRoute(deviceView(true), list), deviceView(true));
  assert.equal(crossLinkRoute(deviceView(), null).returnTo, undefined);
  assert.deepEqual(read(`/devices/${pixel}`), deviceView());
  assert.equal(returnRoute(read(`/devices/${pixel}?takeover=1`)), null);
});

test("only a device's live view returns to a session; foreign values are dropped there too", () => {
  const session = "/sessions/shop/chat";
  // The device list returns to an agent's Access tab, which links it, not to a session.
  assert.equal(read(withReturn("/devices", session)).returnTo, undefined);
  assert.equal(read(withReturn("/settings/notifications", session)).returnTo, undefined);
  assert.equal(
    crossLinkRoute(
      { view: "devices" },
      { view: "workspace", sessionId: "shop", mode: "reader" },
    ).returnTo,
    undefined,
  );
  const access = {
    view: "agents",
    assistantId: "home",
    agentSettings: true,
    agentTab: "access",
  };
  const list = crossLinkRoute({ view: "devices" }, access);
  assert.equal(routePath(list), withReturn("/devices", routePath(access)));
  assert.deepEqual(read(routePath(list)), list);
  assert.deepEqual(returnRoute(list), access);
  for (const value of [
    "https://evil.example/sessions/shop",
    "//evil.example/sessions/shop",
    "/\\evil.example",
    "javascript:alert(1)",
    "/sessions/../api/state",
    "/sessions/bad id/chat",
    "/api/state",
    "/artifacts",
    "/nowhere",
    // Pages that never link a live view are no origin of it, unlike of the list.
    "/settings/users",
    "/settings",
    "/agents",
    "/agents?tab=runtime",
    "/agents/home/browser",
    "/connections",
    "/coding/clis",
  ]) {
    const route = read(withReturn(`/devices/${pixel}`, value));
    assert.equal(route.returnTo, undefined, value);
    assert.equal(routePath(route), `/devices/${pixel}`, value);
  }
  // Rebuilt from the parsed origin, never echoed.
  assert.equal(
    read(withReturn(`/devices/${pixel}`, "/sessions/shop/chat?evil=<x>#frag")).returnTo,
    session,
  );
});

test("the devices' former addresses under Settings are gone, without a redirect", () => {
  for (const address of [
    "/settings/devices",
    `/settings/devices/${pixel}`,
    `/settings/devices/${pixel}?takeover=1`,
    "/devices/pixel",
    `/devices/${pixel}/x`,
  ])
    assert.deepEqual(read(address), { view: "missing" }, address);
});

// An agent's settings are opened from the settings button in its chat's header.
const agentSettings = { view: "agents", assistantId: "home", agentSettings: true };

test("an agent's settings return to the chat they were opened from", () => {
  for (const [origin, address] of [
    [
      { view: "agents", assistantId: "home", conversationId: "dinner" },
      "/agents/home/chats/dinner",
    ],
    [{ view: "agents", assistantId: "home", agentMain: true }, "/agents/home"],
    // A team's view in the agent's chat and a split view's pane lead back as well.
    [{ view: "agents", assistantId: "home", teamId: "t1" }, "/agents/home/teams/t1"],
    [{ view: "split", viewId: "v1" }, "/views/v1"],
  ]) {
    const target = crossLinkRoute(agentSettings, origin);
    assert.equal(target.returnTo, address);
    const path = routePath(target);
    assert.equal(path, withReturn("/agents/home/settings", address));
    assert.deepEqual(read(path), target);
    assert.equal(routePath(returnRoute(read(path))), address);
    // A tab and a subpage of the settings keep the origin in their address.
    const tab = {
      ...agentSettings,
      agentTab: "access",
      agentPage: "ssh",
      returnTo: address,
    };
    assert.equal(
      routePath(tab),
      `/agents/home/settings?tab=access&page=ssh&${new URLSearchParams({ returnTo: address })}`,
    );
    assert.equal(routePath(returnRoute(read(routePath(tab)))), address);
  }
});

test("an agent's settings opened from the hub or another area keep the hub as their back", () => {
  for (const origin of [
    { view: "agents" },
    { view: "agents", agentsTab: "teams" },
    { view: "agents", assistantId: "home", agentSettings: true, agentTab: "access" },
    { view: "agents", assistantId: "home", agentBrowser: true },
    // Another agent's chat is no origin of this agent's settings.
    { view: "agents", assistantId: "ops", conversationId: "c1" },
    { view: "agents", assistantId: "ops", teamId: "t1" },
    { view: "settings", settingsSection: "users" },
    { view: "connections" },
    { view: "workspace", sessionId: "s1", mode: "reader" },
    null,
  ])
    assert.equal(crossLinkRoute(agentSettings, origin), agentSettings);
  for (const value of [
    "/agents",
    "/agents?tab=teams",
    "/agents/home/settings",
    "/agents/home/browser",
    "/agents/ops/chats/c1",
    "/agents/ops/teams/t1",
    "/agents/ops",
    "/settings/users",
    "/sessions/s1/chat",
    "//evil.example/agents/home/chats/c1",
    "https://evil.example/agents/home",
    "/agents/home/chats/bad id",
  ]) {
    const route = read(withReturn("/agents/home/settings?tab=access", value));
    assert.equal(route.returnTo, undefined, value);
    assert.equal(returnRoute({ ...agentSettings, returnTo: value }), null, value);
    assert.equal(routePath(route), "/agents/home/settings?tab=access", value);
  }
  assert.equal(returnRoute(read("/agents/home/settings")), null);
});

test("a cross-link from settings opened in a chat leads back to the settings, then to the chat", () => {
  const chat = { view: "agents", assistantId: "home", conversationId: "dinner" };
  const settings = { ...crossLinkRoute(agentSettings, chat), agentTab: "channels" };
  const speech = crossLinkRoute(
    { view: "accounts", section: "services", item: "speech" },
    settings,
  );
  const back = returnRoute(read(routePath(speech)));
  assert.deepEqual(back, settings);
  assert.deepEqual(returnRoute(back), chat);
});
