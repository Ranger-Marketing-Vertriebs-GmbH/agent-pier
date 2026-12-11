import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { fulfillEnabledAssistantFeature } from "../helpers/assistant-browser-fixture.js";
import { fixture } from "./providers-fixture.js";
import { mcpServer } from "./connections-fixture.js";

// Where each login is kept, beside its name in every list of Connections (and the
// accounts with their own key under CLIs › Accounts): a calm "Key vault" mark, a
// "File" mark in the warning colour with its reason as tooltip while a vault runs, and
// no mark at all without a vault (ssh.vault in file mode) or without a secret.

test.use({ locale: "en-GB" });

const vaultStatus = (mode) => ({
  mode,
  reachable: true,
  updateNeeded: false,
  passwordlessSudo: false,
  setupCommand: "sudo node vault.mjs install",
  exportCommand: "sudo node vault.mjs export",
  keysNeedingAttention: 0,
  keysInVault: mode === "vault" ? 2 : 0,
  passwordsNeedingAttention: 0,
  passwordsInVault: mode === "vault",
  sftpPasswordsInVault: mode === "vault" ? 1 : 0,
  tokensInVault: mode === "vault" ? 3 : 0,
  tokensNeedingAttention: 0,
  tokensLeftAsFiles: 0,
  tokensFileReason: null,
  mailPasswordsInVault: mode === "vault" ? 1 : 0,
  vaultProtocol: mode === "vault" ? 13 : null,
  accessKeyUnknown: false,
  accessKeyRefused: false,
  accessKeyUnusable: null,
});

// What the server answers in vault mode (`vault` true) or in file mode, where it names
// no storage (GitHub always names one: the mark then follows the vault status).
function lists(vault) {
  const field = (name, storage, reasonName, reason) =>
    vault ? { [name]: storage, ...(reasonName ? { [reasonName]: reason } : {}) } : {};
  return {
    connections: [
      {
        id: "c1",
        name: "Vault router",
        providerId: "openrouter",
        hasSecret: true,
        ...field("keyStorage", "vault"),
      },
      {
        id: "c2",
        name: "Plain router",
        providerId: "openrouter",
        hasSecret: true,
        ...field("keyStorage", "file", "keyFileReason", "plain-http"),
      },
      {
        id: "c3",
        name: "Keyless local",
        providerId: "ollama",
        hasSecret: false,
        launchable: true,
      },
    ],
    accounts: [
      {
        id: "acc-own",
        name: "Own key account",
        tool: "claude",
        kind: "managed",
        hasSecret: true,
        ...field("keyStorage", "vault"),
      },
    ],
    keys: [
      {
        id: "key-ok",
        name: "Deploy key",
        fingerprint: "SHA256:a",
        projectId: null,
        ...field("storage", "vault"),
      },
      {
        id: "key-bad",
        name: "Broken key",
        fingerprint: "SHA256:b",
        projectId: null,
        ...(vault ? { needsAttention: true, storage: "file" } : {}),
      },
      // Not moved because the vault was down at the start: no flag, still a file.
      {
        id: "key-unmoved",
        name: "Unmoved key",
        fingerprint: "SHA256:c",
        projectId: null,
        ...field("storage", "file"),
      },
      // Moved, but a legacy copy holds another key.
      {
        id: "key-legacy",
        name: "Legacy copy key",
        fingerprint: "SHA256:d",
        projectId: null,
        ...(vault ? { preVault: true, needsAttention: true, storage: "vault" } : {}),
      },
    ],
    accesses: [
      access("a1", "files-vault", { auth: "password" }),
      access("a2", "files-file", { auth: "password" }),
      access("a3", "shell-key", { type: "ssh", auth: "key" }),
    ].map((row) => (row.id === "a1" && vault ? { ...row, passwordInVault: true } : row)),
    credentials: [
      credential("g1", "Work", "vault"),
      credential("g2", "Enterprise", "file", "host-unsupported"),
    ],
    mcp: [
      mcpServer("headers", "Header server", field("headerStorage", "vault")),
      mcpServer("login", "Login server", {
        auth: "oauth",
        oauthStatus: "connected",
        ...field("oauthStorage", "file", "oauthFileReason", "insecure-url"),
      }),
      mcpServer("plain", "No secret server"),
    ],
    mail: [
      mailAccount("support", "Support", field("passwordStorage", "vault")),
      mailAccount(
        "legacy",
        "Legacy box",
        field("passwordStorage", "file", "passwordFileReason", "insecure"),
      ),
    ],
    speech: { revision: 1, hasSecret: true, ...field("keyStorage", "vault") },
    webSearch: {
      revision: 1,
      provider: "brave",
      hasBraveKey: true,
      ready: true,
      ...field("braveKeyStorage", "file", "braveKeyFileReason", "outside-limits"),
    },
  };
}

function access(id, name, extra = {}) {
  return {
    id,
    name,
    host: "10.0.0.1",
    port: 22,
    username: "deploy",
    keyId: extra.auth === "key" ? "key-ok" : null,
    keyName: extra.auth === "key" ? "Deploy key" : null,
    hostKey: "ssh-ed25519 host-fixture",
    hostFingerprint: "SHA256:host",
    createdAt: "2026-10-01T00:00:00Z",
    projectId: null,
    type: "sftp",
    remoteRoot: null,
    lastTest: null,
    hasPassword: extra.auth === "password",
    ...extra,
  };
}
const credential = (id, name, tokenStorage, tokenFileReason = null) => ({
  id,
  name,
  host: "https://github.com",
  hasSecret: true,
  agentDefault: false,
  createdAt: "2026-10-01T00:00:00Z",
  tokenCheck: null,
  tokenStorage,
  tokenFileReason,
});
const mailAccount = (id, name, extra = {}) => ({
  id,
  name,
  address: `${id}@example.com`,
  imap: { host: "imap.example.com", port: 993, security: "tls", username: id },
  smtp: { host: "smtp.example.com", port: 465, security: "tls", username: id },
  allowPlaintext: false,
  saveSent: true,
  lastTest: null,
  hasPassword: true,
  ...extra,
});

async function setup(page, mode) {
  const vault = mode === "vault";
  const data = lists(vault);
  const controls = await fixture(page);
  controls.state.providerConnections = data.connections;
  controls.state.accounts = [...(controls.state.accounts || []), ...data.accounts];
  await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
  await page.route(/\/api\/assistant/, async (route) => {
    if (await fulfillEnabledAssistantFeature(route)) return;
    const path = new URL(route.request().url()).pathname;
    const json =
      path === "/api/assistant-runtime"
        ? { availability: "ready", sync: "current" }
        : path === "/api/assistant-speech"
          ? data.speech
          : path === "/api/assistant-web-search"
            ? data.webSearch
            : path === "/api/assistant-model-accounts"
              ? { accounts: [] }
              : null;
    if (!json) return route.fallback();
    await route.fulfill({ json });
  });
  await page.route("**/api/ssh-vault", (route) =>
    route.fulfill({ json: vaultStatus(mode) }),
  );
  await page.route("**/api/ssh-keys", (route) =>
    route.fulfill({ json: { keys: data.keys } }),
  );
  await page.route("**/api/ssh-accesses", (route) =>
    route.fulfill({ json: { accesses: data.accesses } }),
  );
  await page.route("**/api/mcp-servers", (route) => route.fulfill({ json: data.mcp }));
  await page.route("**/api/repositories", (route) =>
    route.fulfill({ json: { repositories: [], credentials: data.credentials } }),
  );
  await page.route("**/api/mail/accounts", (route) =>
    route.fulfill({ json: { presets: {}, accounts: data.mail } }),
  );
}

const vaultMark = (scope) =>
  scope.locator(".storage-mark.is-vault", { hasText: "Key vault" });
const fileMark = (scope) => scope.locator(".storage-mark.is-file");

/** The places of the seven lists: route, how to show the list, and the row of a name. */
const places = {
  models: {
    path: "/connections?section=models",
    row: (page, name) => page.locator(".list-row", { hasText: name }),
  },
  services: {
    path: "/connections?section=services",
    row: (page, name) => page.locator(".list-row", { hasText: name }),
  },
  mcp: {
    path: "/connections?section=mcp-servers",
    row: (page, name) => page.locator(".long-list-row", { hasText: name }),
  },
  sftp: {
    path: "/connections?section=ssh",
    row: (page, name) => page.locator(".long-list-row", { hasText: name }),
  },
  keys: {
    path: "/connections?section=ssh",
    show: (page) => page.getByRole("tab", { name: /^Keys/ }).click(),
    row: (page, name) => page.locator(".ssh-resource-row", { hasText: name }),
  },
  github: {
    path: "/connections?section=github",
    row: (page, name) => page.locator(".github-access-card", { hasText: name }),
  },
  mail: {
    path: "/connections?section=mail",
    row: (page, name) => page.locator(".list-row", { hasText: name }),
  },
  accounts: {
    path: "/coding/clis?tab=accounts",
    row: (page, name) => page.locator(".list-row", { hasText: name }),
  },
};

// [place, entry in the vault, entry kept as a file with its reason, entry without a secret]
const cases = [
  [
    "models",
    "Vault router",
    [
      "Plain router",
      "Key is a readable file: the endpoint uses plain HTTP, which the key vault does not send keys over.",
    ],
    "Keyless local",
  ],
  [
    "services",
    "Speech recognition",
    [
      "Web search",
      "Key is a readable file: the value is too short or too long, or contains characters the key vault does not accept.",
    ],
    "PDF",
  ],
  [
    "mcp",
    "Header server",
    [
      "Login server",
      "The login stays in a file: the server or its sign-in service is not HTTPS.",
    ],
    "No secret server",
  ],
  [
    "sftp",
    "files-vault",
    ["files-file", "Restart AgentPier to move the password into the key vault."],
    "shell-key",
  ],
  [
    "keys",
    "Deploy key",
    ["Broken key", "This key could not be moved into the vault and is still a file."],
    null,
  ],
  ["github", "Work", ["Enterprise", /^Token is a readable file/], null],
  [
    "mail",
    "Support",
    ["Legacy box", "Password stays a file: the account uses an unencrypted connection."],
    null,
  ],
  ["accounts", "Own key account", null, null],
];

for (const [place, inVault, asFile, noSecret] of cases) {
  test(`${place}: a vault mark, a file mark with its reason, none without a secret`, async ({
    page,
  }) => {
    const where = places[place];
    await setup(page, "vault");
    await page.goto(baseURL + where.path);
    await where.show?.(page);
    const vaultRow = where.row(page, inVault).first();
    await expect(vaultMark(vaultRow)).toBeVisible();
    await expect(fileMark(vaultRow)).toHaveCount(0);
    if (asFile) {
      const [name, reason] = asFile;
      const row = where.row(page, name).first();
      await expect(fileMark(row)).toHaveText(/^File/);
      await expect(fileMark(row)).toHaveAttribute("title", reason);
      await expect(vaultMark(row)).toHaveCount(0);
      // The warning colour, not the calm one.
      const colours = await Promise.all(
        [fileMark(row), vaultMark(vaultRow)].map((mark) =>
          mark.evaluate((node) => getComputedStyle(node).color),
        ),
      );
      expect(colours[0]).not.toBe(colours[1]);
    }
    if (noSecret) {
      const row = where.row(page, noSecret).first();
      await expect(row).toBeVisible();
      await expect(row.locator(".storage-mark")).toHaveCount(0);
    }
  });

  test(`${place}: no mark without a key vault`, async ({ page }) => {
    const where = places[place];
    await setup(page, "file");
    await page.goto(baseURL + where.path);
    await where.show?.(page);
    await expect(where.row(page, inVault).first()).toBeVisible();
    await expect(page.locator(".storage-mark")).toHaveCount(0);
  });
}

test("a long-list row names its mark for screen readers", async ({ page }) => {
  await setup(page, "vault");
  await page.goto(baseURL + "/connections?section=mcp-servers");
  await expect(
    page.getByRole("button", { name: "Login server", exact: true }),
  ).toHaveAccessibleDescription(/^File\s?: The login stays in a file/);
});

// Where a key is comes from the server's `storage`, not from its attention flag.
test("keys: the mark follows where the key is, the badge names the problem", async ({
  page,
}) => {
  await setup(page, "vault");
  await page.goto(baseURL + places.keys.path);
  await places.keys.show(page);
  // The project filter beside the search shows its value, not a bare arrow.
  const project = page.locator(".ssh-list-toolbar").getByRole("combobox");
  await expect(project).toHaveCount(1);
  expect((await project.boundingBox()).width).toBeGreaterThan(100);
  await expect(project.locator("option:checked")).toHaveText("Project: all");
  const unmoved = places.keys.row(page, "Unmoved key").first();
  await expect(fileMark(unmoved)).toHaveText(/^File/);
  await expect(unmoved.getByText("Needs attention", { exact: true })).toHaveCount(0);
  const legacy = places.keys.row(page, "Legacy copy key").first();
  await expect(vaultMark(legacy)).toBeVisible();
  await expect(fileMark(legacy)).toHaveCount(0);
  await expect(legacy.getByText("Needs attention", { exact: true })).toBeVisible();
});
