import { systemStatusAnswer } from "./system-status-fixture.js";
import { installation, notInstalledView } from "./devices-fixture.js";
import { noPreviews } from "./previews-fixture.js";
import { noViews } from "./views-fixture.js";

/** GET /api/browsers without a browser, on a host that can run one. */
export const noBrowsers = Object.freeze({
  browsers: [],
  host: { available: true, problem: null, installing: false },
});
// Unrelated browser fixtures run with agents switched off: the only requests the UI
// may make then are the opt-in switch, the previews and split views (none) and the central MCP server
// list with its finds in the CLIs (empty, shown on Accounts with or without agents);
// any other one fails in strict fixtures.
// The start page's system status polls in every fixture that shows it; it is answered
// here too.
export async function fulfillDormantAssistantRequest(route) {
  const request = route.request();
  if (request.method() !== "GET") return false;
  const path = new URL(request.url()).pathname;
  const status = systemStatusAnswer(path);
  if (status) {
    await route.fulfill({ json: status });
    return true;
  }
  // Creating an agent offers it to a restricted user; fixtures have none.
  if (path === "/api/users") {
    await route.fulfill({ json: [] });
    return true;
  }
  // Agent chats and session views list their previews; fixtures have none.
  if (path === "/api/previews") {
    await route.fulfill({ json: noPreviews });
    return true;
  }
  if (path === "/api/pipeline-active-runs") {
    await route.fulfill({ json: { runs: [] } });
    return true;
  }
  // Wide pages follow the split views; fixtures have none.
  if (path === "/api/views") {
    await route.fulfill({ json: noViews });
    return true;
  }
  // The Devices page shows the state of the Android devices installation (the
  // live topic `devices.installation`): not installed in a fixture.
  if (path === "/api/devices/installation") {
    await route.fulfill({ json: installation() });
    return true;
  }
  // Session views, the new-session dialog and the search ask whether this host
  // offers devices to sessions (the live topic `devices`): none in a fixture.
  if (path === "/api/devices") {
    await route.fulfill({ json: notInstalledView() });
    return true;
  }
  // The new-session dialog, the menu, ⌘K and a project's overview follow the
  // browsers for coding sessions (the live topic `browsers`): none in a fixture.
  if (path === "/api/browsers") {
    await route.fulfill({ json: noBrowsers });
    return true;
  }
  if (path === "/api/mcp-servers") {
    await route.fulfill({ json: [] });
    return true;
  }
  if (path === "/api/mcp-servers/cli-finds") {
    await route.fulfill({ json: { finds: [], problems: [] } });
    return true;
  }
  // Dictation works without agents (AGENTPIER-554); without a key the microphone says so.
  if (path === "/api/dictation") {
    await route.fulfill({
      json: { available: false, reason: "notConfigured", autoSend: false },
    });
    return true;
  }
  if (path !== "/api/assistant-feature") return false;
  await route.fulfill({ json: { enabled: false, error: null } });
  return true;
}

// For fixtures that exercise assistants: answers the opt-in switch as enabled.
export async function fulfillEnabledAssistantFeature(route) {
  const request = route.request();
  if (new URL(request.url()).pathname !== "/api/assistant-feature") return false;
  await route.fulfill({ json: { enabled: true, error: null } });
  return true;
}
