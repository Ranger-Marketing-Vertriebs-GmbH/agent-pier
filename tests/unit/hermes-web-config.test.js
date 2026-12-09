import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compileHome } from "../../server/features/assistants/runtimes/hermes/hermes-config/home.js";
import { readHermesConfig } from "../../server/features/assistants/runtimes/hermes/hermes-config/home-merge.js";
import {
  braveBackend,
  braveKeyEnv,
  ddgsInstalled,
  perplexityKeyEnv,
  webHome,
} from "../../server/features/assistants/runtimes/hermes/hermes-config/web.js";
import { hermesApplyWiring } from "../../server/features/assistants/runtimes/hermes/wiring.js";
import { desiredAgent } from "../../server/features/assistants/agent-desired-state.js";
import { WebToolsChanges } from "../../server/features/assistants/web-tools-changes.js";

const agent = (capabilities, extra = {}) =>
  desiredAgent({
    id: "a1",
    runtimeAgentId: "ap-a1",
    revision: 1,
    capabilities,
    ...extra,
  });
const both = { webSearch: true, webFetch: true };
const home = (capabilities, web, existing) =>
  compileHome(agent(capabilities), { web, existing });
const config = (built) => readHermesConfig(built.files["config.yaml"]);
const env = (built) => built.files[".env"] || "";

test("the owner's provider becomes the Hermes search backend, fetch is AgentPier's", () => {
  const brave = home(both, { search: { provider: "brave", key: "bk" }, ddgs: false });
  assert.deepEqual(
    [config(brave).web.search_backend, config(brave).web.extract_backend],
    ["brave-free", "agentpier-fetch"],
  );
  assert.match(env(brave), new RegExp(`^${braveKeyEnv}='bk'$`, "m"));
  assert.ok(config(brave).plugins.enabled.includes("agentpier-web"));
  assert.deepEqual(JSON.parse(brave.files["plugins/agentpier-web/web.json"]), {
    fetch: true,
  });
  assert.equal(brave.unsupported.includes("webSearch"), false);
  // Perplexity through the owner's OpenRouter key: AgentPier's own backend, with
  // a key Hermes strips from child processes (AUXILIARY_*).
  const perplexity = home(both, {
    search: { provider: "perplexity", key: "sk-or" },
    ddgs: false,
  });
  assert.equal(config(perplexity).web.search_backend, "agentpier-perplexity");
  assert.match(env(perplexity), new RegExp(`^${perplexityKeyEnv}='sk-or'$`, "m"));
  assert.doesNotMatch(env(perplexity), new RegExp(braveKeyEnv));
  // DuckDuckGo needs the ddgs package of the installation.
  const ddgs = home(both, { search: { provider: "duckduckgo" }, ddgs: true });
  assert.equal(config(ddgs).web.search_backend, "ddgs");
  assert.equal(config(ddgs).agent.disabled_toolsets.includes("search"), false);
});

test("a search Hermes cannot serve is named and its tool withheld", () => {
  for (const web of [
    { search: { provider: "duckduckgo" }, ddgs: false },
    { search: { provider: "brave", unavailable: true }, ddgs: true },
    { search: { provider: "brave", key: "it's" }, ddgs: true },
  ]) {
    const built = home(both, web);
    assert.equal(config(built).web.search_backend, undefined);
    // `search` holds web_search alone: web_extract (fetch) stays.
    assert.ok(config(built).agent.disabled_toolsets.includes("search"));
    assert.equal(config(built).agent.disabled_toolsets.includes("web"), false);
    assert.ok(built.unsupported.includes("webSearch"));
  }
});

test("fetch only, search only and neither", () => {
  const fetchOnly = home({ webFetch: true }, { search: { provider: "brave", key: "k" } });
  assert.ok(config(fetchOnly).agent.disabled_toolsets.includes("search"));
  assert.equal(config(fetchOnly).web.search_backend, undefined);
  assert.equal(env(fetchOnly), "");
  assert.equal(fetchOnly.unsupported.includes("webSearch"), false);
  // Search without fetch: Hermes offers web_extract with web_search, so AgentPier's
  // fetch backend stays pinned and refuses every page (web.json).
  const searchOnly = home(
    { webSearch: true },
    { search: { provider: "brave", key: "k" } },
  );
  assert.equal(config(searchOnly).web.extract_backend, "agentpier-fetch");
  assert.deepEqual(JSON.parse(searchOnly.files["plugins/agentpier-web/web.json"]), {
    fetch: false,
  });
  // Neither: no plugin, its folder goes, and a key written before is removed.
  const before = home(both, { search: { provider: "brave", key: "k" } });
  const none = compileHome(agent({}), {
    web: { search: { provider: "brave", key: "k" } },
    existing: { ".env": before.files[".env"] },
  });
  assert.equal(webHome(agent({}), {}), null);
  assert.ok(none.remove.includes("plugins/agentpier-web"));
  assert.equal(config(none).web.extract_backend, undefined);
  assert.doesNotMatch(env(none), new RegExp(braveKeyEnv));
});

test("without the web settings the search backend and its key stay as they are", () => {
  const before = home(both, { search: { provider: "brave", key: "k" } });
  const bare = compileHome(agent(both), {
    existing: {
      "config.yaml": before.files["config.yaml"],
      ".env": before.files[".env"],
    },
  });
  assert.equal(config(bare).web.search_backend, "brave-free");
  // No .env name is owned then: the writer leaves the file, key and all, in place.
  assert.equal(bare.files[".env"], undefined);
  assert.equal(bare.env.owned.includes(braveKeyEnv), false);
  assert.equal(config(bare).agent.disabled_toolsets.includes("search"), false);
  assert.equal(bare.unsupported.includes("webSearch"), false);
});

test("ddgs counts as installed only with its package in the environment", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-ddgs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const site = path.join(root, "venv", "lib", "python3.14", "site-packages");
  fs.mkdirSync(site, { recursive: true });
  assert.equal(ddgsInstalled({ directory: root }), false);
  fs.mkdirSync(path.join(site, "ddgs"));
  assert.equal(ddgsInstalled({ directory: root }), true);
  assert.equal(ddgsInstalled(null), false);
});

test("a saved search applies the Hermes agents that search", async () => {
  const applied = [];
  const profiles = [
    { id: "h1", runtimeAgentId: "ap-h1", runtime: "hermes", capabilities: both },
    { id: "h2", runtimeAgentId: "ap-h2", runtime: "hermes", capabilities: {} },
    {
      id: "h3",
      runtimeAgentId: "ap-h3",
      runtime: "hermes",
      capabilities: both,
      archivedAt: "x",
    },
    { id: "o1", runtimeAgentId: "ap-o1", capabilities: both },
  ];
  const changes = new WebToolsChanges({
    assistants: {
      runtime: {},
      store: { listAssistants: () => profiles },
      config: { apply: async (id) => applied.push(id) },
    },
    webSearch: {
      preview: () => ({ provider: "brave", key: "k" }),
      save: () => ({ saved: true }),
      resolve: () => ({ provider: "brave", key: "k" }),
      withBraveKey: (_input, write) => write(null),
    },
  });
  // OpenClaw does not run: no Gateway restart, only the Hermes agent's apply.
  assert.deepEqual(await changes.saveSearch({}), { saved: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(applied, ["h1"]);
});

// A Brave key the key vault holds (Task 11 of the service keys plan): the agent's door
// token at the service door's Brave route (WebSearchSettings.resolve(holder)).
const DOOR_TOKEN = "T".repeat(43);
const BRAVE_DOOR = "http://127.0.0.1:9/svc/brave";
const braveDoor = (fields = {}) => ({
  search: {
    provider: "brave",
    key: DOOR_TOKEN,
    baseUrl: BRAVE_DOOR,
    vault: true,
    requiresPlugin: true,
    ...fields,
  },
  ddgs: false,
});
const plugin = (built) => built.files["plugins/agentpier-web/__init__.py"];
const lines = (text) => text.split("\n").filter(Boolean);

test("a Brave door selects agentpier-brave, writes the auxiliary key and no BRAVE_SEARCH_API_KEY", () => {
  const before = home(both, { search: { provider: "brave", key: "file-key" } });
  assert.match(env(before), new RegExp(`^${braveKeyEnv}=`, "m"));
  const door = compileHome(agent(both), {
    web: braveDoor(),
    existing: { ".env": before.files[".env"] },
  });
  assert.equal(config(door).web.search_backend, braveBackend);
  assert.ok(lines(env(door)).includes(`${perplexityKeyEnv}='${DOOR_TOKEN}'`));
  // The file key written before goes: BRAVE_SEARCH_API_KEY is an owned name.
  assert.doesNotMatch(env(door), new RegExp(braveKeyEnv));
  assert.equal(door.unsupported.includes("webSearch"), false);
  assert.equal(webHome(agent(both), braveDoor()).searchUrl, BRAVE_DOOR);
  // A URL the plugin's Python string cannot hold as it is selects no backend and
  // writes no class; the door token never goes to brave-free.
  for (const baseUrl of [
    'http://127.0.0.1:9/svc/brave"',
    "http://127.0.0.1:9/svc/brave\\",
    "http://127.0.0.1:9/svc/brave\n",
    "http://127.0.0.1:9/svc/${x}",
    undefined,
  ]) {
    const odd = home(both, braveDoor({ baseUrl }));
    assert.equal(config(odd).web.search_backend, undefined, String(baseUrl));
    assert.equal(plugin(odd).includes("_Brave"), false);
    assert.equal(env(odd), "");
    assert.ok(odd.unsupported.includes("webSearch"));
    assert.equal(webHome(agent(both), braveDoor({ baseUrl })).searchUrl, null);
  }
});

test("a Perplexity key through the model door never goes to OpenRouter's default URL", () => {
  const doorUrl = "http://127.0.0.1:9/model/main/api/v1/chat/completions";
  const door = (searchUrl) => ({
    search: { provider: "perplexity", key: DOOR_TOKEN, requiresPlugin: true },
    searchUrl,
  });
  const good = webHome(agent(both), door(doorUrl));
  assert.equal(good.searchUrl, doorUrl);
  assert.equal(good.config.at(-1)[1], "agentpier-perplexity");
  // A door URL the plugin cannot hold as it is selects no backend and writes no key.
  for (const searchUrl of [`${doorUrl}"`, `${doorUrl}\\`, "ftp://127.0.0.1:9/x", null]) {
    const odd = home(both, door(searchUrl));
    assert.equal(config(odd).web.search_backend, undefined, String(searchUrl));
    assert.equal(env(odd), "");
    assert.ok(odd.unsupported.includes("webSearch"));
    assert.equal(webHome(agent(both), door(searchUrl)).searchUrl, null);
  }
});

test("the plugin source holds the Brave class only with a door URL", () => {
  // Today's source, as the door golden fixtures captured it before this change.
  const golden = fs.readFileSync(
    path.resolve(
      import.meta.dirname,
      "../fixtures/hermes-door-golden/openrouter-model.txt",
    ),
    "utf8",
  );
  const marker = "==> plugins/agentpier-web/__init__.py <==\n";
  const today = golden.slice(golden.indexOf(marker) + marker.length).split("==> ")[0];
  for (const web of [
    { search: { provider: "brave", key: "file-key" } },
    { search: { provider: "duckduckgo" }, ddgs: true },
    braveDoor({ baseUrl: 'http://x/"' }),
  ])
    assert.equal(plugin(home(both, web)), today);
  const door = plugin(home(both, braveDoor()));
  assert.ok(lines(door).includes(`_BRAVE_URL = "${BRAVE_DOOR}"`));
  assert.ok(lines(door).includes("class _Brave(WebSearchProvider):"));
  assert.ok(lines(door).includes("    ctx.register_web_search_provider(_Brave())"));
  // The door token in the search key never reaches OpenRouter: Perplexity is not
  // registered beside the door's Brave backend.
  assert.equal(
    lines(door).includes("    ctx.register_web_search_provider(_Perplexity())"),
    false,
  );
  // Only the class is added, and its registration takes Perplexity's place.
  const added = door.replace(/_BRAVE_URL = [\s\S]*?\n\n\n(?=def register)/, "");
  assert.equal(
    added.replace(
      "    ctx.register_web_search_provider(_Brave())\n",
      "    ctx.register_web_search_provider(_Perplexity())\n",
    ),
    today,
  );
});

test("a file Brave key keeps brave-free and BRAVE_SEARCH_API_KEY", () => {
  const file = home(both, {
    search: { provider: "brave", key: "file-key", requiresPlugin: true },
  });
  assert.equal(config(file).web.search_backend, "brave-free");
  assert.ok(lines(env(file)).includes(`${braveKeyEnv}='file-key'`));
  assert.doesNotMatch(env(file), new RegExp(perplexityKeyEnv));
  assert.equal(
    webHome(agent(both), { search: { provider: "brave", key: "k" } }).searchUrl,
    null,
  );
});

// WebSearchSettings with the Brave key in the vault, and a recording ServiceAccess.
function braveWiring(provider = "brave", held = true) {
  const state = { provider, held, resolved: [], grants: [] };
  const webSearch = {
    get: () => ({ provider: state.provider }),
    inVault: () => false,
    braveHeld: () => state.held,
    resolve: (holder) => {
      state.resolved.push(holder);
      if (state.provider === "duckduckgo")
        return { provider: "duckduckgo", requiresPlugin: true };
      if (!state.held)
        return { provider: "brave", key: "file-key", requiresPlugin: true };
      if (holder === undefined) throw Error("the Gateway's door is not an agent's");
      return braveDoor().search;
    },
  };
  const serviceAccess = {
    grantGroup: (holder, group, names) => state.grants.push([holder, group, names]),
  };
  const inputs = hermesApplyWiring({
    bridge: { start: async () => null, assistants: { models: { serviceAccess } } },
    webTools: { webSearch },
  }).hermesInputs;
  return { state, inputs };
}
const searching = {
  id: "a1",
  runtimeAgentId: "ap-a1",
  runtime: "hermes",
  capabilities: both,
};
const quiet = { ...searching, id: "a2", capabilities: { webFetch: true } };

test("webSearchInput grants brave only to an agent with web search, and drops it when the provider changes", async () => {
  const { state, inputs } = braveWiring();
  const own = await inputs(searching);
  assert.deepEqual(own.web.search, braveDoor().search);
  assert.deepEqual(state.resolved, ["model:agent:a1"]);
  assert.deepEqual(state.grants, [["model:agent:a1", "search", ["brave"]]]);
  // Without web search: no door token is issued, the key names nothing, no grant.
  const other = await inputs(quiet);
  assert.deepEqual(other.web.search, {
    provider: "brave",
    requiresPlugin: true,
    unavailable: true,
  });
  assert.deepEqual(state.resolved, ["model:agent:a1"]);
  assert.deepEqual(state.grants.at(-1), ["model:agent:a2", "search", []]);
  // The provider changes, or the key goes back to its file: the grant goes.
  state.provider = "duckduckgo";
  await inputs(searching);
  assert.deepEqual(state.grants.at(-1), ["model:agent:a1", "search", []]);
  state.provider = "brave";
  state.held = false;
  assert.equal((await inputs(searching)).web.search.key, "file-key");
  assert.deepEqual(state.grants.at(-1), ["model:agent:a1", "search", []]);
  // An agent without web search keeps the file key it does not use, as before.
  assert.equal((await inputs(quiet)).web.search.key, "file-key");
});

test("webSearchInput: a door that cannot be issued is no search, a failed grant no failure", async () => {
  const { state } = braveWiring();
  const settings = {
    resolve: () => {
      throw Error("the token could not be written");
    },
  };
  // resolve(holder) throws: unavailable, and the agent is granted nothing.
  const wiring = hermesApplyWiring({
    bridge: {
      start: async () => null,
      assistants: {
        models: {
          serviceAccess: {
            grantGroup: (holder, group, names) =>
              state.grants.push([holder, group, names]),
          },
        },
      },
    },
    webTools: {
      webSearch: {
        get: () => ({ provider: "brave" }),
        braveHeld: () => true,
        ...settings,
      },
    },
  }).hermesInputs;
  assert.deepEqual((await wiring(searching)).web.search, {
    provider: "brave",
    requiresPlugin: true,
    unavailable: true,
  });
  assert.deepEqual(state.grants, [["model:agent:a1", "search", []]]);
  // grantGroup throws: the search input is answered all the same.
  const failing = hermesApplyWiring({
    bridge: {
      start: async () => null,
      assistants: {
        models: {
          serviceAccess: {
            grantGroup: () => {
              throw Error("disk full");
            },
          },
        },
      },
    },
    webTools: {
      webSearch: {
        get: () => ({ provider: "brave" }),
        braveHeld: () => true,
        resolve: () => braveDoor().search,
      },
    },
  }).hermesInputs;
  assert.deepEqual((await failing(searching)).web.search, braveDoor().search);
});
