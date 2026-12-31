export const launchDialogCopy = {
  sessionSection: "Session",
  executionSection: "Ausführung",
  extensions: "Erweiterungen",
  busEnabled: "AgentBus aktiv",
  busDisabled: "AgentBus aus",
  toolsEnabled: "AgentPier-Tools aktiv",
  toolsDisabled: "AgentPier-Tools aus",
  sshSummary: (count) => (count ? `${count} SSH-Zugänge` : "Kein SSH"),

  taskProfile: "Aufgabenprofil",
  noTaskProfile: "Ohne Aufgabenprofil",
  profileUnavailable:
    "Das Aufgabenprofil ist nicht verfügbar. Bitte wähle ein anderes Profil.",
  profileSessionHint:
    "Das Profil belegt die Startoptionen vor. Änderungen gelten nur für diese Session. Bei einem CLI-Wechsel bleiben die Anweisungen und Parameter erhalten; Zugang, Modell und Startmodus werden zurückgesetzt.",
  // Names of a task profile's permission modes (cliTool:mode), shown instead of the
  // CLI's raw value.
  profileModeNames: {
    "claude:default": "Standard",
    "claude:manual": "Manuell",
    "claude:acceptEdits": "Änderungen annehmen",
    "claude:plan": "Nur planen",
    "claude:auto": "Auto · mit Sicherheitsprüfung",
    "claude:dontAsk": "Nicht fragen",
    "claude:bypassPermissions": "Berechtigungen umgehen · keine Rückfragen",
    "codex:on-request": "Bei Bedarf · das Modell fragt, wenn nötig",
    "codex:never": "Nie fragen",
    "opencode:ask": "Fragen",
    "opencode:auto": "Auto · Anfragen automatisch bestätigen",
  },
  profileMode: (mode) => `Profil · ${mode}`,
  profileModeDescription: (mode) =>
    `Verwendet den Berechtigungsmodus ${mode} aus dem Aufgabenprofil.`,

  nativeModeDescription:
    "Verwendet die Berechtigungen aus deinem Tool-Profil und dessen native Voreinstellungen.",
  codexYoloDescription:
    "YOLO führt Befehle ohne Rückfragen und ohne Sandbox aus. Gilt nur für diese neue Session.",
  claudeAutoDescription:
    "Auto prüft Aktionen mit Claudes Sicherheitsprüfung. Verfügbarkeit hängt von Version, Modell und Kontorichtlinien ab; Rückfragen bleiben möglich.",
  claudeBypassDescription:
    "Ohne Rückfragen führt Claude jeden Befehl und jede Änderung aus, ohne zu fragen. Nur in vertrauenswürdigen Projekten nutzen, am besten mit Sandbox-Profil. Gilt nur für diese neue Session.",
  stopSignIn: "Anmelde-Session beenden",
  stoppingSignIn: "Anmelde-Session wird beendet …",
  rememberedFromLastSession: "Aus deiner letzten Session vorausgewählt.",
  opencodeAutoDescription:
    "Auto bestätigt Berechtigungsanfragen automatisch. Explizite Verbote bleiben aktiv. Gilt nur für diese neue Session.",
  codingSessionDescription: "Ein echtes Terminal. Dein Tool, dein Account, dein Projekt.",
  shellSessionDescription:
    "Eine lokale Shell für Befehle und Tools in deinem Arbeitsverzeichnis.",
  sessionNameLabel: "Name der Session",
  sessionNamePlaceholder: "z. B. Website überarbeiten",
  nativeModeOption: "Standard · Tool-Voreinstellungen",
  codexYoloOption: "YOLO · ohne Rückfragen und Sandbox",
  claudeAutoOption: "Auto · mit Sicherheitsprüfung",
  claudeBypassOption: "Ohne Rückfragen · ohne Prüfung",
  opencodeAutoOption: "Auto · Anfragen automatisch bestätigen",
  agentbusLaunchLabel: "AgentBus · Sessions im selben Projekt verbinden",
  agentbusLaunchHint:
    "CLIs können einander Nachrichten schicken. Das kann weitere Modellarbeit auslösen.",

  sandboxSection: "Sandbox",
  sandboxProfile: "Sandbox-Profil",
  noSandboxProfile: "Keine Sandbox",
  sandboxUnavailable: "nono ist auf diesem Rechner nicht installiert.",
  sandboxUnavailableForTaskProfile:
    "Das Sandbox-Profil ist bei Starts mit Aufgabenprofil nicht verfügbar.",
  sandboxProfileRefused: (name) => `${name} · nicht startbar`,
  sandboxProfilesRefused:
    'Nicht startbare Profile regeln das Netzwerk über den Proxy von nono, den nono bei Sessions nicht einsetzen kann. Die mitgelieferten (network_profile) startet ein eigenes Profil, das sie erweitert, mit "network_profile": null, dann ohne Netzwerkfilter. allow_domain und upstream_proxy musst du im Profil selbst entfernen; ein Profil, das es erweitert, behält sie.',
  sandboxHint:
    "Die Coding-CLI der Session läuft in nono mit diesem Sandbox-Profil. AgentPier ergänzt die Zugriffe, die seine eigenen Integrationen brauchen.",
  sandboxLoginLocal:
    "Die Sandbox kann die Anmeldung dieses Accounts nicht lesen: Claude Code legt sie im macOS-Schlüsselbund ab, den kein Sandbox-Profil öffnen darf. Die Session startet abgemeldet. Nutze für Sandbox-Sessions einen Claude-Account mit eigenem Profil.",
  sandboxLoginPending:
    "Die Anmeldung dieses Accounts liegt noch im macOS-Schlüsselbund, den die Sandbox nicht lesen kann. AgentPier verschiebt sie in den Ordner des Accounts, sobald keine Session dieses Accounts läuft. Bis dahin lässt sich keine Sandbox-Session starten. Beende die Sessions des Accounts und starte dann diese.",
  sandboxBadge: (sandboxProfile) => `Sandbox · ${sandboxProfile}`,
};
export const sessionWorkspaceCopy = {
  openNavigation: "Navigation öffnen",
  interruptKeyboardLabel: "Unterbrechen mit Control C",
  sessionTitleDescription: "Account entfernt",
  routeTitle: "Verbindungsroute",
  terminalTab: "Terminal",
  chatTab: "Chat",
  switchView: (current) => `${current}, Ansicht wechseln`,
  terminalTopbarDisconnected: "Verbindung getrennt · neuer Versuch …",
  chatNotice: "Terminal wird geladen …",
  keyboardToolbarAriaLabel: "Terminal-Tastatur",
  startedByAgent: (name) => `Gestartet von Agent ${name}`,
  ticket: (label) => `Ticket: ${label}`,
  sessionFooterLabel: "Die Session läuft bei geschlossenem Browser weiter.",
  changesTab: "Änderungen",
  changesTabCount: (n) =>
    `Änderungen, ${n} ${n === 1 ? "geänderte Datei" : "geänderte Dateien"}`,
};

export const sessionChangesCopy = {
  loading: "Änderungen werden geladen …",
  notRepository: "Der Ordner dieser Session ist kein Git-Repository.",
  workspace: "Arbeitsbereich",
  sessionDirectory: "Session-Ordner",
  baseMergeBase: (name) => `Seit der Abzweigung von ${name}`,
  baseStart: "Seit dem Start der Session",
  baseFirstOpen: "Seit diese Session nach dem Update zum ersten Mal angesehen wurde",
  baseHead: "Nur nicht committete Änderungen",
  noChanges: "Keine Änderungen in diesem Arbeitsbereich.",
  sendToAgent: (n) => `An Agent senden (${n})`,
  copiedLocked:
    "Der Chat stellt noch eine Nachricht zu, daher wurden die Review-Notizen stattdessen in die Zwischenablage kopiert.",
  copiedNoChat:
    "Diese Session hat keinen Chat. Die Review-Notizen wurden in die Zwischenablage kopiert.",
  batchTooLong:
    "Die Review-Notizen und der aktuelle Entwurf sind länger als 32.000 Zeichen. Erledige einige Kommentare oder sende zuerst den Entwurf.",
  showBatchTitle: "Review-Notizen",
  showBatchHint:
    "Die Zwischenablage ist hier nicht verfügbar. Kopiere die Review-Notizen und füge sie in die Eingabe des Agenten ein.",
};

export const sessionReloadCopy = {
  routeChanged: (from, to) =>
    `Die Route hat sich seit dem Start geändert (vorher: ${from}, jetzt: ${to}). Reasoning-Daten der bisherigen Unterhaltung können nicht übernommen werden.`,
  routeUnavailable: (from) =>
    `Der Provider-Zugang bietet für diese CLI keine Route mehr an (vorher: ${from}). Das Neuladen kann fehlschlagen; prüfe zuerst das Routing des Zugangs.`,
  modelNotKept: (displayed, model) =>
    `Das Modell „${displayed}“ ließ sich nicht übernehmen. Die Session läuft mit ${model} weiter, dem Modell, mit dem sie gestartet wurde. Wähle das Modell bei Bedarf in der Session neu.`,
  modelNotKeptDefault: (displayed) =>
    `Das Modell „${displayed}“ ließ sich nicht übernehmen. Die Session läuft mit dem Standardmodell der CLI weiter. Wähle das Modell bei Bedarf in der Session neu.`,
  retryCurrent: "Mit aktuellem Account erneut versuchen",
  switchTitle: "Mit anderem Account fortsetzen",
  switchSummary:
    "Setze dieselbe Unterhaltung mit einem anderen, bereits angemeldeten Account derselben CLI fort. Er erhält den gesamten Verlauf, auch die Dateien, die die CLI gelesen hat.",
  switchDetails:
    "Der Verlauf wird kopiert; Zugangsdaten bleiben getrennt und das Original bleibt bei seinem Account. Die Rückfragen von Claude Code zur Kopie und zum Vertrauen in den Ordner beantwortet AgentPier für dich.",
  switchNow: "Account wechseln und fortsetzen",
  targetAccount: "Zielaccount",
  chooseAccount: "Account auswählen …",
  noAccounts:
    "Lege unter CLIs & Erweiterungen › Accounts einen weiteren Account für diese CLI an und melde ihn zuerst an.",

  openTerminal: "Terminal öffnen",
  terminalHint:
    "Fragt die CLI nach Hooks oder Projektvertrauen, bestätige dies im Terminal. Das Neuladen läuft beim Schließen dieses Dialogs weiter.",
  submitting: "Anfrage zum Neuladen wird gesendet …",
  prepareFailed:
    "Die Anfrage konnte nicht vorbereitet werden. Verwende einen Browser mit Unterstützung für sichere Verbindungen.",
  title: "Neu laden & fortsetzen",
  hint: "Startet die CLI mit genau dieser Unterhaltung und aktualisierten Integrationen neu. Session, Chatentwurf und zugewiesene Hosts bleiben erhalten.",
  loading: "Fortsetzung dieser Unterhaltung wird geprüft …",
  now: "Jetzt neu laden",
  queue: "Auf Leerlauf warten",
  cancel: "Geplantes Neuladen abbrechen",
  interrupt: "Ich verstehe, dass sofortiges Neuladen die laufende Arbeit unterbricht.",
  uncertain:
    "Die Session arbeitet oder ihre Aktivität ist unklar. Warte auf bestätigten Leerlauf oder bestätige die Unterbrechung.",
  unsupported: "Diese Session kann nicht neu geladen werden.",
  unverified:
    "Die native Unterhaltung ist noch nicht verifiziert. Der laufende Prozess bleibt unverändert.",
  unverifiedStopped:
    "Diese Session ist beendet und ihre native Unterhaltung konnte nicht verifiziert werden, daher lässt sie sich nicht fortsetzen. Starte eine neue Session im selben Ordner oder entferne diese.",
  startNew: "Neue Session in diesem Ordner",
  remove: "Session entfernen",
  failed:
    "Neuladen fehlgeschlagen. Du kannst es mit derselben Unterhaltung erneut versuchen.",
  requestFailed:
    "Die Anfrage konnte nicht bestätigt werden. Wiederhole dieselbe Anfrage, um das Ergebnis sicher zu prüfen.",
  retry: "Anfrage wiederholen",
  waiting: "Neuladen geplant · warte auf Leerlauf",
  reloading:
    "Warte auf die fortgesetzte Unterhaltung · mögliche Rückfragen im Terminal bestätigen.",
  completed: "Unterhaltung mit aktualisierten Integrationen fortgesetzt.",
  promptHookReview:
    "Codex möchte einen neuen oder geänderten Hook prüfen lassen: Wähle im Terminal „Trust all and continue“. AgentPier ändert seinen eigenen Hook, wenn sich die Integrationen der Session ändern.",
  promptFolderTrust:
    "Claude Code fragt, ob du diesem Ordner vertraust: Wähle im Terminal „Yes, I trust this folder“.",
  promptStartup:
    "Die CLI wartet im Terminal auf eine Antwort. Beantworte sie dort; das Neuladen läuft danach weiter.",
  refresh: "Erneut prüfen",
};

export const sessionInterruptionCopy = {
  failedUnknown:
    "Diese Session wurde unterbrochen und konnte nicht automatisch fortgesetzt werden.",
  resuming: "Diese Session wurde unterbrochen und wird automatisch fortgesetzt …",
  disabled:
    "Diese Session wurde unterbrochen. Das automatische Fortsetzen ist aus; nutze „Neu laden & fortsetzen“, um sie fortzusetzen.",
  failed: (reason) =>
    `Diese Session wurde unterbrochen und konnte nicht automatisch fortgesetzt werden: ${reason}`,
  reasons: {
    "unsupported-session": "Diese Art Session lässt sich nicht fortsetzen.",
    "native-session-unverified":
      "Die Unterhaltung dieser Session konnte nicht bestätigt werden.",
    "prepare-failed": "Der Neustart konnte nicht vorbereitet werden.",
    "reload-failed": "Das Neuladen ist fehlgeschlagen.",
    timeout: "Die CLI hat die Unterhaltung nicht rechtzeitig bestätigt.",
    "attempt-interrupted": "AgentPier wurde während des Versuchs neu gestartet.",
  },
};

export const sessionListCopy = {
  agentBadge: (name) => `Agent ${name}`,
};
