// Where an MCP server's header values are kept, as its details show it
// (web/features/mcp-servers/McpServerDetails.jsx), the list fields the server adds for
// it (server/features/mcp-servers/mcp-server-list.js), and the key vault notice that
// names MCP headers.
import test from "node:test";
import assert from "node:assert/strict";
import { serviceKeyStorageLine } from "../../web/features/provider-connections/service-key-storage.js";
import { decoratedMcpServers } from "../../server/features/mcp-servers/mcp-server-list.js";
import * as enServers from "../../web/lib/i18n/en/mcp-servers.js";
import * as deServers from "../../web/lib/i18n/de/mcp-servers.js";
import * as enSsh from "../../web/lib/i18n/en/ssh.js";
import * as deSsh from "../../web/lib/i18n/de/ssh.js";

const en = enServers.mcpServerCopy.headerStorage;
const de = deServers.mcpServerCopy.headerStorage;
// Every reason McpHeaderVault.storage can return in vault mode.
const reasons = [
  "update-needed",
  "no-forwarder",
  "proxy-or-ca",
  "insecure-url",
  "outside-limits",
  "vault-full",
];

test("the English header storage line", () => {
  assert.equal(
    serviceKeyStorageLine("vault", null, en),
    "Headers are kept in the key vault.",
  );
  assert.equal(
    serviceKeyStorageLine("file", "insecure-url", en),
    "Headers stay in a file: the server's address is not HTTPS; plain HTTP is kept only for this computer.",
  );
  assert.equal(
    serviceKeyStorageLine("file", "outside-limits", en),
    "Headers stay in a file: more than 16 headers, a name the key vault reserves, or a value it does not accept.",
  );
  assert.equal(
    serviceKeyStorageLine("file", "vault-full", en),
    "Headers stay in a file: the key vault is full.",
  );
  assert.equal(
    serviceKeyStorageLine("file", "update-needed", en),
    "Headers stay in a file: the installed key vault is too old and must be set up again.",
  );
  assert.equal(serviceKeyStorageLine("file", "toString", en), "Headers stay in a file.");
  assert.equal(serviceKeyStorageLine("file", null, en), "Headers stay in a file.");
  assert.equal(
    serviceKeyStorageLine("missing", null, en),
    "Headers are no longer in the key vault. Enter them again.",
  );
  assert.equal(serviceKeyStorageLine(null, null, en), null);
});

test("the German header storage line says Key-Vault", () => {
  assert.equal(serviceKeyStorageLine("vault", null, de), "Header liegen im Key-Vault.");
  assert.equal(
    serviceKeyStorageLine("file", "vault-full", de),
    "Header bleiben in einer Datei: Der Key-Vault ist voll.",
  );
  assert.equal(
    serviceKeyStorageLine("file", "__proto__", de),
    "Header bleiben in einer Datei.",
  );
  assert.equal(
    serviceKeyStorageLine("missing", null, de),
    "Header sind nicht mehr im Key-Vault. Gib sie erneut ein.",
  );
  assert.equal(serviceKeyStorageLine(null, null, de), null);
});

test("every reason the server returns has its own copy in both languages", () => {
  for (const reason of reasons)
    for (const copy of [en, de]) {
      const line = copy.file(reason);
      assert.notEqual(line, copy.file(null), reason);
      assert.match(line, /: .+\.$/, reason);
    }
});

test("the list carries headerStorage and headerFileReason before the CLI view", async () => {
  const order = [];
  const services = {
    mcpHeaderVault: {
      decorate: (list) => {
        order.push("vault");
        return list.map((server) => ({
          ...server,
          headerStorage: "file",
          headerFileReason: "insecure-url",
        }));
      },
    },
    cliMcp: {
      decorate: (list) => {
        order.push("cli");
        assert.equal(list[0].headerStorage, "file");
        return list;
      },
    },
  };
  const [server] = await decoratedMcpServers(services, [{ id: "alpha" }]);
  assert.deepEqual(order, ["vault", "cli"]);
  assert.equal(server.headerFileReason, "insecure-url");
  assert.deepEqual(await decoratedMcpServers({}, [{ id: "alpha" }]), [{ id: "alpha" }]);
});

test("the key vault notice names MCP server headers", () => {
  const enVault = enSsh.sshCopy.vault;
  const deVault = deSsh.sshCopy.vault;
  assert.match(enVault.tokensActive(1), /MCP server header or MCP OAuth login\)/);
  assert.match(enVault.tokensActive(2), /MCP server headers, MCP OAuth logins\)/);
  assert.match(enVault.tokensNeedingAttention(2), /an MCP server/);
  assert.match(deVault.tokensActive(2), /MCP-Server-Header, MCP-OAuth-Anmeldungen\)/);
  assert.match(deVault.tokensNeedingAttention(1), /Konto oder MCP-Server\)/);
});
