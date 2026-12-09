import { tokenFileReasonCopy } from "./repositories.js";
// Warum die Header eines MCP-Servers in einer Datei bleiben, nach dem Grund von
// McpHeaderVault.
const headerFileReasonCopy = {
  ...tokenFileReasonCopy,
  "insecure-url":
    "Die Adresse des Servers verwendet kein HTTPS; einfaches HTTP bleibt nur für diesen Computer erhalten",
  "outside-limits":
    "Mehr als 16 Header, ein Name, den der Key-Vault reserviert, oder ein Wert, den er nicht annimmt",
  "vault-full": "Der Key-Vault ist voll",
};
export const mcpServerCopy = {
  title: "MCP-Server",
  description:
    "Zentrale MCP-Server für Agenten und Coding-CLIs. Header- und Umgebungswerte liegen auf diesem Computer und werden nie wieder angezeigt.",
  loading: "Lädt …",
  add: "MCP-Server hinzufügen",
  remove: "Entfernen",
  managedNote: (tool) =>
    `AgentPier verwaltet diesen Server zusammen mit ${tool}. Name, Befehl, Paket und die von AgentPier gesetzten Einstellungen änderst du in der Karte von ${tool}. Eigene Einstellungen kannst du weiterhin hinzufügen und festlegen, wer ihn nutzt.`,
  managedManage: (tool) => `${tool} verwalten`,
  managedEnv: "von AgentPier verwaltet",
  removeNamed: (name) => `${name} entfernen`,
  confirmRemove: (name) =>
    `${name} entfernen? Agenten, die ihn nutzen, verlieren sofort den Zugriff. Gespeicherte Header- und Umgebungswerte werden gelöscht.`,
  confirmRemoveAction: "Server entfernen",
  save: "Server speichern",
  saving: "Speichert …",
  nameLabel: "Name",
  nameRule:
    "1 bis 30 Buchstaben, Ziffern, Bindestriche oder Unterstriche, das erste Zeichen ein Buchstabe. Agenten und Coding-CLIs sehen die Tools unter diesem Namen.",
  transportLabel: "Verbindung",
  transports: {
    http: "HTTP",
    sse: "SSE",
    stdio: "Lokaler Befehl (stdio)",
  },
  transportLocked: "Die Verbindungsart lässt sich nach dem Speichern nicht ändern.",
  urlLabel: "Adresse",
  urlHint:
    "Die Adresse wird ohne Query-String und Fragment angezeigt. Ändere sie nur, um die gesamte gespeicherte Adresse zu ersetzen.",
  commandLabel: "Befehl",
  commandHint: "Ein installierter Befehl oder ein absoluter Pfad.",
  resolvedCommand: "Aufgelöster Pfad",
  argsLabel: "Argumente (eines pro Zeile)",
  cwdLabel: "Arbeitsverzeichnis (optional, absoluter Pfad)",
  referenceNames: (names) => `Betrifft: ${names}`,
  timeoutsTitle: "Erweitert: Timeouts",
  timeoutsHint: "Ein leeres Feld lässt den Standardwert der Coding-CLI gelten.",
  startupTimeoutLabel: "Start-Timeout in Sekunden (1 bis 600)",
  startupTimeoutHint:
    "Wie lange Codex auf den Start des Servers wartet. Nur Codex kennt diese Einstellung.",
  toolTimeoutLabel: "Tool-Timeout in Sekunden (1 bis 3600)",
  toolTimeoutHint:
    "Wie lange ein Tool-Aufruf in Codex, Claude Code und OpenCode laufen darf. OpenCode wartet auch beim Verbinden so lange.",
  headersLabel: "Header",
  envLabel: "Umgebungsvariablen",
  headerNames: "Header",
  // Wo die Header-Werte liegen (service-key-storage.js); die Gründe lauten wie bei
  // GitHub, ergänzt um die, die nur MCP-Header haben.
  headerStorage: {
    vault: "Header liegen im Key-Vault.",
    // Ein Grund, den diese Web-App nicht kennt, sagt trotzdem, dass sie in einer Datei liegen.
    file: (reason) => {
      const text = Object.hasOwn(headerFileReasonCopy, reason)
        ? headerFileReasonCopy[reason]
        : null;
      return text
        ? `Header bleiben in einer Datei: ${text}.`
        : "Header bleiben in einer Datei.";
    },
    missing: "Header sind nicht mehr im Key-Vault. Gib sie erneut ein.",
  },
  envNames: "Umgebung",
  noNames: "keine",
  nameColumn: "Name",
  valueColumn: "Wert",
  newName: "Name",
  newValue: "Wert",
  stored: "gespeichert",
  replaceValue: "Neuer Wert (leer lassen zum Behalten)",
  removeValue: "Entfernen",
  undoRemove: "Behalten",
  removedMarker: "wird entfernt",
  addRow: "Eintrag hinzufügen",
  removeRow: "Eintrag entfernen",
  secretNote:
    "Gespeicherte Werte lassen sich ersetzen oder entfernen, werden aber nie angezeigt. Adressen mit Token im Query-String werden ebenfalls nicht angezeigt.",
  secretPlacement:
    "Lege Token und Passwörter in Header- oder Umgebungswerten ab, nie im Adresspfad oder in den Argumenten: Diese werden angezeigt.",
  stdioMarker: "stdio, lokaler Befehl",
  stdioBadge: "stdio",
  stdioTelegramSenders:
    "Dieser Agent hat einen eigenen Telegram-Bot für andere Personen und kann daher keine stdio-Server nutzen: Diese führen Befehle auf diesem Rechner aus. Entfernte Server bleiben verfügbar.",
  stdioWarningTitle: "Lokalen Befehl ausführen?",
  stdioWarning:
    "Ein stdio-Server führt diesen Befehl mit deinen Benutzerrechten aus, ohne Sandbox. Sobald er einem Agenten zugewiesen ist, startet er für jede Session jedes Agenten, auch für Agenten, die ihn nie nutzen. Füge nur Befehle hinzu, denen du vertraust.",
  stdioConfirm: "Bestätigen und speichern",
  stdioBindingTitle: "Agenten einen lokalen Befehl geben?",
  stdioBindingWarning:
    "Die gewählten stdio-Server führen lokale Befehle mit deinen Benutzerrechten aus, ohne Sandbox. Sobald sie einem Agenten zugewiesen sind, starten sie für jede Session jedes Agenten, nicht nur für diesen Agenten.",
  stdioBindingConfirm: "Bestätigen und speichern",
  agentTitle: "MCP-Server",
  agentDescription:
    "Wähle, welche zentralen MCP-Server dieser Agent nutzen kann. Eine Änderung gilt für den laufenden Agentendienst ohne Neustart.",
  agentNone: "Es sind noch keine MCP-Server eingerichtet. Füge sie unter Zugänge hinzu.",
  agentOpenAccounts: "Zugänge öffnen",
  agentSaved: "MCP-Server gespeichert.",
  pendingNotice: "Gespeichert — wird in Kürze auf laufende Agenten angewendet.",
  temporaryTitle: "MCP-Server",
  temporaryNote:
    "Im Teamvorschlag des leitenden Agenten genannt. Während es arbeitet, nutzt ein auftragsgebundenes Mitglied alle MCP-Server des leitenden Agenten. Nur lesbar.",
  temporaryNone:
    "Der Vorschlag nennt keine MCP-Server; das Mitglied nutzt trotzdem die des leitenden Agenten.",
  teamServers: "MCP-Server",
  teamServersNote: "Aus den Servern des leitenden Agenten gewährt.",
  teamStdioWarning:
    "Ein aufgeführter stdio-Server führt einen lokalen Befehl mit deinen Benutzerrechten aus, ohne Sandbox.",
  teamServersUnavailable:
    "Die Liste der MCP-Server lässt sich gerade nicht lesen. Das Team kann erst danach genehmigt werden.",
};
