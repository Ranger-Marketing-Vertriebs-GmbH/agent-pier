# Agents' own Telegram bots: qualification

An agent can get its own Telegram bot for other people (AGENTPIER-26). OpenClaw
runs the bot natively inside the agents' Gateway; AgentPier stores the token and the
allowed people and compiles them at each Gateway start
(`server/features/assistants/runtimes/openclaw/openclaw-config/telegram-senders.js`); changed allowed
people reach the running Gateway live (AGENTPIER-52). The owner's own
AgentPier bot (`server/features/assistant-channels/`) is unchanged and separate.

## Evidence

`tests/integration/assistant-telegram-senders-contract.test.js` drives AgentPier's
compiled path on OpenClaw 2026.9.8 (`AGENTPIER_TELEGRAM_SENDERS_CONTRACT_RUNTIME`).
Telegram is a loopback Bot API (`tests/helpers/assistant-telegram-fakes.js`) reached
through `channels.telegram.apiRoot`; Deepgram is a loopback `/listen` endpoint. No
request leaves the machine. The contract verifies:

- **One account per agent.** `channels.telegram.accounts.<runtime agent id>` with a
  top-level binding `{ agentId, match: { channel: "telegram", accountId } }` routes
  the bot's messages to that agent. A loopback `apiRoot` needs no private-network
  opt-in.
- **Allowlist.** `dmPolicy: "allowlist"` with numeric `allowFrom` admits only those
  senders; a sender allowed on another agent's bot is ignored without a reply and
  never reaches the model. The channel root stays `dmPolicy: "disabled"` and
  `groupPolicy: "disabled"`.
- **One conversation per sender.** `session.dmScope: "per-account-channel-peer"`
  gives `agent:<agent>:telegram:<account>:direct:<user id>` sessions.
- **No commands.** `commands.allowFrom: { telegram: [] }` refuses `/status`, `/new`,
  `/think` and `/model` before the model. Without it, an allowed sender got the
  status report (model, auth mode, session key), changed the thinking level and
  reset the session.
- **No AgentPier tools.** The team plugin's tools answer `FORBIDDEN` for these turns:
  their session keys belong to no AgentPier conversation (`team-bridge.js`).
- **Voice notes.** With `tools.media.models: [{ provider: "deepgram", ... }]`,
  `tools.media.audio.enabled: true` and the key in `models.providers.deepgram`
  (`apiKey`, `baseUrl` and `models: []` are required for a provider without a model
  catalog), OpenClaw uploads the note to Deepgram with `Token <key>` and the speech
  settings' language, and the model receives the transcript as untrusted text.
  Without a key, `tools.media.audio.enabled: false` keeps notes untranscribed (no
  local fallback).
- **No session tools.** An agent with a bot is not offered `session_status` (or any
  other session tool), so a sender cannot get the status card or reach other
  sessions of the agent; the owner's other agents keep it.
- **No group chats.** A supergroup message, even from an allowed person, never
  reaches the agent and gets no reply.
- **Bad tokens never stop the Gateway.** A token Telegram rejects (401, for example
  after BotFather `/revoke`) and a second poller of a bot (409) leave the Gateway,
  the owner's agents and the other bots running; the section shows the bot's error.
- **Live allowlists.** `tests/integration/assistant-telegram-senders-live-contract.test.js`
  (same runtime variable) removes and adds a person through `config.patch`: the
  same Gateway process keeps running and polling, the removed person's next message
  is ignored without a reply and never reaches the model, and the added person's
  first message is answered. The pinned runtime's Telegram plugin declares
  `channels.telegram.accounts.*.allowFrom` (with `dmPolicy`, `groupPolicy` and a
  few others) as a no-op reload prefix: the runtime config snapshot is replaced and
  the allowlist is read again at the next inbound message, without restarting the
  channel. Any other `channels.telegram` path restarts the Telegram channel, and a
  change to `plugins.allow` reloads the plugin runtime. The patch needs
  `replacePaths` for each `allowFrom`: a JSON merge patch cannot shorten an array,
  and without it the contract's removal did not apply live.
- The owner's AgentPier conversations keep working, including a team proposal while
  bots are compiled; raising the shell level of an agent with a bot is refused, a
  removed bot is no longer polled after the restart, and neither the tokens nor the
  Deepgram key appear in the Gateway logs.

Facts found while qualifying:

- OpenClaw refuses the whole configuration (`bindings[0].agentId: Unknown agent id`)
  when a binding names an agent it does not define. The compiler therefore compiles
  a bot only for agents present in the configuration's agent entries; a bot saved for
  an agent before its first apply waits for the next start (the section offers
  "Apply now").
- The loopback Deepgram fake needs `models.providers.deepgram.request.
allowPrivateNetwork: true`; production compiles Deepgram's public base URL and
  sets it only for a Deepgram key in the key vault (below). The test seams
  (`apiRoot`, Deepgram base URL) are constructor options of `TelegramSenders`, never
  stored settings.

## Key vault

With the [key vault](ssh-access.md#service-keys-in-the-vault), a bot token or the
Deepgram key that the vault holds compiles to AgentPier's loopback service door
([ADR 0014](adr/0014-agent-service-keys-in-the-vault.md)); a token or key that is
still a file compiles exactly as above. `D` is `http://127.0.0.1:<broker port>` and
`T` the Gateway's access token (holder `model:gateway`):

- **Per account**, so a bot whose token is still a file keeps Telegram's own
  address: `channels.telegram.accounts[id].apiRoot` is `D/svc/telegram` and
  `botToken = "<bot id>:T"`. The bot id is the real one, so OpenClaw's update offsets
  stay keyed by it; the part after the colon is 43 characters of `[A-Za-z0-9_-]`
  instead of Telegram's 35.
- **Deepgram**: `models.providers.deepgram` with `apiKey: "T"`,
  `baseUrl: "D/svc/deepgram/v1"`, `request: { allowPrivateNetwork: true }` and
  `models: []`. In vault mode the start also removes the provider `deepgram` from each
  agent's `models.json` while the Gateway is stopped.
- **Hermes**: `.env` `TELEGRAM_BOT_TOKEN=<bot id>:T` with the agent's own token,
  `platforms.telegram.extra.base_url` `D/svc/telegram/bot` and `base_file_url`
  `D/svc/telegram/file/bot`; the Deepgram plugin's `base_url` `D/svc/deepgram/v1`
  with the token in `AUXILIARY_AGENTPIER_DEEPGRAM_API_KEY`
  ([Hermes runtime](hermes-runtime.md#telegram)).
- The door refuses `setWebhook`, `logOut` and `close`, so neither runtime may call them
  while polling.

What was verified, and with which version:

- **Hermes 0.23.5**, by reading its source (not by a run): a token with 43 characters
  after the bot id is accepted (python-telegram-bot only refuses an empty token, and
  Hermes's own patterns match it); file URLs are built from `base_file_url` as written;
  polling calls only `deleteWebhook` (webhook mode needs `TELEGRAM_WEBHOOK_URL`, which
  AgentPier never writes).
- **OpenClaw 2026.11.13**: the per-account `apiRoot` and the absence of `setWebhook`
  while polling were checked while planning.
- **By the contract cases in the `Assistant runtime` workflow, against loopback fakes**
  (run 48272785381, 2026-12-09, Linux, the pinned OpenClaw and Hermes of that workflow;
  not the real door, vault, Telegram or Deepgram): OpenClaw accepts a bot token whose
  part after the id has 43 characters and polls the account's own `apiRoot`, with no
  global `apiRoot` compiled; a voice note then reaches the Deepgram loopback address
  with the door token, so `request.allowPrivateNetwork` is honoured there; and Hermes
  runs a bot with a door-shaped token and calls none of `setWebhook`, `logOut` or
  `close` while polling, which confirms the token format and the method assumption read
  in its source.
- **Not verified by any run**: OpenClaw copying `models.providers.deepgram` into the
  agents' `models.json`; the TLS path of the WebSocket upgrade through the vault; and
  every real turn through the real door and a real vault daemon on either runtime. The
  real-runtime check list is in
  [testing](testing.md#agent-service-keys-in-the-key-vault).

## Hermes agents

A Hermes agent's bot runs on Hermes's own Telegram adapter in the agent's own process
set ([Hermes runtime](hermes-runtime.md#telegram)), with the same eligibility rules,
store and speech settings. `tests/integration/hermes-telegram-bots-contract.test.js`
(`AGENTPIER_HERMES_CONTRACT_RUNTIME`, loopback Bot API and Deepgram) verifies: an
allowed person's message is answered in the same chat; a voice note reaches Deepgram
with `Token <key>`, the speech settings' model and language, and the model gets the
transcript; a stranger, a supergroup message and a slash command never reach the
model (strangers and groups get no reply, the command is refused as admin-only);
the owner's own session keeps working; neither the token nor the key appears in the
gateway logs; and a disconnected bot is no longer polled. Allowed people and tokens
apply by restarting only that agent's set, never live.

## Boundaries

- Only personal agents without shell and without stdio MCP servers can own a bot;
  an agent with a bot cannot raise its shell level, bind a stdio server or have a
  bound server turned into one, and it cannot be archived until the bot is
  disconnected. Allowed people can read and use the agent's memory; web tools and
  remote MCP servers stay as the owner chose them.
- `tools.agentToAgent.enabled: false` while any bot is compiled; session visibility
  is owned by the proactivity work (`tools.sessions.visibility`).
- A bot id serves either the owner's AgentPier bot or one agent: both setups refuse
  the other's bot.
- Changed allowed people (`allowFrom` only, every account and token unchanged) are
  saved at once and patched into the ready Gateway with `config.patch` and
  `replacePaths` (`server/features/assistant-channels/telegram-live.js`), under the
  admission lock like the MCP live apply, and the save waits until the Gateway
  announced the written configuration. Display names live only in AgentPier and never
  reach the Gateway. A list saved while the Gateway starts is patched in once it
  answers. A refused patch leaves an addition "pending" ("Apply now" patches it
  without a restart); a refused patch that removes a person falls back to the
  automatic revocation restart, so a removed person never keeps access.
- Every other Telegram change exists only in the startup configuration: a new or
  removed bot (the first bot also enables the Telegram plugin), a replaced token, the
  last person removed (OpenClaw rejects an empty allowlist, so the account is
  dropped) and the speech key. A save that adds one of them to what the running or
  starting Gateway compiled is stored at once and leaves a
  [pending restart](assistant-gateway.md#pending-restart), like the web search
  settings. A revocation (a removed bot, a replaced token or speech key) restarts
  it at once after the owner confirmed, and is refused while agents are busy. A
  revocation that slipped past a start restarts the Gateway once it answers; additions stay
  "pending" until the owner applies them. Every
  comparison uses the agents the next start finds in `openclaw.json`, the same set
  the start compiles from, so a configured agent whose first apply never finished
  causes no restart. Each revocation gets at most one automatic restart; refusals
  (busy agents) back off from 30 seconds and stop after five attempts. A revocation
  that is still running then shows an error asking the owner to restart.
- States: `running`, `starting`, `error`, `stopped` (no Gateway), `pending` (saved,
  not in the running Gateway yet; "Apply now" patches allowed people live, restarts
  at once for a revocation and leaves a pending restart for anything else,
  `pendingLive` tells which) and `inactive` (nobody
  allowed, the agent cannot own a bot, or the agent has no Gateway entry until its
  first apply). Only the agent concerned shows a pending change.
- Tokens live in `native_telegram_credentials` (sealed in update and host backups)
  and in the private `openclaw.json` (sealed copies in backups); with the key vault,
  only the vault's reference in `native_telegram_vault_refs` and the door values
  above. Replacing or
  removing a token, and changing or removing the Deepgram key while a bot exists,
  destroys the backup keys first; a key change also asks to restart a Gateway that
  uses another key. OpenClaw's own local copies beside `openclaw.json` (`.bak*`,
  `.last-good`) can keep a removed token until they rotate; they stay in the private
  state directory. Update backups made while an earlier, since-removed bot ran keep
  that Deepgram key sealed until they expire: a later key change with no bot left
  does not destroy their keys. Answers, audit records and logs never carry a token,
  id or name.
- Deepgram's media model is global in OpenClaw: any audio reaching an agent session
  is transcribed with the owner's key while a bot with voice is compiled.
- Locking `models.providers.deepgram` also refuses overrides of the parents `models`
  and `models.providers`; such stored overrides are skipped at the next start.

## Release checklist

A release that changes the Telegram layer, `TelegramSenders`, the compiler's locked
paths or the pinned OpenClaw version must pass
`tests/integration/assistant-telegram-senders-contract.test.js` and
`tests/integration/assistant-telegram-senders-live-contract.test.js` with no skips (it
runs in the `native-contracts` CI job), together with the team, native interface and
memory contracts, which share the compiled configuration.
