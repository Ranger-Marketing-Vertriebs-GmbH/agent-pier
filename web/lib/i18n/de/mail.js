// Zugänge › E-Mail-Zugänge: IMAP/SMTP-Postfächer, die der Besitzer einmal anlegt und
// Agenten freigibt. Das Passwort geht an den Server und kommt nie zurück.
// Warum ein Passwort im Vault-Modus eine Datei bleibt (passwordFileReason des Servers).
const passwordFileReasonCopy = {
  insecure: "der Zugang nutzt eine unverschlüsselte Verbindung",
  "proxy-or-ca":
    "AgentPier läuft mit einer eigenen Zertifizierungsstelle, die der Key-Vault noch nicht unterstützt",
  "update-needed":
    "der installierte Key-Vault ist zu alt und muss neu eingerichtet werden",
};

export const mailCopy = {
  add: "E-Mail-Zugang hinzufügen",
  edit: "E-Mail-Zugang bearbeiten",
  provider: "Anbieter",
  providers: { gmail: "Gmail", generic: "Andere" },
  name: "Name",
  address: "E-Mail-Adresse",
  displayName: "Anzeigename",
  displayNameHint: "Erscheint als Absendername. Optional.",
  username: "Benutzername",
  usernameHint: "Leer lassen, um dich mit der E-Mail-Adresse anzumelden.",
  password: "Passwort",
  appPassword: "App-Passwort",
  passwordKeep: "Leer lassen, um das gespeicherte Passwort zu behalten.",
  passwordAgain:
    "Gib das Passwort erneut ein: Ein gespeichertes Passwort gilt nur für die Server, für die es gespeichert wurde.",
  passwordAgainVault:
    "Gib das Passwort erneut ein: Der Key-Vault bindet ein gespeichertes Passwort an seine Server und Benutzernamen.",
  gmailSteps: {
    title: "Gmail in drei Schritten einrichten",
    twoStep: "Schalte die Bestätigung in zwei Schritten für deinen Google-Zugang ein.",
    twoStepLink: "Bestätigung in zwei Schritten öffnen",
    create: "Erstelle ein App-Passwort mit dem Namen AgentPier und kopiere es.",
    createLink: "App-Passwörter öffnen",
    paste:
      "Füge es unten bei App-Passwort ein; Leerzeichen werden entfernt. Wähle danach Verbindung testen.",
  },
  appPasswordLength: "Gmail-App-Passwörter haben 16 Buchstaben.",
  imap: "IMAP",
  smtp: "SMTP",
  server: { imap: "IMAP-Server", smtp: "SMTP-Server" },
  port: { imap: "IMAP-Port", smtp: "SMTP-Port" },
  security: { imap: "IMAP-Sicherheit", smtp: "SMTP-Sicherheit" },
  securities: { tls: "TLS", starttls: "STARTTLS", none: "Keine" },
  saveSent: "Gesendete E-Mails im Ordner Gesendet ablegen",
  saveSentHint:
    "Gmail legt gesendete E-Mails selbst ab; andere Anbieter brauchen das meistens.",
  allowPlaintext: "Unverschlüsselte Verbindung erlauben",
  plaintextWarning:
    "Unverschlüsselt: Das Passwort und jede E-Mail gehen lesbar durchs Netz. Nutze das nur in einem Netz, das du kontrollierst.",
  blocked: {
    incomplete: "Fülle Name, E-Mail-Adresse, Server und Ports aus, um zu speichern.",
    password: "Gib das Passwort ein, um zu speichern.",
    plaintext: "Schalte „Unverschlüsselte Verbindung erlauben“ ein, um zu speichern.",
  },
  test: "Verbindung testen",
  testing: "Teste …",
  testTitle: "Verbindungstest",
  signedIn: { imap: "IMAP: angemeldet", smtp: "SMTP: angemeldet" },
  failedSide: (side, reason) => `${side}: ${reason}`,
  codes: {
    MAIL_AUTH_FAILED: "Anmeldung abgelehnt: Prüfe Benutzername und App-Passwort.",
    MAIL_TLS_FAILED: "Das Zertifikat des Servers ließ sich nicht prüfen.",
    MAIL_UNREACHABLE: "Der Server ist nicht erreichbar.",
    MAIL_TIMEOUT: "Der Server hat nicht rechtzeitig geantwortet.",
    MAIL_PROTOCOL: "Der Server hat unerwartet geantwortet.",
    MAIL_PLAINTEXT_REFUSED:
      "Unverschlüsselte Verbindungen sind für diesen Zugang nicht erlaubt.",
    MAIL_VAULT_UNREACHABLE: "Der Key-Vault antwortet nicht.",
    MAIL_BUSY:
      "Gerade sind zu viele E-Mail-Verbindungen offen. Versuche es gleich noch einmal.",
  },
  account: "Zugang",
  servers: "Server",
  passwordLabel: "Passwort",
  passwordStorage: {
    vault: "Passwort im Key-Vault.",
    // Ein Grund, den diese Web-App nicht kennt, sagt trotzdem, dass es eine Datei ist.
    file: (reason) => {
      const text = Object.hasOwn(passwordFileReasonCopy, reason)
        ? passwordFileReasonCopy[reason]
        : null;
      return text
        ? `Passwort bleibt eine Datei: ${text}.`
        : "Passwort bleibt eine Datei.";
    },
    missing: "Kein Passwort gespeichert. Gib es erneut ein.",
  },
  serverLine: (host, port, security) => `${host}:${port} · ${security}`,
  lastTest: "Letzter Test",
  neverTested: "Noch nicht getestet",
  testedOk: (time) => `Beide angemeldet · ${time}`,
  testedFailed: (time) => `Test fehlgeschlagen · ${time}`,
  plaintextShort: "Unverschlüsselt",
  statusOk: "Angemeldet",
  statusFailed: "Test fehlgeschlagen",
  deleteAccount: "E-Mail-Zugang löschen",
  yes: "Ja",
  no: "Nein",
  plaintextActive: "Dieser Zugang sendet Passwort und E-Mails unverschlüsselt.",
  deleteTitle: (name) => `E-Mail-Zugang ${name} löschen?`,
  deleteBody:
    "Agenten verlieren sofort den Zugriff auf dieses Postfach, und sein gespeichertes Passwort wird gelöscht. Das Postfach selbst bleibt unverändert.",
  deleteNow: "Jetzt löschen",
};
