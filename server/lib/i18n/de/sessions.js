/** Existing German product copy, addressed through English semantic keys. */
export const sessions = Object.freeze({
  invalidAgentBusSelection: "Ungültige AgentBus-Auswahl.",
  invalidAgentAccess: "Ungültige Agenten-Freigabe.",
  agentAccessCodingOnly:
    "Nur laufende Coding-Sessions (Claude Code, Codex, OpenCode) können mit einem Agenten sprechen.",
  talkAgentNotFound:
    "Diesen Agenten gibt es nicht, oder diese Session darf nicht mit ihm sprechen.",
  talkInvalid:
    "Die Nachricht an den Agenten ist leer, länger als 8000 Zeichen oder enthält Steuerzeichen.",
  talkLimit: (seconds) =>
    `Zu viele Nachrichten zwischen dieser Session und dem Agenten. Versuche es in ${seconds} Sekunden erneut.`,
  talkAccessRevoked:
    "Der AgentPier-Zugriff dieser Session ist beendet oder wurde erneuert; dieser Aufruf erreicht die Agenten nicht.",
  talkUnavailable: "Der Agent ist gerade nicht erreichbar.",
  invalidSandboxProfile: "Ungültiges Sandbox-Profil.",
  sandboxTemporaryFolder:
    "Die Session wurde nicht gestartet: Für die Sandbox ließ sich im Ordner der Session kein temporärer Ordner anlegen.",
  sandboxFolderReplaced:
    "Die Session wurde nicht gestartet: Ein Ordner, den die Sandbox freigeben würde, wurde durch einen Link ersetzt oder gehört einem anderen Benutzer.",
  sandboxProfileUnverified:
    "Die Session wurde nicht gestartet oder neu geladen: nono hat ihr Sandbox-Profil nicht bestätigt. Prüfe das Profil mit „nono profile validate“ oder wähle ein anderes. Die Antwort von nono steht im Server-Log.",
  filesLeft:
    "Die Session wurde gelöscht, aber einige ihrer Dateien ließen sich nicht entfernen. Einzelheiten stehen im Server-Log.",
  sandboxUnavailable:
    "nono ist auf diesem Rechner nicht installiert. Die Session wurde nicht gestartet.",
  sandboxProfileUnknown:
    "Dieses Sandbox-Profil ist nicht verfügbar. Bitte wählen Sie ein anderes.",
  sandboxProfileNeedsProxy: (profile, override) =>
    `Die Session wurde nicht gestartet oder neu geladen: nono kann das Sandbox-Profil „${profile}“ hier nicht starten, weil es das Netzwerk über den Proxy von nono regelt. Wähle ein anderes Profil, oder lege ein eigenes an, das dieses erweitert und das abschaltet: "network": { ${override} }. Der Netzwerkfilter entfällt damit.`,
  sandboxProfileSetsProxy: (profile, settings) =>
    `Die Session wurde nicht gestartet oder neu geladen: nono kann das Sandbox-Profil „${profile}“ hier nicht starten, weil es das Netzwerk über den Proxy von nono regelt (${settings}). Wähle ein anderes Profil, oder entferne diese Einstellung dort, wo sie steht: im Profil selbst oder in einem, das es erweitert. Ein Profil, das dieses nur erweitert, behält sie.`,
  sandboxProfileNoAnswer: (profile) =>
    `Die Session wurde nicht neu geladen, ihre CLI läuft weiter: nono hat nicht rechtzeitig geantwortet, ob es das Sandbox-Profil „${profile}“ starten kann. Versuche es später erneut.`,
  sandboxNotForLogin: "Login-Sessions können nicht in der Sandbox laufen.",
  sandboxLoginPending:
    "Die Session wurde nicht gestartet: Die Anmeldung dieses Accounts liegt noch im macOS-Schlüsselbund, den eine Sandbox nicht lesen kann. Beende die Sessions des Accounts; AgentPier verschiebt die Anmeldung dann in den Ordner des Accounts. Starte die Sandbox-Session danach erneut.",
  sandboxNotForPipeline:
    "Pipeline-Stufen können in dieser Version nicht in der Sandbox laufen.",
  sandboxNotForTaskProfile:
    "Das Sandbox-Profil ist bei Starts mit Aufgabenprofil nicht verfügbar.",
  sandboxProfilesRateLimited:
    "Zu viele Abfragen der Sandbox-Profile. Bitte in einer Minute erneut versuchen.",
  // A sign-in session's name; the browser renders it in its own language (nameKey).
  loginName: (accountName) => `${accountName} · Anmeldung`,
  sessionLimitReached:
    "Maximal 30 Sessions gleichzeitig. Bitte zuerst eine Session beenden.",
  loginSessionOpen: (name) =>
    `Die Anmelde-Session „${name}“ dieses Accounts ist noch offen. Schließe die Anmeldung ab oder beende die Session, bevor du eine Session startest.`,
  loginStarting:
    "Für diesen Account startet gerade eine Anmeldung. Warte, bis sie fertig ist, und starte die Session dann.",
  stopBeforeLogin:
    "Bitte die laufenden Sessions dieses Accounts vor einer neuen Anmeldung beenden.",
  invalidAdapterConfiguration: "Die Adapter-Konfiguration der Session ist ungültig.",
  invalidNativeBinding: "Ungültige native Session-Zuordnung.",
  invalidNativeBindingKey: "Ungültiger Schlüssel für die native Session-Zuordnung.",
  nativeProjectMismatch: "Die native Session gehört zu einem anderen Projekt.",
  nativeProcessAlreadyBound:
    "Ein anderer laufender Prozess hat diese Session bereits zugeordnet.",
  codexHooksCannotBeMerged:
    "Die temporären Codex-Hooks können nicht sicher ergänzt werden.",
  unknownCodexHookFormat: "Die temporären Codex-Hooks haben ein unbekanntes Format.",
  activityWorking: "Arbeitet",
  activityReady: "Bereit",
  activityLimited: "Limit erreicht",
  activityWaiting: "Wartet auf Eingabe",
  activityUnknown: "Aktivität unbekannt",
  activityStopped: "Beendet",
  shellConfigurationRestricted:
    "Shell-Sessions verwenden nur das lokale Terminal ohne AgentBus oder CLI-Startmodus.",
  shellModelPickerUnavailable: "Modellauswahl ist in Shell-Sessions nicht verfügbar.",
  loginModelPickerUnavailable: "Modellauswahl ist während der Anmeldung nicht verfügbar.",
  stopped: "Die Session ist beendet.",
  nativeProcessStopped: "Der native Session-Prozess wurde beendet.",
  nativeSessionIdMissing: "Die native Session-ID fehlt.",
  nativeBindingAlreadyExists: "Diese native Session-Zuordnung existiert bereits.",
  invalidName: "Ungültiger Session-Name.",
  notFound: "Session nicht gefunden.",
  invalidOptions: "Ungültige Session-Optionen.",
  invalidTool: "Ungültiges Tool für die Session.",
  invalidWorkingDirectory: "Ungültiges Arbeitsverzeichnis.",
  invalidExecutable: "Ungültige ausführbare Datei.",
  invalidArguments: "Ungültige Befehlsargumente.",
  invalidEnvironment: "Ungültige Umgebungsvariablen.",
  alreadyExists: "Die Session existiert bereits.",
  invalidControlKeys: "Ungültige Steuertasten.",
  invalidSubmitFlag: "Ungültige Angabe zum Absenden.",
  reloading: "Die Session wird neu geladen.",
  stopBeforeDelete: "Bitte die laufende Session vor dem Löschen beenden.",
  toolAccessIneligible:
    "Reverse Engineer Anything und Craft Anything lassen sich nur einer Coding-Session gewähren, keiner Anmelde-Session, keinem Terminal und keinem Pipeline-Schritt.",
  toolsStandaloneOnly:
    "AgentPier-Tools sind nur in eigenständigen Coding-Sessions verfügbar.",
  nativeModelNativeOnly:
    "Ein natives Modell kann nur für eine native Coding-Session gewählt werden.",
  invalidNativeModel:
    "Das native Modell muss eine exakte Modellkennung mit höchstens 200 Zeichen sein.",
});
