# Web tools and browser qualification

Two opt-in contracts check how OpenClaw 2026.9.8 serves `web_search`, `web_fetch`,
`browser`, `view_image` and `pdf` with the configuration AgentPier writes. Both run
a real isolated Gateway started by `RuntimeSupervisor` in a temporary data
directory. The deterministic model from `tests/helpers/assistant-model-server.js`
calls each tool once. No search API, model account or credential is involved, and
every page the tools try to reach is a local HTTP server on `127.0.0.1`.

- `tests/integration/assistant-web-tools-contract.test.js` loads each bundled search
  plugin from the installed runtime and checks that its provider is accepted.
- `tests/integration/assistant-web-tools-compiled-contract.test.js` starts the
  Gateway from the **compiled** startup configuration in team mode and checks what
  the agents are actually offered (see [compiled configuration](#compiled-configuration-in-team-mode)).

The external search plugins are part of the managed runtime's locked dependency
graph (see [runtime updates](assistant-runtime-updates.md#bundled-search-plugins)).
Some details below (search results, the Brave request, the reload kinds) come from
manual probes against the official 2026.9.8 plugin tarballs and from the earlier
hand-patched contract; the contracts do not repeat them.

## Running the contracts

Both need a runtime provisioned from the current lock (directory name ending in
`-lock563cf3904093` or later). `scripts/provision-assistant-contracts.mjs` writes
the variables, including `AGENTPIER_ASSISTANT_CONTRACT_DIR`, into an env file.
Node intercepts `--env-file` itself, so locally the file must exist first:

```sh
touch /tmp/contracts.env
node scripts/provision-assistant-contracts.mjs --data-dir /tmp/agentpier-contracts --env-file /tmp/contracts.env
set -a; . /tmp/contracts.env; set +a
node --test --test-concurrency=1 \
  tests/integration/assistant-web-tools-contract.test.js \
  tests/integration/assistant-web-tools-compiled-contract.test.js \
  tests/integration/assistant-web-tools-live-contract.test.js \
  tests/integration/assistant-browser-upload-contract.test.js \
  tests/integration/assistant-browser-window-contract.test.js
```

The compiled contract reads the search plugins from the provisioned installation's
runtime descriptor (`selectedAssistantRuntime()` on
`AGENTPIER_ASSISTANT_CONTRACT_DIR`), never from a hand-built path, and provisions the
team plugin into its own temporary data directory. It uses AgentPier's
`detectBrowser()` unless `AGENTPIER_TEST_BROWSER_PATH` names a browser. Without a
browser it skips only the browser subtest; with `CI` set it fails instead, because
the `native-contracts` job requires zero skips. The browser always runs headless,
with its profile below the test's temporary data directory. It never opens the
user's Chrome profile.

### Continuous integration

The `native-contracts` job (`.github/workflows/assistant-runtime.yml`) exports
`AGENTPIER_TEST_BROWSER_PATH` from the runner's preinstalled Google Chrome
(`/usr/bin/google-chrome` on `ubuntu-latest`,
`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` on `macos-latest`)
and fails that step when neither exists. On `ubuntu-24.04-arm`
without Google Chrome it installs Playwright's Chromium and allows unprivileged user
namespaces on that disposable runner, so Chromium's own sandbox starts; this path is
unverified until the first nightly run.

AgentPier never compiles `browser.noSandbox`. The Chrome package on the Ubuntu
runners installs the setuid `chrome-sandbox` helper, so Chrome's sandbox should
start even where AppArmor restricts unprivileged user namespaces, and the job runs
as a regular user, not root. **This is an assumption that has not been verified on
a hosted runner.** If the Linux job fails with `No usable sandbox`, set
`AGENTPIER_TEST_BROWSER_NO_SANDBOX=1` for that job only: the contract then adds
`noSandbox` to its own startup file in `beforeSpawn`, never to AgentPier's
compiled configuration.

## Compiled configuration in team mode

On 2026-10-11 the compiled contract passed on macOS arm64 (Darwin 25.5) against a
fresh `2026.9.8-node26.7.0-darwin-arm64-lock563cf3904093` runtime and Google Chrome
(2 tests including the browser subtest, 0 skips, 0 failures). The setup uses the
real code paths: `AssistantStore` profiles, `WebSearchSettings` (default
DuckDuckGo), the runtime descriptor's `searchPlugins`, `TeamBridge`, the team
plugin, and `AssistantConfig.apply` for the agent entries. After the entries are
applied, the Gateway restarts so that they also come from the startup compile.

On 2026-10-19 the contract with PDF reading passed on macOS arm64 against a fresh
`2026.10.3-node26.7.0-darwin-arm64-lock5d0ace4d722a` runtime (the browser subtest
was skipped there; it is unchanged by PDF reading).

- **One agent with every capability** (memory, reminders, web search, web fetch,
  browser, documents, PDFs), **one temporary team member of it**, and a second temporary
  member with every capability recorded under a lead without any.
- **The Gateway accepts the compiled startup configuration** under the restrictive
  team allow list: `plugins.allow` is exactly
  `["agentpier-teams", "memory-core", "duckduckgo", "browser"]`,
  `plugins.load.paths` is the team plugin and the DuckDuckGo package from the
  descriptor, and `plugins.list` reports all four `active`. DuckDuckGo carries no
  key. `tools.web` is `{ search: { provider: "duckduckgo" }, fetch: { ssrfPolicy:
{ dangerouslyAllowPrivateNetwork: false } } }`, and the root `browser` block equals
  `webToolsSections` for the running port.
- **The agent** is granted `web_search`, `web_fetch`, `browser` and
  `view_image` and `pdf`, and is offered `web_search`, `web_fetch`, `browser`,
  `view_image` and `pdf`. `web_search` is not called (no real search). `web_fetch` of the
  loopback page fails with `Blocked hostname or private/internal/special-use IP
address`; the page receives no request.
- **`pdf` is compiled with the owner's PDF fallback** (since 2026-10-19, see
  [PDF reading](assistant-gateway.md#pdf-reading-2026-10-19)). The contract chooses the
  fixture model as fallback; the real `AssistantProviderSynchronization.prepare`
  runs before each spawn and compiles `agents.defaults.pdfModel` as
  `{ primary: "fixture/fixture-model", fallbacks: [] }`, and `plugins.allow` gains
  `document-extract`, which `plugins.list` reports active. The tool guard refuses a
  loopback URL (`without a web address`, the page gets no request). Which model reads
  a PDF is pinned since AGENTPIER-218 by `assistant-pdf-own-model-contract.test.js`
  (2026.10.7): the tool guard sets each call's `model` (the agent's own image model
  with page images, a text-only model with the extracted text only, or the started
  fallback for a text-only agent), a `model` the agent names is replaced, and the
  placeholder `agentpier-unavailable/blocked` fails with `Unknown model` while an
  image-capable decoy provider with a key gets no request. Without `document-extract`
  in `plugins.allow` the call fails with `PDF extraction disabled or unavailable`. On
  2026.10.3 and 2026.10.7 the agent entry schema rejects `pdfModel` and `imageModel`
  as unrecognized keys, so the configured model stays global.
- **`web_fetch` extracts with Readability** (since 2026-11-27, OpenClaw 2026.11.6).
  OpenClaw disables every bundled plugin a non-empty `plugins.allow` does not name
  ("not in allowlist"), including `web-readability`, which is enabled by default and
  provides the `readability` content extractor. Without it `web_fetch` converts the
  whole page to Markdown, navigation and footers included, and its result says
  `extractor: "raw-html"`. A start therefore adds `web-readability` to
  `plugins.allow` whenever web fetch is compiled and the runtime bundles the plugin
  (`hasWebReadability`; an older or rollback runtime without it keeps fetching whole
  pages, and an id the runtime does not know would only be a warning: "plugin not
  found ... stale config entry ignored"). The contract asserts the allow list and that
  `plugins.list` reports the plugin enabled. It cannot assert
  `extractor: "readability"` on a result, because the fetch policy refuses the only
  page a contract can reach (loopback). The plugin id is part of the web fetch
  signature, so it reaches a running Gateway with the restart of the update that
  brings it.
- **The lead's temporary member** has the default grants (since 2026-10-17,
  [team member grants](assistant-gateway.md#team-member-grants-2026-10-17)): its
  entry holds `web_search`, `web_fetch` and `memory_search` within the lead's
  capabilities, but not `browser`, `view_image`, `pdf` or `agentpier_reminder` (not granted),
  and never the lead's team tools (only its own member tools since AGENTPIER-197),
  `agentpier_routine`, `write` or `exec`. Its `web_fetch` of
  the loopback page fails with the same private-network block.
- **The member whose lead has no capabilities** gets no capability tool in its
  entry and none offered to the model, whatever its own record says, so its
  `web_fetch` request cannot run.
- **Browser:** `status` reports the agent's own `agent-<id>` profile and driver with
  the detected executable, also when the model names `openclaw`: the team plugin's
  tool guard pins every call to the agent's profile (AgentPier 2026-10-17, see
  "Browser isolation" in `docs/assistant-gateway.md`). `profiles` lists
  `agent-<id>`, `chrome`, `member-1` to `member-3`, `openclaw` and `user`, all
  with driver `openclaw`. `importprofile` is refused by the guard ("Importing a
  system browser profile is not allowed"). `open` on the loopback page answers
  `browser navigation blocked by policy`. `start` launches Chrome, whose
  `userDataDir` lies inside the test's data directory below `agent-<id>`, and
  `stop` ends it.

This contract replaced an earlier hand-patched web tools test in the native
interfaces contract. Its additional findings (the
reload kinds and the `allowedHostnames` page snapshot) remain recorded below.

### Search plugins one at a time

For each of `duckduckgo`, `perplexity` and `brave`, the search plugin contract
checks the installed package version and plugin id, asserts that
`tools.web.search.provider` is rejected while the plugin is not loaded, then loads
it with `plugins.load.paths` (the package directory under
`app/node_modules/@openclaw/`) and `plugins.allow: [<id>]`. The provider is then
accepted, `plugins.list` reports the pinned package and version with
`origin: "config"` and `runtime.state: "active"`, and a fixture key in
`plugins.entries.<id>.config.webSearch.apiKey` (Perplexity, Brave) is redacted by
`config.get`. It passed on 2026-10-11 against the same runtime.

On 2026-10-14 both contracts also passed on macOS arm64 against OpenClaw 2026.10.3
with the 2026.10.3 search plugins, as part of the `native-contracts` run recorded in
the [release qualification](assistant-release-qualification.md#openclaw-202699--2026103-2026-10-14).

On 2026-10-24 the web tools contracts passed on macOS arm64 against OpenClaw
2026.10.7 with the 2026.10.7 search plugins (compiled 2 of 2, plugins 1 of 1, live
1 of 1, no skips), as part of the run recorded in the
[release qualification](assistant-release-qualification.md#openclaw-2026103--2026107-2026-10-24).

## Verified configuration

### (a) DuckDuckGo

DuckDuckGo, Perplexity and Brave are **not bundled** in OpenClaw 2026.9.8 or 2026.9.9. They are
official external plugins: `@openclaw/duckduckgo-plugin`,
`@openclaw/perplexity-plugin` and `@openclaw/brave-plugin`. Each is published at the
OpenClaw version, with peer dependency `openclaw >=<that version>` (pinned:
`2026.10.7`, peer dependency `openclaw >=2026.10.7`; the `2026.9.9` packages differed from `2026.9.8` only in version
metadata). Each package
has no runtime dependencies and imports only `openclaw/plugin-sdk/*`. The bundled
web search providers are `gemini` (google), `grok` (xai), `minimax` and `ollama`.

Without the plugin, `config.patch` rejects
`tools.web.search.provider: "duckduckgo"` with `INVALID_REQUEST`:
`web_search provider is not available: duckduckgo (install or enable plugin
"duckduckgo" ...)`. The issue lists the allowed values `brave`, `duckduckgo`,
`exa`, `firecrawl`, `firecrawl-free`, `gemini`, `grok`, `kimi`, `minimax`,
`ollama`, `parallel`, `parallel-free`, `perplexity`, `searxng` and `tavily`. The
contract asserts this rejection.

With the package directory in `plugins.load.paths`, the provider is
accepted and `web_search` returns DuckDuckGo results (probe). The plugin shows up in
`plugins.list` with `origin: "config"` and `runtime.state: "active"`:

```json5
{
  plugins: {
    allow: [/* existing entries */ "duckduckgo"],
    load: { paths: ["<runtime>/app/node_modules/@openclaw/duckduckgo-plugin"] },
  },
  tools: { web: { search: { provider: "duckduckgo" } } },
}
```

Optional: `plugins.entries.duckduckgo.config.webSearch.{region, safeSearch}`
(`safeSearch` is `strict`, `moderate` or `off`).

If `tools.allow` contains `web_search` but no provider is available, the tool is
still offered. Calling it then returns `web_search is disabled or no provider is
available.` So AgentPier should allow `web_search` only together with a loaded
provider.

### (b) Perplexity (OpenRouter key)

The key goes in `plugins.entries.perplexity.config.webSearch.apiKey`. Its schema type
is `["string", "object"]`, so a SecretRef also works, and its hint is
`sensitive: true`. `config.get` returns the value as `__OPENCLAW_REDACTED__`.
Optional keys are `webSearch.baseUrl` and `webSearch.model`. With the plugin
loaded, an `sk-or-...` key plus `provider: "perplexity"` is accepted.

Per the plugin source, a configured `sk-or-` key selects the chat-completions
transport with base URL `https://openrouter.ai/api/v1` and model
`perplexity/sonar-pro`. Searches are billed to the OpenRouter account. This path
does not support `max_tokens`, `max_tokens_per_page` and other native Search API
filters.

The plugin also reads the environment variables `PERPLEXITY_API_KEY` and
`OPENROUTER_API_KEY`. `runtimeEnvironment` passes neither to the Gateway, so
AgentPier should use the plugin configuration.

The end-to-end request could not be tested locally. A local `baseUrl` did not
receive a request, presumably because the plugin's trusted endpoint guard blocks
loopback hosts, so the tool returned `provider_error`.

```json5
{
  plugins: {
    allow: [/* ... */ "perplexity"],
    load: { paths: ["<runtime>/app/node_modules/@openclaw/perplexity-plugin"] },
    entries: { perplexity: { config: { webSearch: { apiKey: "<openrouter key>" } } } },
  },
  tools: { web: { search: { provider: "perplexity" } } },
}
```

### (c) Brave

The key goes in `plugins.entries.brave.config.webSearch.apiKey` (string or
SecretRef, `sensitive: true`, redacted by `config.get`). The plugin also reads the
`BRAVE_API_KEY` environment variable, which `runtimeEnvironment` does not pass.
Optional keys are `webSearch.mode` (`web` or `llm-context`) and `webSearch.baseUrl`.

This was verified end to end against a local fake with `baseUrl` set to
`http://127.0.0.1:<port>`. The plugin sent
`GET /res/v1/web/search?q=...&count=5` with header
`X-Subscription-Token: <configured key>`, and `web_search` returned the fake result.
Setting `provider: "brave"` without a key is also accepted. The configuration has
the same shape as (b), with `brave` in place of `perplexity`.

With the Brave key in the [key vault](ssh-access.md#service-keys-in-the-vault),
AgentPier compiles `webSearch.apiKey` as the Gateway's access token and
`webSearch.baseUrl` as its loopback service door,
`http://127.0.0.1:<broker port>/svc/brave`, which passes `GET /res/v1/web/search`
and `/res/v1/llm/context` and adds the key
([ADR 0014](adr/0014-agent-service-keys-in-the-vault.md)). That `webSearch.baseUrl` is
read was checked for OpenClaw 2026.11.13 while planning. The compiled contract has an
opt-in case ("a Brave key in the key vault searches through a loopback door address")
that the contract cases of the `Assistant runtime` workflow passed against a loopback
fake (run 48272785381, 2026-12-09, Linux, the pinned OpenClaw of that workflow): the
bundled Brave plugin sends a search to a loopback `http:` base URL. That is not a run
through the real service door, a real vault daemon or Brave. Hermes
agents search Brave in that mode through AgentPier's own `agentpier-brave` backend
([Hermes runtime](hermes-runtime.md#web-search)), checked against the rows of Hermes
0.23.5's `brave-free` by reading its source.

### (d) Web fetch SSRF policy

`tools.web.fetch.ssrfPolicy` accepts these keys:

- `dangerouslyAllowPrivateNetwork`
- `allowRfc2544BenchmarkRange`
- `allowIpv6UniqueLocalRange`
- `allowedHostnames`
- `blockedHostnames`

Private targets are blocked by default. AgentPier compiles
`{ dangerouslyAllowPrivateNetwork: false }`, and the compiled contract asserts that
`web_fetch http://127.0.0.1:<port>/` fails before any request reaches the server.
The tool result has `status: "error"` and contains
`Blocked hostname or private/internal/special-use IP address`. In a probe, the same
explicit `false` still fetched `https://example.com/`.

### (e) Browser

The verified block:

```json5
browser: {
  enabled: true,
  defaultProfile: "openclaw",
  evaluateEnabled: false,
  allowSystemProfileImport: false,
  headless: true,
  executablePath: "<detected Chromium-based browser>",
  // Since AGENTPIER-240 also the anti-throttling flags (see "Visible window"),
  // since 2.15.0 no self-reloading error page (see "Reproducing the boundary").
  extraArgs: [
    "--use-mock-keychain",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    "--disable-auto-reload",
  ],
  profiles: {
    user: { driver: "openclaw", cdpPort: gatewayPort + 12 },
    chrome: { driver: "openclaw", cdpPort: gatewayPort + 13 },
    // Since 2026-10-17: member slots from + 14, one profile per agent from + 20.
    "member-1": { driver: "openclaw", cdpPort: gatewayPort + 14, headless: true },
    "agent-<id>": { driver: "openclaw", cdpPort: gatewayPort + 20, headless: true },
  },
  // ssrfPolicy: omit, or only allowedHostnames/blockedHostnames
}
```

Findings:

- **Implicit `user` and `chrome` profiles.** The bundled plugin always adds a
  `user` profile (`driver: "existing-session"`, which attaches to the signed-in
  Chrome through Chrome DevTools MCP) and a `chrome` profile
  (`driver: "extension"`). This happens unless the configuration defines profiles
  with these names. The model can select either one with `profile: "user"`. Without
  the override, `action: "status", profile: "user"` reported `running: true`.
  Redefining both as managed `openclaw` profiles on their own CDP ports removes the
  path to the user's browser. OpenClaw derives the CDP range from the Gateway port:
  control port = `gatewayPort + 2`, first CDP port = `gatewayPort + 11`. The
  contract asserts that every listed profile has `driver: "openclaw"`.
- **`allowSystemProfileImport: false`.** The tool exposes `action: "importprofile"`,
  which copies cookies from a macOS Chrome-family system profile. With the flag set
  to `false`, the tool answers `system profile import is disabled`. Since 2026-10-17
  AgentPier's tool guard refuses the action before OpenClaw sees it, as the contract
  asserts; the flag stays as a second line.
- **`ssrfPolicy`.** The default (no `ssrfPolicy`) already blocks `127.0.0.1`,
  `localhost` and `10.0.0.0/8` with `browser navigation blocked by policy`, which the
  compiled contract asserts. Do not
  set `dangerouslyAllowPrivateNetwork: false` explicitly. That switches the policy
  into strict mode, which needs Playwright to inspect redirects. Local managed
  profiles do not have that, so every `http(s)` navigation fails with
  `strict browser SSRF policy requires Playwright-backed redirect-hop
inspection`. These are historical 2026.9.8 observations; the 2026.10.7 source
  also selects Playwright for headless managed profiles. See
  [Internal host exceptions](#internal-host-exceptions) for current limitations.
  `allowedHostnames: ["127.0.0.1"]` allows a host on its own; a
  hand-patched probe used this to open a local page and read its marker from a
  snapshot. AgentPier compiles no `ssrfPolicy`.
- **Isolation.** The `openclaw` profile keeps its data in
  `<state>/browser/openclaw/user-data` inside the Gateway's data directory, which
  the compiled contract asserts. `action: "stop"` ends Chrome. `headless: true` keeps a
  window from appearing on the desktop. Without it, macOS launches a visible
  window.
- **`plugins.allow`.** An explicit root `browser` block activates the bundled
  browser plugin even under a restrictive `plugins.allow`. This was verified at
  startup with `allow: ["memory-core"]`, where `browser` was offered and answered.
  A plugin from `plugins.load.paths` was also active without an allow entry. Adding
  `browser` and the search plugin id to `allow` is still recommended: it is
  explicit, and it silences the warning
  `OpenClaw can't verify where this plugin came from`.
- **`evaluateEnabled: false`** is accepted and stored. The tool schema does not
  offer `act` with `kind: "evaluate"`, so the call fails validation.
- **Documents.** `pdf` and `view_image` appear only when the model can take images
  (`input: ["text", "image"]`). The custom fixture provider also needs
  `agents.defaults.pdfModel` (or `imageModel`) before `pdf` is offered.

### (f) Reload kinds

`config.schema.lookup` reports `reloadKind: "hot"` for these paths:

- `tools.web.search.provider`, `tools.web.search.enabled`,
  `tools.web.search.maxResults`
- `tools.web.fetch` and all its children, including `ssrfPolicy.*`
- `browser.enabled`, `browser.executablePath`, `browser.defaultProfile`,
  `browser.evaluateEnabled`, `browser.allowSystemProfileImport`,
  `browser.headless`, `browser.profiles`, `browser.ssrfPolicy.*`
- `plugins.allow`, `plugins.load.paths`, `plugins.entries.*`, including each
  provider's `config.webSearch.*`
- `tools.allow`, `agents.defaults.pdfModel`

The lookup is not the whole story:

- With no `plugins.allow` (AgentPier's default configuration), live patches of the
  browser block and of `plugins.load.paths` take effect without a restart.
- Under a restrictive `plugins.allow` (AgentPier's team configuration), a live patch
  that enables the browser (`browser.enabled`, `browser.headless`,
  `browser.executablePath`) logs `config change requires gateway restart`. The next
  `config.patch` then fails with `UNAVAILABLE`: `config.patch persisted ..., but a
recovery restart is required`. The Gateway restarts, and `RuntimeSupervisor`
  recompiles the configuration.
- Once the browser is active from startup, a live change of `browser.ssrfPolicy`
  stays hot.

AgentPier should therefore compile these sections into the startup configuration
and restart the Gateway when they change, rather than relying on live patches.

These measurements are from 2026.9.8. Since 2026-10-23 (AGENTPIER-202) a start compiles
every section the runtime can serve, whether an agent uses it yet or not: the browser
block with the member slots, the search provider's plugin, `web-readability`, `document-extract` with
the PDF fallback or its placeholder, and the image model. The global `tools.allow` is only an upper bound;
each agent's entry names its own tools. Switching web search, web pages, the browser,
its visible window, PDFs or images for one agent then changes only that agent's entry
and its own `browser.profiles.<agent>` entry. `BrowserProfileSync` patches the profile
live; an agent keeps its CDP port and a new one takes the lowest free port.

`tests/integration/assistant-web-tools-live-contract.test.js` verifies this on
2026.10.3 under the team plugin's restrictive `plugins.allow`. The Gateway starts
with no agent using a web capability. The test switches web search, web pages, PDFs
and the browser on for one agent. The agent is offered all four tools. A browser
`start` runs on the agent's live-added profile. Switching off removes the profile.
The same Gateway process serves every step, and its log has no `requires gateway
restart` line. The test runs with the other web tools contracts (see
[Running the contracts](#running-the-contracts)) and in the `native-contracts` job.

`tests/integration/assistant-browser-upload-contract.test.js` drives a real browser
upload on 2026.10.7 ([browser uploads](assistant-gateway.md#browser-uploads)). It
stages a workspace file for one agent and a project file for another, fills a blank
page of the agent's browser with a file input over CDP (OpenClaw keeps local test
servers closed to the agent's browser), and calls the browser tool's `upload` with
`element`. The other agent's staged file and the project file named directly are
refused by the tool guard with their reasons; the agent's own staged file is accepted
by OpenClaw and reaches the page with its name, size and content. The plugin's
outcome report records that upload once as `uploaded`, and a clean stop removes every
staged file.
Enabling the browser block itself live (a browser installed after the start) was not
measured again. AgentPier keeps that case, a changed search provider or key and a
changed PDF fallback model on the [pending restart](assistant-gateway.md#pending-restart).

## Visible window

`tests/integration/assistant-browser-window-contract.test.js` (AGENTPIER-240) starts
one agent's **visible** browser through the real Gateway, the way the owner's
**Start browser** in the live view does (`AgentBrowsers.ownerStart`), and checks the
state AgentPier leaves it in. Unlike the other web tools contracts it opens a real
window: on macOS it lands parked in the bottom-right corner of the screen, on a Linux
runner without a display the contract starts a private Xvfb (the `native-contracts`
job installs `xvfb` when the image lacks it). Use a browser app other than the one
you work in (`AGENTPIER_TEST_BROWSER_PATH`, for example Playwright's Chrome for
Testing), so its window never mixes with yours.

- OpenClaw asks a browser it just launched once, for 1.5 s, whether it owns its port,
  and stops one too busy to answer ("did not own its CDP endpoint", seen on a macOS
  runner). **Start browser** then starts it once more; a second refusal is reported.
- The window keeper parks the fresh launch's window: it stays `normal` (never
  `minimized`), and parked it does not count as the owner's window.
- Chrome runs with the three anti-throttling flags from `extraArgs`, read from the
  process list (CDP returns the command line only with `--enable-automation`).
- On a page of 400 rows (a link, a button, a field and text each), the page is
  `visible`, renders at least 20 animation frames a second (counted from its first
  frame, the best of up to three one-second windows, so one slow frame is not read as
  throttling; a probe without any frame in eight seconds runs once more, as a hidden
  or throttled page stays without frames while a stalled compositor catches up),
  20 timers of 50 ms take less than five seconds, and OpenClaw's
  `GET /snapshot` (`browser.request`) answers in less than ten seconds, half of its
  browser client's 20-second budget.
  The same holds after the keeper's CDP session, and with it its focus emulation,
  is gone, as after an AgentPier restart.
- **Stop browser** (`AgentBrowsers.ownerStop`) ends the browser: OpenClaw then
  reports it not running.

On 2026-10-25 it passed on macOS arm64 (Darwin 25.5) against the
`2026.10.7-node26.12.1-darwin-arm64-lockaba8ef1b9a94` runtime with Playwright's
Chrome for Testing 156: the cold start took about 11 s, the parked window got 42 to 45
animation frames a second and snapshots answered in 50 to 250 ms, with and without the
keeper. The first launch of a new profile showed that OpenClaw 2026.10.7 starts a
bootstrap browser and ends it at once; the keeper now waits for the real one. A
manual probe of the same Chrome showed why minimizing had to go: a minimized window
without focus emulation reported `hidden`, painted no animation frames, and both
`Accessibility.getFullAXTree` and `Page.captureScreenshot` hit a 20-second timeout,
also with the anti-throttling flags.

## Global private network access

The owner may explicitly enable **Allow private networks for all agent browsers**
under **agent settings › Capabilities › Agent browser**. Default: off. The setting
uses the pinned runtime's supported root browser policy:

```json
{ "ssrfPolicy": { "dangerouslyAllowPrivateNetwork": true } }
```

This is intentionally broad: it admits private, loopback, link-local and cloud
metadata destinations for every agent browser, including permanent delegated team
members and redirects. The confirmation names this scope. It does not disable the
Chromium sandbox, merge browser profiles or change `tools.web.fetch.ssrfPolicy`.
No host allowlist or per-agent network permission is claimed.

The owner-only, origin-checked `GET/PUT /api/assistant-browser-network` endpoint
accepts a boolean `allowPrivateNetwork` and a revision. Persistence, audit and
pending restart are described in [Browser isolation](assistant-gateway.md#browser-isolation).
The running snapshot reports `active` independently of the saved value (null while
the runtime is not ready). Revocation is pending until restart, not immediate.
The next start omits the policy when off and restores default navigation checks.

`assistant-browser-host-policy-contract.test.js` executes the pinned runtime's
schema and navigation functions. Real sandboxed Chromium follows the compiled
opt-in through a local redirect in two isolated contexts; closing those contexts
and applying the compiled off-policy blocks a new direct request. Injected DNS
answers qualify RFC1918, loopback, link-local and metadata admission without
contacting real services. Unit tests cover defaults, persistence, revision conflicts,
unchanged fetch policy and pending activation/revocation. Blackbox tests cover owner
access, foreign origins and audit records; the English UI test covers confirmation,
cancellation and saved-versus-active status, with a screenshot attachment.

A second contract uses the production service graph and a real isolated Gateway:
the owner saves the setting through HTTP, the pending restart activates it, a local
page loads, and revocation restarts the Gateway again. It verifies the old browser
has stopped and direct private navigation is denied before another request. No
live model is called. Forced-process crash cleanup and real deployment login are
not exercised.
Public hostname compatibility is covered with fixture DNS rather than a live site.
The historical exact-host qualification below remains relevant to the default mode;
disabling broad access does not turn the native browser policy into an egress firewall.

## Internal host exceptions

Qualified on 2026-10-28 against the installed, pinned **OpenClaw 2026.10.7**,
dependency lock `aba8ef1b9a94`, using its distributed executable JavaScript. An
internal hostname failing with `browser navigation blocked by policy` after a
successful browser start is consistent with the default DNS/address policy. This
qualification does not contact the reported deployment or attempt a login.

**Exact-host releases remain unsupported.** The runtime cannot meet per-agent host
isolation (2026.11.6 does deny redirects before their request, point 5). The global private-network opt-in below
is a different, explicitly broader owner permission; it does not provide these
exact-host guarantees.

The actual policy chain is:

1. AgentPier's `AgentBrowsers.policy` and the team plugin's tool guard bind a tool
   call to the calling agent's browser profile. Permanent team members retain their
   own profiles, including delegated work. This is a tool-call boundary, not an
   observer of every network request, page script or redirect.
2. AgentPier's `webToolsSections` compiles `browser.profiles` but no `ssrfPolicy`.
3. OpenClaw's `extensions/browser/src/browser/config.ts` (`resolveBrowserConfig`,
   `resolveBrowserSsrFPolicy`, `resolveProfile`) resolves one root policy. The strict
   `browser.profiles` schema rejects a profile-level `ssrfPolicy`. In
   `server-context.ts`, `getNavigationPolicy` reads `state().resolved.ssrfPolicy`
   for every profile. Unioning agents' host lists or temporarily patching that
   global policy would share permission with concurrent profiles and existing tabs.
4. `navigation-guard.ts` calls `resolvePinnedHostnameWithPolicy`. An exact
   `allowedHostnames` entry admits an RFC1918 answer; another hostname or subdomain
   remains denied. A trusted ordinary hostname resolving to loopback, link-local
   or the tested metadata address remains denied. Explicit loopback hostnames are
   a separate upstream exception and must never be accepted as product grants.
5. `pw-tools-core.interactions.navigation.ts` guards document navigation. Since
   OpenClaw 2026.11.6 its navigation authority fence checks every Chromium redirect
   hop before the request: in the real-browser fixture, a 302 from an explicitly
   allowed loopback literal to a second, unlisted loopback hostname (`localhost`)
   is refused without reaching it (2026.11.3 reached it **before**
   `assertPageNavigationCompletedSafely` rejected the result). The policy is still
   one global policy (point 3), so this does not give per-agent host isolation.
   The action-scoped document guards also do not establish continuous enforcement
   for all subresources, service workers and idle tabs.

Setting `dangerouslyAllowPrivateNetwork: false` is not a fix. It requires redirect
inspection, and rejects ordinary public hostname URLs unless explicitly listed
(the error requires an IP-literal URL because browser DNS rebinding protection is
unavailable). The 2026.10.7 headless managed path can select Playwright, so the old
claim that explicit false makes _every_ navigation fail is no longer accurate.
The browser's DNS check is not proof that Chromium connects to the checked address.

### Reproducing the boundary

With the runtime environment from [Running the contracts](#running-the-contracts):

```sh
node --test tests/integration/assistant-browser-host-policy-contract.test.js
```

The contract loads the pinned runtime's real schema, configuration resolver and
navigation functions. It checks profile-policy rejection, default private denial,
exact-host matching, special-address denial and the public-host strict-mode
regression. A real headless Chromium with `chromiumSandbox: true` verifies direct
denial and counts requests at a denied redirect target. Only disposable loopback
HTTP fixtures are contacted; DNS-only cases inject fixture answers. No credentials,
live models, user profiles, running Gateway configuration or deployment are used.
The exact-host cases qualify the runtime boundary; the broader global opt-in has
separate acceptance cases in the same contract. Public-site compatibility here is a policy check with fixture DNS, not a
live public-site browser test.

The browser launches with the `extraArgs` AgentPier compiles. OpenClaw's navigation
guard removes its request route as soon as a denied navigation fails and closes the
blocked tab afterwards. Chromium's network error page reloads itself about a second
later; when closing the tab took longer (seen on a busy macOS runner), the reload
reached the private address unchecked. Every agent browser therefore starts with
`--disable-auto-reload` (`policyGuardArgs` in `chromium-launch.js`, also for Hermes
and the launch check), and the contract keeps an aborted navigation's error page open
without a route for three seconds and counts no request.

### Requirements for a future exact-host solution

A suitable runtime change must provide a browser-profile policy enforced before
connections, with checked DNS addresses bound to those connections. A dedicated
browser network boundary per agent (for example an enforced egress proxy with
direct egress prevented) is an alternative; merely passing a proxy flag or adding
a URL check to the tool guard is insufficient. Provision any required component
through both installation and update paths, and qualify sandboxed Chromium on the
supported platforms before enabling the UI.

The resulting owner-only setting must validate exact canonical DNS hostnames,
reject wildcards, URL syntax, IP literals and special targets, and keep loopback,
link-local and metadata addresses denied even after DNS changes. Store grants per
permanent agent; delegation must select the recipient's grants, never the caller's
union. Keep browser grants separate from `web_fetch`, shell and other tools.
Enforcement must cover every redirect hop and page-initiated connection, including
new windows and background workers. Tests must count denied-target requests, not
just assert a tool error, and include public sites and DNS rebinding fixtures.

Owner changes need a visible audit record containing actor, agent, host and change,
without credentials or URL query strings. Revocation must deny new connections and
quiesce/close the affected browser's tabs, workers and connections before reporting
the new policy active. The UI must distinguish saved/pending settings from the
enforced generation, including any required browser or runtime restart. This
lifecycle and concurrent permanent-team delegation require acceptance tests before
the host-release control can safely ship.

## Boundaries

- The combination of a search plugin and the browser with the team plugin's
  restrictive allow list is covered for DuckDuckGo only. Perplexity and Brave are
  covered one at a time without the team allow list; their compiled form differs
  only by the key entry.
- A runtime installed before the plugins were bundled (lock `93bd048153fd`, or a
  2026.9.7 installation, which is no longer a rollback target) has none; its descriptor reports `searchPlugins: {}`
  and AgentPier withholds web search.
- No real search API was called. One early probe incidentally ran a real DuckDuckGo
  search, which is not repeated.
- The Perplexity key and transport were verified through configuration acceptance
  and the plugin source, not with a request.
- `pdf` is covered with the extraction path of custom providers, with and without
  image input; native PDF input (Anthropic, Google) is not exercised. The ChatGPT
  account read path is unqualified natively: OpenClaw 2026.10.7 drops the account
  profile from the pdf tool's model, so with several signed-in accounts any of them
  may read (see [PDF reading](assistant-gateway.md#pdf-reading-2026-10-19)).
- Headless Linux Chrome without `noSandbox` is unverified on hosted runners (see
  [continuous integration](#continuous-integration)).
- The browser plugin's bundled `browser-automation` skill is skipped in the
  temporary data directory (`symlink prefix resolves outside the root ancestry`).
