import { emptyInbox } from "./empty-inbox.js";
import { isModsRead, noMods } from "./mods-stub.js";
import { fulfillDormantAssistantRequest } from "./assistant-browser-fixture.js";
import { expect } from "@playwright/test";
import { navigateTo } from "./navigation.js";
import { baseURL as base } from "./browser.js";
import { runCountsAnswer } from "./run-counts.js";
import { isChangesRead, noChanges } from "./session-changes-fixture.js";
export const stamp = "2026-09-06T10:00:00Z";
export async function fixture(page) {
  const state = {
    tools: [{ id: "codex", name: "Codex", installed: true }],
    accounts: [
      {
        id: "local-codex",
        name: "Lokal",
        tool: "codex",
        kind: "local",
        hasSecret: false,
        createdAt: stamp,
      },
    ],
    sessions: [],
    home: "/home/test",
    remoteUrl: null,
  };
  const repositories = {
    credentials: [
      {
        id: "personal",
        name: "Persönlich",
        host: "https://github.com",
        hasSecret: true,
        agentDefault: true,
        createdAt: stamp,
      },
    ],
    projects: [],
  };
  const writes = [];
  await page.route("**/api/**", async (route) => {
    if (await fulfillDormantAssistantRequest(route)) return;
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const body = request.postDataJSON();
    let result = {};
    if (method !== "GET") writes.push({ path, method, body });
    if (path === "/api/state") result = state;
    else if (path === "/api/pipeline-profiles") result = { profiles: [] };
    else if (path === "/api/ssh-accesses") result = { accesses: [] };
    else if (path === "/api/secrets") result = { secrets: [] };
    else if (path === "/api/sandbox-profiles")
      result = { available: false, profiles: [] };
    else if (path === "/api/accounts/local-codex/auth-status")
      result = { state: "unauthenticated", checkedAt: Date.now() };
    else if (path === "/api/repositories") result = repositories;
    else if (path === "/api/memory/projects" && method === "GET")
      result = { projects: [] };
    else if (path === "/api/agentbus") result = { version: "test", projects: [] };
    else if (path === "/api/pipeline-runs")
      result = { runs: [], total: 0, page: 1, pageSize: 20 };
    else if (path === "/api/pipeline-run-counts") result = runCountsAnswer([]);
    else if (path === "/api/repositories/discover")
      result = {
        organizations: [],
        repositories: [],
        total: 0,
        page: 1,
        hasMore: false,
        truncated: false,
      };
    else if (path === "/api/git-credentials") {
      result = {
        id: "work",
        name: body.name,
        host: body.host,
        hasSecret: true,
        agentDefault: body.agentDefault,
        ...(body.commitIdentity !== undefined
          ? { commitIdentity: body.commitIdentity }
          : {}),
        createdAt: stamp,
      };
      repositories.credentials.push(result);
    } else if (path.startsWith("/api/git-credentials/")) {
      const id = path.split("/").at(-1);
      const credential = repositories.credentials.find((item) => item.id === id);
      if (method === "DELETE")
        repositories.credentials = repositories.credentials.filter(
          (item) => item.id !== id,
        );
      if (method === "PATCH")
        Object.assign(credential, {
          name: body.name,
          host: body.host,
          agentDefault: body.agentDefault,
          ...(body.commitIdentity !== undefined
            ? { commitIdentity: body.commitIdentity }
            : {}),
        });
      result = credential || {};
    } else if (isChangesRead(path)) {
      result = noChanges;
    } else if (/^\/api\/sessions\/[^/]+\/github$/.test(path)) {
      result = state.github || { configured: true, hosts: [], remote: null };
    } else if (path === "/api/repositories/clone") {
      result = {
        id: "project",
        name: body.folderName,
        path: `${body.parentDirectory}/${body.folderName}`,
        url: "https://github.com/acme/project.git",
        credentialId: body.credentialId,
        createdAt: stamp,
      };
      repositories.projects.push(result);
    } else if (path === "/api/accounts/usage") {
      result = {};
    } else if (
      ["/api/ssh-accesses", "/api/ssh-keys", "/api/ssh-projects"].includes(path)
    ) {
      // Zugänge reads the SSH catalog for its counts.
      result = { accesses: [], keys: [], projects: [] };
    } else if (["/api/connections/usage", "/api/connections/problems"].includes(path)) {
      result = null;
    } else if (path === "/api/ssh-vault") {
      // The key vault (live topic ssh.vault): unknown unless a test sets
      // `state.vault`, so no vault line and no storage marks show.
      if (!state.vault)
        return route.fulfill({ status: 404, json: { error: "Not in this fixture" } });
      result = state.vault;
    } else if (path === "/api/mail/accounts" && method === "GET") {
      // Connections counts the email accounts; this fixture has none.
      result = { accounts: [], presets: {} };
    } else if (path === "/api/ticket-connections" && method === "GET") {
      // ... and its Plane connections (Ticket sources); this fixture has none.
      result = { connections: [] };
    } else if (path === "/api/settings/summary") {
      result = {
        access: { mcp: null, remote: null, ssh: null, github: null },
        operations: null,
      };
    } else if (path === "/api/project-groups" && method === "GET") {
      result = { version: 0, groups: [], assignments: {} };
    } else if (path === "/api/inbox" && method === "GET") {
      // The start page follows the live `inbox` topic; nothing waits here.
      result = emptyInbox;
    } else if (path === "/api/sessions") {
      result = {
        id: "session-repo",
        ...body,
        tool: "codex",
        status: "running",
        createdAt: stamp,
      };
      state.sessions.push(result);
    } else if (isModsRead(method, path)) {
      result = noMods;
    } else {
      await route.fulfill({
        status: 500,
        json: { error: `Unexpected fixture request: ${method} ${path}` },
      });
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    }
    if (path.startsWith("/api/git-credentials") && method !== "GET") {
      if (result?.agentDefault && method !== "DELETE")
        for (const credential of repositories.credentials)
          if (credential.id !== result.id && credential.host === result.host)
            credential.agentDefault = false;
      for (const host of new Set(
        repositories.credentials.map((credential) => credential.host),
      )) {
        const sameHost = repositories.credentials.filter(
          (credential) => credential.host === host,
        );
        if (!sameHost.some((credential) => credential.agentDefault))
          sameHost[0].agentDefault = true;
      }
    }
    await route.fulfill({ json: result });
  });
  await page.routeWebSocket("**/api/sessions/*/terminal", (socket) => {
    socket.send(JSON.stringify({ type: "output", data: "Ready\r\n" }));
  });
  return { repositories, writes, state };
}

export async function openRepositories(page) {
  await page.goto(base);
  if (await page.getByRole("button", { name: "Navigation öffnen" }).isVisible())
    await page.getByRole("button", { name: "Navigation öffnen" }).click();
  await navigateTo(page, "Projekte");
}

// The clone form lives in the Projects hub's "Repository klonen" dialog; phones reach
// it through the header's "+" menu.
export async function openCloneDialog(page) {
  await page.locator(".settings-shell-actions").waitFor();
  const add = page
    .locator(".settings-shell-actions")
    .getByRole("button", { name: "Projekt hinzufügen", exact: true });
  if (await add.isVisible()) {
    await add.click();
    await page.getByRole("menuitem", { name: "Repository klonen", exact: true }).click();
  } else
    await page.getByRole("button", { name: "Repository klonen", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Repository klonen" });
  await expect(dialog).toBeVisible();
  return dialog;
}
