// readTelegramInputs with the service door: a bot or a Deepgram key the vault holds
// becomes the holder's door values (`<botId>:T` at the door's Telegram route, T at the
// door's Deepgram route); without a door neither is compiled. A token or key that is
// still a file passes through exactly as before.
import test from "node:test";
import assert from "node:assert/strict";
import { readTelegramInputs } from "../../server/features/assistant-channels/telegram-inputs.js";

const T = "T".repeat(43);
const door = { token: T, url: (service) => "http://127.0.0.1:9/svc/" + service };
const BOT_ID = "7000000001";
// Built at run time: never a token-shaped literal in the file.
const FILE_TOKEN = ["7000000002", "word".repeat(8) + "abc"].join(":");

const vaultAccount = {
  assistantId: "a1",
  botId: BOT_ID,
  vault: true,
  tokenRevision: 3,
  people: ["111"],
};
const fileAccount = {
  assistantId: "a2",
  botId: "7000000002",
  token: FILE_TOKEN,
  tokenRevision: 1,
  people: ["222"],
};
const store = (accounts) => ({ compiled: () => accounts.map((a) => ({ ...a })) });
// A speech connection whose acquire() answers `lease`; counts its releases.
function speech(lease) {
  const s = { released: 0 };
  s.acquire = () => ({ ...lease, release: () => s.released++ });
  return s;
}
const vaultLease = {
  vaultRef: "11111111-2222-4333-8444-555555555555",
  access: { ref: "11111111-2222-4333-8444-555555555555" },
  keyRevision: 4,
  model: "nova-3",
  language: "de",
};
const fileLease = {
  apiKey: "spoken-words-for-a-test",
  keyRevision: 2,
  model: "nova-3",
  language: "auto",
};

test("a vault account and a vault speech lease get door values for the holder", () => {
  const s = speech(vaultLease);
  const inputs = readTelegramInputs(store([vaultAccount]), s, { door });
  assert.deepEqual(inputs.accounts, [
    {
      assistantId: "a1",
      botId: BOT_ID,
      token: BOT_ID + ":" + T,
      apiRoot: "http://127.0.0.1:9/svc/telegram",
      vault: true,
      tokenRevision: 3,
      people: ["111"],
    },
  ]);
  assert.equal(inputs.accounts[0].token, "7000000001:" + T);
  assert.equal(inputs.accounts[0].apiRoot, "http://127.0.0.1:9/svc/telegram");
  assert.deepEqual(inputs.speech, {
    apiKey: T,
    baseUrl: "http://127.0.0.1:9/svc/deepgram/v1",
    vault: true,
    keyRevision: 4,
    model: "nova-3",
    language: "de",
  });
  assert.equal(inputs.speech.baseUrl, "http://127.0.0.1:9/svc/deepgram/v1");
  assert.equal(inputs.speech.apiKey, T);
  assert.equal(s.released, 1);
  assert.doesNotMatch(JSON.stringify(inputs), /11111111-2222/);
});

test("without a door a vault account has no token and speech is null", () => {
  const s = speech(vaultLease);
  for (const options of [{}, { door: null }]) {
    const inputs = readTelegramInputs(store([vaultAccount]), s, options);
    assert.deepEqual(inputs.accounts, [vaultAccount]);
    assert.equal("token" in inputs.accounts[0], false);
    assert.equal("apiRoot" in inputs.accounts[0], false);
    assert.equal(inputs.speech, null);
  }
  assert.equal(s.released, 2);
});

test("file accounts and a file lease pass through byte-identical", () => {
  const expected = {
    accounts: [fileAccount],
    speech: {
      apiKey: fileLease.apiKey,
      keyRevision: 2,
      model: "nova-3",
      language: "auto",
    },
    unreadable: false,
  };
  for (const options of [{}, { door }]) {
    const inputs = readTelegramInputs(store([fileAccount]), speech(fileLease), options);
    assert.deepEqual(inputs, expected);
    assert.equal(JSON.stringify(inputs), JSON.stringify(expected));
  }
  // A file bot beside a vault bot keeps Telegram's own address.
  const both = readTelegramInputs(store([fileAccount, vaultAccount]), speech(fileLease), {
    door,
  });
  assert.deepEqual(both.accounts[0], fileAccount);
  assert.equal(both.accounts[1].apiRoot, "http://127.0.0.1:9/svc/telegram");
  // The test seams stay as they were.
  const seams = readTelegramInputs(store([fileAccount]), speech(fileLease), {
    apiRoot: "http://127.0.0.1:7",
    deepgram: { baseUrl: "http://127.0.0.1:8/v1" },
  });
  assert.equal(
    JSON.stringify(seams),
    JSON.stringify({
      accounts: [fileAccount],
      speech: expected.speech,
      unreadable: false,
      apiRoot: "http://127.0.0.1:7",
      deepgram: { baseUrl: "http://127.0.0.1:8/v1" },
    }),
  );
});
