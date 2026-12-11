export const dictationCopy = Object.freeze({
  start: "Diktat starten",
  stop: "Diktat beenden",
  unavailable: "Spracheingabe nicht verfügbar",
  connecting: "Mikrofon wird verbunden …",
  recording: "Aufnahme läuft. Jetzt sprechen.",
  finishing: "Transkript wird abgeschlossen …",
  stopped: "Diktat beendet. Der Text steht im Nachrichtenfeld.",
  setup: "Spracherkennung einrichten",
  close: "Hinweis schließen",
  reasons: {
    ownerSetup:
      "Spracheingabe ist nicht verfügbar. Der Besitzer dieses AgentPier richtet sie ein.",
    notConfigured: "Für die Spracheingabe fehlt ein Deepgram-Schlüssel.",
    unavailable:
      "Die Spracheingabe ist nicht verfügbar: AgentPier konnte den Speicher der Spracherkennung nicht öffnen. Starte AgentPier neu und versuche es erneut.",
    insecure:
      "Der Mikrofonzugriff braucht eine sichere Verbindung. Öffne AgentPier über HTTPS, zum Beispiel per Tailscale, oder auf localhost.",
    unsupported: "Dieser Browser kann für das Diktat keinen Ton aufnehmen.",
    unknown: "Die Spracheingabe ist gerade nicht verfügbar.",
  },
  errors: {
    denied:
      "Der Mikrofonzugriff wurde verweigert. Erlaube ihn im Browser, um zu diktieren.",
    noMicrophone: "Es wurde kein Mikrofon gefunden.",
    rateLimited:
      "Zu viele Diktate in kurzer Zeit. Versuche es in ein paar Minuten erneut.",
    busy: "Gerade laufen zu viele Diktate. Versuche es gleich noch einmal.",
    auth: "Deepgram hat den Schlüssel abgelehnt. Prüfe ihn unter Zugänge › Dienste für Agenten › Spracherkennung.",
    quota: "Das Deepgram-Konto hat kein Guthaben mehr.",
    upstreamBusy: "Deepgram ist ausgelastet. Versuche es gleich noch einmal.",
    rejected: "Deepgram hat den Audiostream abgelehnt.",
    invalid: "Der Audiostream war ungültig.",
    slow: "Die Verbindung zu Deepgram ist zu langsam. Versuche es erneut.",
    failed: "Die Spracheingabe wurde unerwartet beendet.",
    connection: "Die Verbindung zu AgentPier wurde unterbrochen.",
    vaultDown: "Der Key-Vault läuft nicht. Starte den Dienst dev.agentpier.vault.",
    keyMissing:
      "Der Deepgram-Schlüssel ist nicht mehr im Key-Vault. Gib ihn unter Zugänge › Dienste für Agenten › Spracherkennung erneut ein.",
    vaultUpdate: "Der Key-Vault braucht ein Update, bevor das Diktieren funktioniert.",
  },
  ended: {
    limit: (minutes) => `Das Diktat wurde nach ${minutes} Minuten beendet.`,
    idle: "Das Diktat wurde beendet, weil kein Ton ankam.",
    replaced: "Das Diktat läuft in einem anderen Fenster weiter.",
    closed: "AgentPier startet neu, deshalb wurde das Diktat beendet.",
  },
});
