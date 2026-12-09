import { tokenFileReasonCopy } from "./repositories.js";
export const telegramSendersCopy = {
  title: "Telegram für andere Personen",
  description:
    "Gib diesem Agenten einen eigenen Telegram-Bot, damit Personen deiner Wahl ihm schreiben können. Jede Person führt eine eigene Unterhaltung mit dem Agenten. Dein eigener AgentPier-Bot bleibt davon getrennt.",
  boundary:
    "Personen auf dieser Liste sprechen direkt mit dem Agenten. Sie können lesen und nutzen, was der Agent sich gemerkt hat, und der Agent nutzt für sie seine Web-Tools und entfernten MCP-Server. Shell, stdio-MCP-Server, AgentPiers eigene Tools, Session-Tools und Chat-Befehle bekommt er für sie nie.",
  stdioBlocked:
    "Diesem Agenten ist ein stdio-MCP-Server zugeordnet, der Befehle auf diesem Rechner ausführt. Entferne ihn, bevor du einen Bot für andere Personen verbindest.",
  revocationFailed:
    "Ein Bot oder eine Person, die du entfernt hast, ist noch aktiv: Der automatische Neustart konnte sie nicht stoppen. Starte den Agentendienst jetzt neu.",
  removedPending:
    "Der Agentendienst führt noch einen Bot oder eine Person aus, die du entfernt hast. Starte ihn neu, um sie sofort zu stoppen.",
  sshBlocked:
    "Dieser Agent hat SSH-Zugänge. Entferne sie unter Zugriffe › SSH/SFTP, bevor du einen Bot für andere Personen verbindest.",
  shellBlocked:
    "Dieser Agent hat Shell-Zugriff. Schalte die Shell aus, bevor du einen Bot für andere Personen verbindest.",
  token: "Bot-Token",
  tokenHint:
    "Lege mit BotFather einen eigenen Bot für diesen Agenten an. Verwende nie deinen AgentPier-Bot oder den Bot eines anderen Agenten.",
  // Wo das Bot-Token liegt (service-key-storage.js); die Gründe lauten wie bei GitHub.
  tokenStorage: {
    vault: "Bot-Token im Key-Vault.",
    // Ein Grund, den diese Web-App nicht kennt, sagt trotzdem, dass das Token eine Datei ist.
    file: (reason) => {
      const text = Object.hasOwn(tokenFileReasonCopy, reason)
        ? tokenFileReasonCopy[reason]
        : null;
      return text
        ? `Bot-Token ist eine lesbare Datei: ${text}.`
        : "Bot-Token ist eine lesbare Datei.";
    },
    missing: "Das Bot-Token ist nicht mehr im Key-Vault. Gib es erneut ein.",
  },
  replaceToken: "Neuer Bot-Token",
  connect: "Bot verbinden",
  saveToken: "Token ersetzen",
  disconnect: "Bot trennen",
  bot: (username) => `Bot @${username}`,
  people: "Erlaubte Personen",
  peopleHint:
    "Nur diese Telegram-Nutzer können dem Bot schreiben. Frage jede Person nach ihrer numerischen Telegram-Nutzer-ID, zum Beispiel über @userinfobot. Benutzernamen funktionieren nicht. Hinzugefügte oder entfernte Personen gelten sofort, ohne den Agentendienst neu zu starten, solange mindestens eine Person auf der Liste bleibt.",
  peopleHintRestart: (runtime) =>
    `Nur diese Telegram-Nutzer können dem Bot schreiben. Frage jede Person nach ihrer numerischen Telegram-Nutzer-ID, zum Beispiel über @userinfobot. Benutzernamen funktionieren nicht. Hinzugefügte oder entfernte Personen starten diesen Agenten in ${runtime} sofort neu; eine Antwort, die er gerade schreibt, bricht dabei ab.`,
  noPeople: "Noch kann niemand dem Bot schreiben. Füge mindestens eine Person hinzu.",
  personId: "Telegram-Nutzer-ID",
  personName: "Person",
  addPerson: "Person hinzufügen",
  remove: "Entfernen",
  removePerson: (name) => `${name} entfernen`,
  invalidId: "Gib eine numerische Telegram-Nutzer-ID ein.",
  duplicate: "Diese Person steht bereits auf der Liste.",
  voiceOn:
    "Sprachnachrichten werden mit dem Deepgram-Schlüssel unter Zugänge transkribiert.",
  voiceOff:
    "Sprachnachrichten werden nicht transkribiert. Hinterlege einen Deepgram-Schlüssel unter Zugänge, um sie einzuschalten.",
  pending:
    "Gespeicherte Änderungen sind noch nicht aktiv. Starte den Agentendienst neu, um sie zu übernehmen.",
  pendingLive:
    "Gespeicherte Änderungen an den erlaubten Personen sind noch nicht aktiv. Übernimm sie jetzt; der Agentendienst läuft weiter.",
  apply: "Jetzt übernehmen",
  status: (state) => `Status: ${state}`,
  states: {
    running: "läuft",
    starting: "startet",
    error: "Fehler, prüfe den Bot-Token",
    stopped: "Agentendienst gestoppt",
    pending: "wartet auf einen Neustart",
    pendingLive: "wartet auf die Übernahme",
    inactive: "inaktiv",
  },
};
