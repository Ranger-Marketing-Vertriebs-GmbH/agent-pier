// Where an agent service key is kept, as the Telegram bot, speech recognition and web
// search settings show it (web/features/provider-connections/service-key-storage.js),
// and the dictation errors the key vault adds.
import test from "node:test";
import assert from "node:assert/strict";
import { serviceKeyStorageLine } from "../../web/features/provider-connections/service-key-storage.js";
import * as enTelegram from "../../web/lib/i18n/en/telegram-senders.js";
import * as deTelegram from "../../web/lib/i18n/de/telegram-senders.js";
import * as enProviders from "../../web/lib/i18n/en/providers.js";
import * as deProviders from "../../web/lib/i18n/de/providers.js";
import * as enDictation from "../../web/lib/i18n/en/dictation.js";
import * as deDictation from "../../web/lib/i18n/de/dictation.js";

const keyMessages = (catalog) => {
  const { vault, file, missingService } = catalog.providerCopy.keyStorage;
  return { vault, file, missing: missingService };
};

test("the bot token line", () => {
  const m = enTelegram.telegramSendersCopy.tokenStorage;
  assert.equal(serviceKeyStorageLine("vault", null, m), "Bot token in the key vault.");
  assert.equal(
    serviceKeyStorageLine("file", "update-needed", m),
    "Bot token is a readable file: the installed key vault is too old and must be set up again.",
  );
  assert.equal(
    serviceKeyStorageLine("file", "toString", m),
    "Bot token is a readable file.",
  );
  assert.equal(serviceKeyStorageLine("file", null, m), "Bot token is a readable file.");
  assert.equal(
    serviceKeyStorageLine("missing", null, m),
    "Bot token is no longer in the key vault. Enter it again.",
  );
  assert.equal(serviceKeyStorageLine(null, null, m), null);
  assert.equal(serviceKeyStorageLine(undefined, null, m), null);
  assert.equal(serviceKeyStorageLine("something-else", null, m), null);
});

test("the German lines say Key-Vault", () => {
  const m = deTelegram.telegramSendersCopy.tokenStorage;
  assert.equal(serviceKeyStorageLine("vault", null, m), "Bot-Token im Key-Vault.");
  assert.equal(
    serviceKeyStorageLine("file", "update-needed", m),
    "Bot-Token ist eine lesbare Datei: Der installierte Key-Vault ist zu alt und muss neu eingerichtet werden.",
  );
  assert.equal(
    serviceKeyStorageLine("file", "toString", m),
    "Bot-Token ist eine lesbare Datei.",
  );
  assert.equal(
    serviceKeyStorageLine("missing", null, m),
    "Das Bot-Token ist nicht mehr im Key-Vault. Gib es erneut ein.",
  );
  const k = keyMessages(deProviders);
  assert.equal(
    serviceKeyStorageLine("missing", null, k),
    "Der Schlüssel ist nicht mehr im Key-Vault. Gib ihn erneut ein.",
  );
  assert.equal(serviceKeyStorageLine("vault", null, k), "Schlüssel im Key-Vault.");
});

test("the key line for speech recognition and web search", () => {
  const k = keyMessages(enProviders);
  assert.equal(serviceKeyStorageLine("vault", null, k), "Key in the key vault.");
  assert.equal(
    serviceKeyStorageLine("file", "outside-limits", k),
    "Key is a readable file: the value is too short or too long, or contains characters the key vault does not accept.",
  );
  assert.equal(serviceKeyStorageLine("file", "__proto__", k), "Key is a readable file.");
  assert.equal(
    serviceKeyStorageLine("missing", null, k),
    "Key is no longer in the key vault. Enter it again.",
  );
  assert.equal(serviceKeyStorageLine(null, null, k), null);
});

test("the dictation errors exist in both languages", () => {
  const en = enDictation.dictationCopy.errors;
  const de = deDictation.dictationCopy.errors;
  assert.equal(
    en.vaultDown,
    "The key vault is not running. Start the service dev.agentpier.vault.",
  );
  assert.equal(
    en.keyMissing,
    "The Deepgram key is no longer in the key vault. Enter it again under Connections › Services for agents › Speech recognition.",
  );
  assert.equal(en.vaultUpdate, "The key vault needs an update before dictation works.");
  assert.equal(
    de.vaultDown,
    "Der Key-Vault läuft nicht. Starte den Dienst dev.agentpier.vault.",
  );
  assert.equal(
    de.keyMissing,
    "Der Deepgram-Schlüssel ist nicht mehr im Key-Vault. Gib ihn unter Zugänge › Dienste für Agenten › Spracherkennung erneut ein.",
  );
  assert.equal(
    de.vaultUpdate,
    "Der Key-Vault braucht ein Update, bevor das Diktieren funktioniert.",
  );
});
