// The server list's OAuth status of an MCP server, rendered
// (web/features/mcp-servers/McpOAuthStatus.jsx): the key-vault badge shows only for a
// login in the vault, and the hint carries the line where the login is kept.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";
import { getLanguage, setLanguage } from "../../web/lib/i18n/index.js";

// The component compiled from its JSX, its imports linked to the same modules this test
// loads (so the language set here is the one it reads).
async function loadJsx(url) {
  const { code } = await transformWithOxc(fs.readFileSync(url, "utf8"), url.pathname, {
    jsx: { runtime: "classic" },
  });
  const linked = code.replace(
    /(from\s+|import\s+)"([^"]+)"/g,
    (_, head, specifier) =>
      `${head}"${
        specifier.startsWith(".")
          ? new URL(specifier, url).href
          : import.meta.resolve(specifier)
      }"`,
  );
  return import(`data:text/javascript;base64,${Buffer.from(linked).toString("base64")}`);
}

const status = await loadJsx(
  new URL("../../web/features/mcp-servers/McpOAuthStatus.jsx", import.meta.url),
);
const McpOAuthStatus = status.default;
const { McpOAuthStatusHint } = status;

const server = (fields) => ({
  auth: "oauth",
  transport: "http",
  oauthStatus: "connected",
  ...fields,
});
const badge = (fields) =>
  renderToStaticMarkup(createElement(McpOAuthStatus, { server: server(fields) }));
const hint = (fields) =>
  renderToStaticMarkup(createElement(McpOAuthStatusHint, { server: server(fields) }));

// Runs `check` in `language` and restores the language before.
function inLanguage(language, check) {
  const previous = getLanguage();
  setLanguage(language, { persist: false });
  try {
    check();
  } finally {
    setLanguage(previous, { persist: false });
  }
}

test("the key-vault badge shows only for a login in the vault", () => {
  inLanguage("en", () => {
    const inVault = '<span class="mcp-badge">In the key vault</span>';
    assert.ok(badge({ oauthStorage: "vault" }).includes(inVault));
    for (const oauthStorage of ["file", "missing", null, undefined]) {
      const markup = badge({ oauthStorage, oauthFileReason: "no-refresh" });
      assert.equal(markup.includes("key vault"), false, String(oauthStorage));
      assert.ok(markup.includes("mcp-oauth-connected"), String(oauthStorage));
    }
  });
  inLanguage("de", () => {
    assert.ok(
      badge({ oauthStorage: "vault" }).includes(
        '<span class="mcp-badge">Im Key-Vault</span>',
      ),
    );
  });
});

test("the hint carries the line where the login is kept", () => {
  inLanguage("en", () => {
    const line = (text) => `<p class="mcp-hint">${text}</p>`;
    assert.ok(
      hint({ oauthStorage: "vault" }).includes(
        line("The login is kept in the key vault, which renews it."),
      ),
    );
    assert.ok(
      hint({ oauthStorage: "file", oauthFileReason: "no-refresh" }).includes(
        line("The login stays in a file: the server issued no renewal token."),
      ),
    );
    assert.ok(
      hint({ oauthStatus: "login-required", oauthStorage: "missing" }).includes(
        line("The login is no longer in the key vault. Log in again."),
      ),
    );
    // No storage: no line (and a connected login without expiry has no hint either).
    assert.equal(hint({ oauthStorage: null }), "");
  });
  inLanguage("de", () => {
    assert.ok(
      hint({ oauthStorage: "file", oauthFileReason: "endpoint-unknown" }).includes(
        '<p class="mcp-hint">Die Anmeldung bleibt in einer Datei: Die Anmeldung zieht bei ihrer nächsten Erneuerung in den Key-Vault um.</p>',
      ),
    );
  });
});
