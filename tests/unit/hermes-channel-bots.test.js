import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { desiredAgent } from "../../server/features/assistants/agent-desired-state.js";
import { compileHome } from "../../server/features/assistants/runtimes/hermes/hermes-config/home.js";
import {
  mergeConfig,
  readHermesConfig,
} from "../../server/features/assistants/runtimes/hermes/hermes-config/home-merge.js";
import { hermesChannels } from "../../server/features/assistants/runtimes/hermes/hermes-channels.js";
import {
  botActive,
  channelBotHome,
} from "../../server/features/assistants/runtimes/hermes/hermes-config/telegram.js";
import { fakeHermesSupervisor } from "../helpers/hermes-fake-gateway.js";
import {
  applyOwnBots,
  ownBotRead,
  ownBotStatus,
} from "../../server/features/assistant-channels/telegram-senders-own.js";

// AGENTPIER-341: an agent's own Telegram bot for other people on Hermes.

const profile = (fields = {}) => ({
  id: "a1",
  name: "Helper",
  runtime: "hermes",
  runtimeAgentId: "ap-a1",
  revision: 1,
  shell: "off",
  capabilities: { memory: true },
  ...fields,
});
const bot = {
  token: "123:bot-token",
  tokenRevision: 1,
  people: ["1001"],
  speech: { apiKey: "dg-key", model: "nova-3", language: "auto" },
};
const home = (fields, channelBot, existing) =>
  compileHome(desiredAgent(profile(fields), { channelBot }), { existing });

test("a production bot names fixed fallback addresses and the real Bot API", () => {
  const extra = readHermesConfig(home({}, bot).files["config.yaml"]).platforms.telegram
    .extra;
  assert.deepEqual(extra.fallback_ips, ["149.154.166.110", "149.154.167.220"]);
  assert.equal(extra.base_url, undefined);
});

test("a bot compiles Hermes's Telegram adapter, its access rules and Deepgram", () => {
  const compiled = home(
    {},
    { ...bot, apiRoot: "http://127.0.0.1:9", deepgram: "http://127.0.0.1:8/v1" },
  );
  const config = readHermesConfig(compiled.files["config.yaml"]);
  const extra = config.platforms.telegram.extra;
  assert.equal(config.platforms.telegram.enabled, true);
  assert.deepEqual(extra.allow_from, ["1001"]);
  assert.equal(extra.dm_policy, "allowlist");
  // Groups: a chat list nobody's chat is on; no /sethome prompt.
  assert.deepEqual(extra.allowed_chats, ["0"]);
  assert.equal(extra.guest_mode, false);
  assert.equal(config.platforms.telegram.home_channel.chat_id, "0");
  // Hermes's own seed addresses: no DNS-over-HTTPS lookup at Google or Cloudflare.
  assert.deepEqual(extra.fallback_ips, ["149.154.166.110", "149.154.167.220"]);
  assert.deepEqual(extra.allow_admin_from, ["0"]);
  assert.equal(extra.base_url, "http://127.0.0.1:9/bot");
  assert.equal(extra.base_file_url, "http://127.0.0.1:9/file/bot");
  assert.equal(config.stt.provider, "agentpier-deepgram");
  assert.deepEqual(config.stt["agentpier-deepgram"], {
    model: "nova-3",
    language: "auto",
    keyterms: ["AgentPier", "Helper"],
    base_url: "http://127.0.0.1:8/v1",
  });
  assert.deepEqual(config.plugins.enabled, ["agentpier-deepgram"]);
  for (const locked of ["session_search", "connections"])
    assert.ok(config.agent.disabled_toolsets.includes(locked), locked);
  // Secrets only in .env, never in config.yaml.
  assert.match(compiled.files[".env"], /TELEGRAM_BOT_TOKEN='123:bot-token'/);
  assert.match(compiled.files[".env"], /AUXILIARY_AGENTPIER_DEEPGRAM_API_KEY='dg-key'/);
  assert.doesNotMatch(compiled.files["config.yaml"], /bot-token|dg-key/);
  assert.ok(compiled.files["plugins/agentpier-deepgram/__init__.py"]);
});

test("without a key, people or eligibility nothing runs; an unknown bot is left alone", () => {
  const silent = home({}, { ...bot, speech: null });
  const config = readHermesConfig(silent.files["config.yaml"]);
  assert.equal(config.platforms.telegram.enabled, true);
  assert.deepEqual(config.stt, { enabled: false });
  assert.deepEqual(config.plugins.enabled, []);
  assert.ok(silent.remove.includes("plugins/agentpier-deepgram"));
  assert.doesNotMatch(silent.files[".env"], /DEEPGRAM/);

  // A removed bot (null), nobody allowed, or shell on: the adapter and secrets go.
  const before = home({}, bot).files;
  for (const [fields, channelBot] of [
    [{}, null],
    [{}, { ...bot, people: [] }],
    [{ shell: "approval" }, bot],
  ]) {
    const next = home(fields, channelBot, before);
    const c = readHermesConfig(next.files["config.yaml"]);
    assert.equal(c.platforms?.telegram, undefined);
    assert.deepEqual(c.stt, { enabled: false });
    assert.doesNotMatch(next.files[".env"] || "", /TELEGRAM_BOT_TOKEN|DEEPGRAM/);
    assert.ok(!c.agent.disabled_toolsets.includes("session_search"));
  }
  // Unknown (a start without an apply): no Telegram or stt key is touched.
  const bare = home({}, undefined, before);
  assert.equal(bare.files[".env"], undefined);
  assert.equal(
    readHermesConfig(bare.files["config.yaml"]).platforms.telegram.enabled,
    true,
  );
});

test("an unknown bot keeps the sender lock as the home had it (AGENTPIER-541)", () => {
  const disabled = (files) =>
    readHermesConfig(files["config.yaml"]).agent.disabled_toolsets;
  // The store cannot be read: the bot keeps running, so its lock stays.
  const running = home({}, bot).files;
  const unknown = home({}, undefined, running);
  for (const locked of ["session_search", "connections"])
    assert.ok(disabled(unknown.files).includes(locked), locked);
  assert.ok(unknown.config.some(([at]) => at.join(".") === "agent.disabled_toolsets"));
  // Unknown again over that home: still locked.
  const again = home({}, undefined, unknown.files);
  assert.ok(disabled(again.files).includes("session_search"));
  // A home without a bot gets no lock it never had.
  const none = home({}, null).files;
  assert.ok(!disabled(home({}, undefined, none).files).includes("session_search"));
  // The next known read without a bot lifts it.
  assert.ok(!disabled(home({}, null, unknown.files).files).includes("session_search"));
  // Connector accounts are off with or without a bot (tools.js disabledToolsets).
  assert.ok(disabled(home({}, null, unknown.files).files).includes("connections"));
});

test("an unknown bot locks a home with Telegram on that lost its lock (AGENTPIER-541)", () => {
  const read = (files) => readHermesConfig(files["config.yaml"]);
  // A home an earlier build unlocked: the bot still runs, the lock is gone.
  const running = home({}, bot).files;
  const toolsets = read(running).agent.disabled_toolsets.filter(
    (name) => !["session_search", "connections"].includes(name),
  );
  const damaged = {
    ...running,
    "config.yaml": mergeConfig(running["config.yaml"], [
      [["agent", "disabled_toolsets"], toolsets],
    ]),
  };
  assert.ok(!read(damaged).agent.disabled_toolsets.includes("session_search"));
  const healed = home({}, undefined, damaged).files;
  for (const locked of ["session_search", "connections"])
    assert.ok(read(healed).agent.disabled_toolsets.includes(locked), locked);
  // The bot's speech plugin stays enabled while the bot is unknown.
  assert.deepEqual(read(healed).plugins.enabled, ["agentpier-deepgram"]);
  // A home whose Telegram section is off gets no lock.
  const off = {
    ...damaged,
    "config.yaml": mergeConfig(damaged["config.yaml"], [
      [["platforms", "telegram", "enabled"], false],
    ]),
  };
  assert.ok(
    !read(home({}, undefined, off).files).agent.disabled_toolsets.includes(
      "session_search",
    ),
  );
});

test("the channels sub-port reports the adapter from Hermes's runtime record", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-channels-"));
  const supervisor = fakeHermesSupervisor({ agentId: "ap-a1" });
  supervisor.agentPaths = () => ({ hermesHome: dir });
  const channels = hermesChannels(supervisor);
  await supervisor.start();
  const record = (platform) =>
    fs.writeFileSync(
      path.join(dir, "gateway_state.json"),
      JSON.stringify({ platforms: platform ? { telegram: platform } : {} }),
    );
  record(null);
  assert.deepEqual(await channels.status(), { channelAccounts: { telegram: [] } });
  record({ state: "connected" });
  assert.deepEqual((await channels.status()).channelAccounts.telegram, [
    { accountId: "ap-a1", running: true, connected: true, lastError: null },
  ]);
  record({ state: "fatal", error_code: "telegram_token_invalid" });
  assert.equal(
    (await channels.status()).channelAccounts.telegram[0].lastError,
    "telegram_token_invalid",
  );
  await supervisor.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the bot store reads into the agent's apply; saves apply its own set", async () => {
  const agent = profile();
  const applied = [];
  const senders = {
    store: {
      compiled: () => [
        {
          assistantId: "a1",
          botId: "123",
          token: "123:t",
          tokenRevision: 2,
          people: ["7"],
        },
      ],
      list: () => [{ assistantId: "a1" }],
    },
    speech: {
      acquire: () => ({
        apiKey: "k",
        keyRevision: 1,
        model: "nova-3",
        language: "en",
        release() {},
      }),
    },
    apiRoot: "http://fake",
    deepgram: null,
    warn: () => {},
    stdioAgents: () => new Set(),
    sshAgents: () => new Set(),
    assistants: {
      store: {
        getAssistant: (id) => (id === "a1" ? agent : { id, runtime: "openclaw" }),
      },
      config: { apply: async (id) => applied.push(id), applying: () => false },
    },
    runtimeFor: () => ({
      host: { ready: () => true },
      channels: {
        status: async () => ({
          channelAccounts: {
            telegram: [{ running: true, connected: true, lastError: null }],
          },
        }),
      },
    }),
  };
  assert.deepEqual(ownBotRead(senders, agent), {
    token: "123:t",
    tokenRevision: 2,
    people: ["7"],
    speech: { apiKey: "k", model: "nova-3", language: "en" },
    apiRoot: "http://fake",
  });
  assert.equal(ownBotRead(senders, { id: "other" }), null);
  await applyOwnBots(senders, ["a1", "o1"]);
  assert.deepEqual(applied, ["a1"]);
  assert.deepEqual(await ownBotStatus(senders, agent, { people: [{ id: "7" }] }), {
    state: "running",
  });
  assert.deepEqual(await ownBotStatus(senders, agent, { people: [] }), {
    state: "inactive",
  });
  senders.assistants.config.applying = () => true;
  assert.deepEqual(await ownBotStatus(senders, agent, { people: [{ id: "7" }] }), {
    state: "pending",
  });
});

// A bot token or Deepgram key the key vault holds (Task 11 of the service keys plan):
// the agent's own door values, the synthetic door token of the golden fixtures.
const DOOR_TOKEN = "T".repeat(43);
const DOOR = "http://127.0.0.1:9";
const BOT_ID = "7000000001";
const doorBot = (fields = {}) => ({
  token: [BOT_ID, DOOR_TOKEN].join(":"),
  tokenRevision: 2,
  people: ["1001"],
  speech: null,
  apiRoot: `${DOOR}/svc/telegram`,
  ...fields,
});
const envLines = (text) => (text || "").split("\n").filter(Boolean);

test("a door bot compiles <botId>:T, base_url D/svc/telegram/bot and base_file_url D/svc/telegram/file/bot", () => {
  const compiled = home({}, doorBot());
  const extra = readHermesConfig(compiled.files["config.yaml"]).platforms.telegram.extra;
  assert.equal(extra.base_url, `${DOOR}/svc/telegram/bot`);
  assert.equal(extra.base_file_url, `${DOOR}/svc/telegram/file/bot`);
  assert.ok(
    envLines(compiled.files[".env"]).includes(
      `TELEGRAM_BOT_TOKEN='${[BOT_ID, DOOR_TOKEN].join(":")}'`,
    ),
  );
  assert.doesNotMatch(compiled.files["config.yaml"], new RegExp(DOOR_TOKEN));
});

test("door speech compiles the Deepgram key env as T and stt base_url D/svc/deepgram/v1", () => {
  const speech = {
    apiKey: DOOR_TOKEN,
    baseUrl: `${DOOR}/svc/deepgram/v1`,
    model: "nova-3",
    language: "de",
  };
  const compiled = home({}, doorBot({ speech }));
  const config = readHermesConfig(compiled.files["config.yaml"]);
  assert.equal(config.stt["agentpier-deepgram"].base_url, `${DOOR}/svc/deepgram/v1`);
  assert.ok(
    envLines(compiled.files[".env"]).includes(
      `AUXILIARY_AGENTPIER_DEEPGRAM_API_KEY='${DOOR_TOKEN}'`,
    ),
  );
  // A test seam's Deepgram URL yields to the door's.
  const seam = home({}, doorBot({ speech, deepgram: "http://127.0.0.1:8/v1" }));
  assert.equal(
    readHermesConfig(seam.files["config.yaml"]).stt["agentpier-deepgram"].base_url,
    `${DOOR}/svc/deepgram/v1`,
  );
});

// The bot store and speech key as ownBotRead reads them, with a fake ServiceAccess.
function ownBotSenders({
  vault = true,
  speechVault = true,
  door = true,
  bot = true,
  people = ["7"],
}) {
  const grants = [];
  const doors = [];
  const access = {
    door: (holder) => {
      doors.push(holder);
      if (door === "throws") throw Error("the token could not be written");
      return door
        ? { token: DOOR_TOKEN, url: (service) => `${DOOR}/svc/${service}` }
        : null;
    },
    grantGroup: (holder, group, names) => grants.push([holder, group, names]),
  };
  const account = {
    assistantId: "a1",
    botId: BOT_ID,
    ...(vault ? { vault: true } : { token: [BOT_ID, "file-token"].join(":") }),
    tokenRevision: 3,
    people,
  };
  const stdio = new Set();
  const senders = {
    store: { compiled: () => (bot ? [account] : []) },
    speech: {
      acquire: () => ({
        ...(speechVault ? { vaultRef: "ref-1" } : { apiKey: "spoken-words-for-a-test" }),
        keyRevision: 1,
        model: "nova-3",
        language: "en",
        release() {},
      }),
    },
    warn: () => {},
    stdioAgents: () => stdio,
    sshAgents: () => new Set(),
    assistants: { models: { serviceAccess: access } },
  };
  return { senders, grants, doors, stdio };
}

test("ownBotRead grants the agent its bot and deepgram, and nothing without a bot", () => {
  const agent = profile();
  const holder = "model:agent:a1";
  const all = ownBotSenders({});
  const read = ownBotRead(all.senders, agent);
  assert.deepEqual(read, {
    token: [BOT_ID, DOOR_TOKEN].join(":"),
    tokenRevision: 3,
    people: ["7"],
    speech: {
      apiKey: DOOR_TOKEN,
      model: "nova-3",
      language: "en",
      baseUrl: `${DOOR}/svc/deepgram/v1`,
    },
    apiRoot: `${DOOR}/svc/telegram`,
  });
  assert.deepEqual(all.doors, [holder]);
  assert.deepEqual(all.grants, [[holder, "bot", [`t-${BOT_ID}`, "deepgram"]]]);
  // Grants shrink: the token back in its file, then the speech key too, then no bot.
  const fileBot = ownBotSenders({ vault: false });
  assert.equal(
    ownBotRead(fileBot.senders, agent).token,
    [BOT_ID, "file-token"].join(":"),
  );
  assert.deepEqual(fileBot.grants, [[holder, "bot", ["deepgram"]]]);
  const files = ownBotSenders({ vault: false, speechVault: false });
  assert.equal(ownBotRead(files.senders, agent).speech.apiKey, "spoken-words-for-a-test");
  assert.deepEqual(files.grants, [[holder, "bot", []]]);
  const none = ownBotSenders({ bot: false });
  assert.equal(ownBotRead(none.senders, agent), null);
  assert.deepEqual(none.grants, [[holder, "bot", []]]);
  // Another agent's read grants that agent, never a1's bot.
  const other = ownBotSenders({});
  assert.equal(ownBotRead(other.senders, { id: "b2" }), null);
  assert.deepEqual(other.grants, [["model:agent:b2", "bot", []]]);
  // A grant that throws never fails the read.
  const failing = ownBotSenders({});
  failing.senders.assistants.models.serviceAccess.grantGroup = () => {
    throw Error("disk full");
  };
  assert.equal(ownBotRead(failing.senders, agent).token, [BOT_ID, DOOR_TOKEN].join(":"));
});

test("a bot in the vault without a door is not run", () => {
  const { senders, grants } = ownBotSenders({ door: false });
  const read = ownBotRead(senders, profile());
  assert.equal(read.token, undefined);
  assert.equal(read.speech, null);
  assert.deepEqual(grants, [["model:agent:a1", "bot", []]]);
  const compiled = channelBotHome(desiredAgent(profile(), { channelBot: read }));
  assert.equal(botActive(desiredAgent(profile(), { channelBot: read })), false);
  assert.equal(compiled.senders, false);
  assert.deepEqual(compiled.env, {});
});

test("ownBotRead grants only what the home compiles: an active bot and its door speech", () => {
  const holder = "model:agent:a1";
  // Not eligible (shell on): the home compiles no bot, so the door grants none.
  const shell = ownBotSenders({});
  ownBotRead(shell.senders, profile({ shell: "approval" }));
  assert.deepEqual(shell.grants, [[holder, "bot", []]]);
  // Eligible, but nobody allowed: not compiled either.
  const nobody = ownBotSenders({ people: [] });
  ownBotRead(nobody.senders, profile());
  assert.deepEqual(nobody.grants, [[holder, "bot", []]]);
  // An active bot whose speech key is a file: its bot alone.
  const fileSpeech = ownBotSenders({ speechVault: false });
  ownBotRead(fileSpeech.senders, profile());
  assert.deepEqual(fileSpeech.grants, [[holder, "bot", [`t-${BOT_ID}`]]]);
  // The same agent becomes ineligible (a stdio MCP server): the grant it had goes.
  const later = ownBotSenders({});
  ownBotRead(later.senders, profile());
  assert.deepEqual(later.grants.at(-1), [holder, "bot", [`t-${BOT_ID}`, "deepgram"]]);
  later.stdio.add("a1");
  ownBotRead(later.senders, profile());
  assert.deepEqual(later.grants.at(-1), [holder, "bot", []]);
});

test("eligibility facts that cannot be read grant nothing and fail nothing", () => {
  const holder = "model:agent:a1";
  for (const broken of [
    (senders) =>
      (senders.stdioAgents = () => {
        throw Error("the MCP store cannot be read");
      }),
    (senders) =>
      (senders.sshAgents = () => {
        throw Error("the access store cannot be read");
      }),
    (senders) => delete senders.stdioAgents,
    (senders) => delete senders.sshAgents,
  ]) {
    const read = ownBotSenders({});
    broken(read.senders);
    assert.equal(ownBotRead(read.senders, profile()).people.length, 1);
    assert.deepEqual(read.grants, [[holder, "bot", []]]);
  }
});

test("a door that throws compiles no door bot and fails nothing", () => {
  const failing = ownBotSenders({ door: "throws" });
  const read = ownBotRead(failing.senders, profile());
  assert.equal(read.token, undefined);
  assert.equal(read.speech, null);
  assert.deepEqual(failing.grants, [["model:agent:a1", "bot", []]]);
  assert.equal(botActive(desiredAgent(profile(), { channelBot: read })), false);
});
