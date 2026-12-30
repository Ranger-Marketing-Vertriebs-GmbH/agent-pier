export const sharingCopy = {
  cli: "CLI",
  description:
    "Lokale Erweiterungen gelten gemeinsam für alle Accounts dieser CLI. Plugins aus dem Codex-Standard-Marketplace und Anmeldedaten bleiben an den jeweiligen Account gebunden. Änderungen werden beim nächsten Session-Start geladen. Was sich in einem Account ändert, in dem eine Session in einer Sandbox lief, wird erst geteilt, wenn du es übernimmst.",
  import: "Vorhandene Account-Konfigurationen übernehmen",
  imported: "Vorhandene Erweiterungen wurden zusammengeführt.",
  conflicts:
    "Einige vorhandene Definitionen unterscheiden sich. Die gemeinsame Version hat Vorrang; Originale bleiben erhalten.",
};
export const heldExtensionsCopy = {
  title: "Änderungen aus Sandbox-Accounts",
  description: (accounts, cli) =>
    `Sessions in einer Sandbox liefen in: ${accounts}. Was in den Erweiterungen eines solchen Accounts hinzukommt oder geändert wird, bleibt dort. Andere Accounts von ${cli} erhalten es erst, wenn du es übernimmst.`,
  empty: "Es wartet nichts auf deine Entscheidung.",
  unreadable: (account) =>
    `Die Konfiguration von „${account}“ ist nicht lesbar. Prüfe ihre Dateien.`,
  kinds: {
    mcp: "MCP-Server",
    plugin: "Plugin",
    marketplace: "Marketplace",
    skill: "Skill-Einstellung",
    subagent: "Subagent-Einstellung",
    setting: "Einstellung",
  },
  entry: (kind, name) => `${kind} „${name}“`,
  added: "hinzugefügt",
  changed: "geändert",
  arguments: (count) => (count === 1 ? "1 Argument" : `${count} Argumente`),
  takeOver: "Übernehmen",
  takeOverTitle: (entry) => `${entry} übernehmen?`,
  takeOverBody: (account, cli) =>
    `Eine Session in einer Sandbox kann diesen Eintrag in „${account}“ geschrieben haben. Nach dem Übernehmen lädt ihn jeder Account von ${cli} beim nächsten Session-Start, auch außerhalb einer Sandbox.`,
  replaces: "Er ersetzt die gemeinsame Version.",
  runs: (command) => `Quelle oder Befehl: ${command}`,
  environment: (keys) => `Umgebungsvariablen: ${keys}`,
  check: (folder) => `Prüfe vorher den ganzen Eintrag im Ordner des Accounts: ${folder}`,
  inAccount:
    "Er nennt Dateien im Ordner des Accounts. Sessions in einer Sandbox können sie dort auch nach dem Übernehmen noch ändern.",
  discard: "Verwerfen",
  discardLabel: (name, account) => `„${name}“ aus „${account}“ verwerfen`,
  discardTitle: (entry) => `${entry} verwerfen?`,
  discardBody: (account, replaces) =>
    replaces
      ? `„${account}“ erhält die gemeinsame Version zurück.`
      : `Der Eintrag wird aus „${account}“ entfernt.`,
  more: (count) => `${count} weitere Einträge erscheinen, sobald diese entschieden sind.`,
};
