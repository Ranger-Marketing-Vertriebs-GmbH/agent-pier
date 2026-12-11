// Where an email account's password is kept, as its view shows it
// (web/features/mail/MailCategory.jsx), and the key vault notice that counts email
// passwords (web/features/ssh/SshVaultNotice.jsx).
import test from "node:test";
import assert from "node:assert/strict";
import { serviceKeyStorageLine } from "../../web/features/provider-connections/service-key-storage.js";
import * as enMail from "../../web/lib/i18n/en/mail.js";
import * as deMail from "../../web/lib/i18n/de/mail.js";
import * as enSsh from "../../web/lib/i18n/en/ssh.js";
import * as deSsh from "../../web/lib/i18n/de/ssh.js";

const en = enMail.mailCopy.passwordStorage;
const de = deMail.mailCopy.passwordStorage;

test("the English password storage line", () => {
  assert.equal(serviceKeyStorageLine("vault", null, en), "Password in the key vault.");
  assert.equal(
    serviceKeyStorageLine("file", "insecure", en),
    "Password stays a file: the account uses an unencrypted connection.",
  );
  assert.equal(
    serviceKeyStorageLine("file", "proxy-or-ca", en),
    "Password stays a file: AgentPier runs with its own certificate authority, which the key vault does not support yet.",
  );
  assert.equal(
    serviceKeyStorageLine("file", "update-needed", en),
    "Password stays a file: the installed key vault is too old and must be set up again.",
  );
  assert.equal(serviceKeyStorageLine("file", null, en), "Password stays a file.");
  assert.equal(serviceKeyStorageLine("file", "toString", en), "Password stays a file.");
  assert.equal(
    serviceKeyStorageLine("missing", null, en),
    "No password is saved. Enter it again.",
  );
  // File mode, and an older server's view without the field, show no line.
  assert.equal(serviceKeyStorageLine(null, null, en), null);
  assert.equal(serviceKeyStorageLine(undefined, undefined, en), null);
});

test("the German line says Key-Vault and Zugang", () => {
  assert.equal(serviceKeyStorageLine("vault", null, de), "Passwort im Key-Vault.");
  assert.equal(
    serviceKeyStorageLine("file", "insecure", de),
    "Passwort bleibt eine Datei: der Zugang nutzt eine unverschlüsselte Verbindung.",
  );
  assert.equal(
    serviceKeyStorageLine("file", "proxy-or-ca", de),
    "Passwort bleibt eine Datei: AgentPier läuft mit einer eigenen Zertifizierungsstelle, die der Key-Vault noch nicht unterstützt.",
  );
  assert.equal(
    serviceKeyStorageLine("file", "update-needed", de),
    "Passwort bleibt eine Datei: der installierte Key-Vault ist zu alt und muss neu eingerichtet werden.",
  );
  assert.equal(
    serviceKeyStorageLine("file", "__proto__", de),
    "Passwort bleibt eine Datei.",
  );
  assert.equal(
    serviceKeyStorageLine("missing", null, de),
    "Kein Passwort gespeichert. Gib es erneut ein.",
  );
  assert.equal(serviceKeyStorageLine(null, null, de), null);
});

test("every reason has its own copy in both languages", () => {
  for (const reason of ["insecure", "proxy-or-ca", "update-needed"])
    for (const copy of [en, de])
      assert.notEqual(copy.file(reason), copy.file(null), reason);
});

test("the form copy for a password in the key vault", () => {
  assert.equal(enMail.mailCopy.passwordLabel, "Password");
  assert.equal(deMail.mailCopy.passwordLabel, "Passwort");
  assert.equal(
    enMail.mailCopy.passwordAgainVault,
    "Enter the password again: the key vault binds a saved password to its servers and user names.",
  );
  assert.equal(
    deMail.mailCopy.passwordAgainVault,
    "Gib das Passwort erneut ein: Der Key-Vault bindet ein gespeichertes Passwort an seine Server und Benutzernamen.",
  );
  assert.equal(
    enMail.mailCopy.codes.MAIL_VAULT_UNREACHABLE,
    "The key vault does not answer.",
  );
  assert.equal(
    deMail.mailCopy.codes.MAIL_VAULT_UNREACHABLE,
    "Der Key-Vault antwortet nicht.",
  );
  // A test against a full mail relay names the busy relay, not a server fault.
  assert.equal(
    enMail.mailCopy.codes.MAIL_BUSY,
    "Too many email connections are open right now. Try again in a moment.",
  );
  assert.equal(
    deMail.mailCopy.codes.MAIL_BUSY,
    "Gerade sind zu viele E-Mail-Verbindungen offen. Versuche es gleich noch einmal.",
  );
});

test("the key vault notice counts email passwords", () => {
  assert.equal(
    enSsh.sshCopy.vault.mailActive(1),
    "1 email password is in the key vault. AgentPier can use it but cannot read it.",
  );
  assert.equal(
    enSsh.sshCopy.vault.mailActive(3),
    "3 email passwords are in the key vault. AgentPier can use them but cannot read them.",
  );
  assert.equal(
    deSsh.sshCopy.vault.mailActive(1),
    "1 E-Mail-Passwort liegt im Key-Vault. AgentPier kann es verwenden, aber nicht lesen.",
  );
  assert.equal(
    deSsh.sshCopy.vault.mailActive(3),
    "3 E-Mail-Passwörter liegen im Key-Vault. AgentPier kann sie verwenden, aber nicht lesen.",
  );
});

test("the notice's enumerations name email passwords after SFTP passwords", () => {
  for (const key of [
    "fileNotice",
    "setupRestart",
    "setupRestarts",
    "unreachable",
    "updateNeeded",
    "exportIntro",
  ]) {
    assert.match(enSsh.sshCopy.vault[key], /email password/u, key);
    assert.match(deSsh.sshCopy.vault[key], /E-Mail-Passw/u, key);
  }
  assert.match(enSsh.sshCopy.vault.unreachable, /email/);
});
