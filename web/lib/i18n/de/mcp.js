export const mcpCopy = {
  sessionTools: "AgentPier-Tools",
  sessionToolsSummary: "Alle Tools für alle Projekte, Accounts und Provider-Zugänge.",
  sessionToolsLimited:
    "Nur die unten aufgeführten Berechtigungen, für ausgewählte Projekte, Accounts und Provider-Zugänge.",
  sessionToolsHint:
    "Gilt ohne Zeitlimit, solange diese Session läuft. Stoppen oder Löschen der Session sowie ein Widerruf beenden die Freigabe. Gestartete Läufe laufen nach Ende der Session weiter. Pipeline-Sessions erhalten diesen Zugang nicht.",
  title: "MCP & Zugriffe",
  introduction:
    "Verbinde deine Coding-CLI mit AgentPier und lege fest, welche Projekte und Aktionen sie nutzen darf.",
  setup: "Coding-CLI verbinden",
  endpoint: "HTTPS-MCP-Adresse",
  localEndpoint: "Lokale MCP-Adresse",
  localPrerequisites:
    "Diese HTTP-Adresse funktioniert nur auf dem Rechner, auf dem AgentPier läuft. CLI und Browserfreigabe dort öffnen. Für eine CLI auf einem anderen Rechner privaten HTTPS-Fernzugriff über Tailscale einrichten.",
  prerequisites:
    "Dein Rechner braucht eine aktive Tailscale-Verbindung zum selben Tailnet. Öffne die Browserfreigabe als Eigentümer von AgentPier auf dem Rechner, auf dem die CLI läuft.",
  unavailable: "HTTPS-Verbindung einrichten",
  unavailableHelp:
    "Für Remote-MCP muss eine gültige HTTPS-Adresse über Tailscale Serve eingerichtet und als remoteUrl in AgentPier konfiguriert sein. Lokales HTTP ist ausschließlich über Loopback mit festem Server-Port möglich. Bei ungültiger Fernzugriffskonfiguration wird nicht automatisch auf HTTP gewechselt.",
  connectionHint:
    "Die Anmeldung öffnet den Browser. Prüfe dort Client, Rechte und Ressourcen. Für neue Läufe zusätzlich „Läufe starten“ und die benötigten Ressourcen auswählen; zunächst sind nur Leserechte vorausgewählt. Bestätige die Auswahl und kehre zur CLI zurück.",
  codexHint:
    "Auf dem CLI-Rechner ausführen. „Hinzufügen“ startet bereits die Browseranmeldung. Den zusätzlichen Login nur verwenden, wenn die Anmeldung wiederholt werden muss; dabei wird DCR ausdrücklich ausgewählt.",
  claudeHint:
    "Nach dem Hinzufügen Claude Code öffnen und /mcp ausführen. AgentPier wählen und die Anmeldung im Browser starten.",
  opencodeHint:
    "Diesen Eintrag in die vorhandene opencode.json unter mcp.servers übernehmen; weitere Einstellungen behalten. Die Konfiguration verwendet das OpenCode-2-Format.",
  opencodeCheckNote:
    "Dieser Befehl startet den eigenen Hintergrunddienst von OpenCode, der weiterläuft, bis du opencode service stop ausführst. Der erste Aufruf nach dem Start meldet keine Server; einige Sekunden später erneut ausführen. Lief der Dienst schon bei der Anmeldung, meldet er weiter eine fehlende Anmeldung: opencode service restart ausführen.",
  opencodeLogoutNote:
    "Dieser Befehl nutzt denselben Hintergrunddienst und entfernt die gespeicherte Anmeldung. Der erste Aufruf nach dem Start meldet „MCP server not found“ und entfernt nichts; einige Sekunden später erneut ausführen.",
  opencodeRemove:
    "Danach den Eintrag mcp.servers.agentpier aus der opencode.json entfernen.",
  revokeHint:
    "Das Entfernen in der CLI beendet die Freigabe auf dem Server nicht automatisch. Widerrufe den Zugriff zusätzlich unten.",
  docs: "Offizielle Anleitung",
  add: "Hinzufügen",
  login: "Anmelden",
  retryLogin: "Anmeldung bei Bedarf wiederholen",
  check: "Verbindung prüfen",
  remove: "Entfernen",
  copy: (label) => `${label} kopieren`,
  copyCommand: (step) => `Befehl kopieren: ${step}`,
  copyConfiguration: (step) => `Konfiguration kopieren: ${step}`,
  copied: "Kopiert",
  copyFailed: "Kopieren fehlgeschlagen. Markiere den Text und kopiere ihn manuell.",
  loading: "MCP-Zugriffe werden geladen …",
  grants: "Verbundene Clients",
  noGrants: "Noch keine Clients freigegeben.",
  created: "Freigegeben am",
  expires: "Gültig bis",
  lastUsed: "Zuletzt verwendet",
  neverUsed: "Noch nicht verwendet",
  active: "Aktiv",
  expired: "Abgelaufen",
  revoked: "Widerrufen",
  revoke: "Zugriff widerrufen",
  confirmRevoke: "Jetzt widerrufen",
  sessionRevokeTitle: (name) => `AgentPier-Tools für „${name}“ widerrufen?`,
  sessionRevokeBody:
    "Die CLI verliert ihre AgentPier-Tools sofort. Du kannst sie später erneut erteilen; sie kommen mit dem nächsten Neu laden & fortsetzen zurück.",
  grantAgain: "Erneut erteilen",
  regranted: "Erneut erteilt",
  regrantedHint:
    "Die Tools kommen mit dem nächsten Neu laden & fortsetzen zurück, das die CLI mit dieser Unterhaltung neu startet.",
  revokeWarning:
    "Dieser Client verliert sofort den Zugriff. Für eine neue Verbindung ist eine neue Browserfreigabe nötig.",
  previous: "Vorherige Zugriffe",
  next: "Nächste Zugriffe",
  page: (page, total) => `Seite ${page} · ${total} Zugriffe`,
  scopes: "Berechtigungen",
  resources: "Erlaubte Ressourcen",
  resourceHelp:
    "Wähle die einzelnen Ressourcen aus. Ohne Auswahl bleibt die jeweilige Ressourcengruppe gesperrt. Für Läufe mit einem zentralen Anbieter werden sowohl der Quell-Account als auch die Anbieterverbindung benötigt.",
  projects: "Projekte",
  accounts: "Quell-Accounts",
  connections: "Anbieterverbindungen",
  none: "Keine",
  consent: "Zugriff freigeben",
  consentHelp:
    "Dieser Client möchte sich mit AgentPier verbinden. Sein Name wurde vom Client angegeben. Prüfe die angeforderten Rechte vor der Freigabe.",
  clientId: "Client-ID",
  callback: "Rückkehr zur CLI",
  approve: "Auswahl freigeben",
  deny: "Ablehnen",
  returning: "Freigabe gespeichert. Rückkehr zur CLI …",
  noScopes: "Wähle mindestens eine Berechtigung aus.",
  expiredRequest: "Diese Anfrage ist abgelaufen. Starte die Anmeldung in der CLI erneut.",
  invalidRedirect:
    "Die Rückkehr zur CLI konnte nicht sicher geöffnet werden. Starte die Anmeldung erneut.",
  modsAuthorHint:
    "Die Session darf Mods für AgentPier schreiben und einreichen. Ein Mod ist Code, den du vor dem Einhängen bestätigst.",
  publishingHelp:
    "Erlaubt Veröffentlichungsschritte in Pipelines, etwa Push oder Pull Requests. Nur aktivieren, wenn dieser Client solche Änderungen ausführen soll.",
  scopeLabels: {
    "catalog:read": "Katalog lesen",
    "definitions:write": "Profile und Pipelines bearbeiten",
    "runs:read": "Läufe und Ergebnisse lesen",
    "runs:start": "Läufe starten",
    "runs:cancel": "Eigene Läufe abbrechen",
    "runs:publish": "Veröffentlichen",
    "mods:author": "AgentPier-Mods schreiben und einreichen",
  },
};
