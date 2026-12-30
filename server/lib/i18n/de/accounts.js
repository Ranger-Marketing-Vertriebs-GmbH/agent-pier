/** Existing German product copy, addressed through English semantic keys. */
export const accounts = Object.freeze({
  waitForPluginOperation: "Bitte die laufende Plugin-Verwaltung abwarten.",
  stopBeforeKeyChange:
    "Bitte vor einem Key-Wechsel die Sessions dieses Accounts beenden.",
  stopBeforeDelete: "Bitte zuerst die Sessions dieses Accounts beenden.",
  openCodeDataInUse:
    "OpenCode läuft noch mit diesen Daten. Vor dem ersten Start von OpenCode 2 kopiert AgentPier die Daten von OpenCode 1; bitte zuerst alle OpenCode-1-Sessions dieses Accounts beenden.",
  openCodeDataCopying:
    "AgentPier kopiert gerade die Daten von OpenCode 1. Bitte gleich noch einmal versuchen.",
  openCodeDataCopyFailed:
    "Die Daten von OpenCode 1 konnten nicht kopiert werden. OpenCode 2 wurde nicht gestartet, die Daten sind unverändert. Einzelheiten stehen im Serverprotokoll.",
  openCodeDataCopyNoSpace:
    "Für die Kopie der Daten von OpenCode 1 ist nicht genug Speicherplatz frei. OpenCode 2 wurde nicht gestartet, die Daten sind unverändert.",
  openCodeDataCopyNoAccess:
    "AgentPier darf die Daten von OpenCode 1 nicht lesen oder die Kopie nicht schreiben (Dateirechte). OpenCode 2 wurde nicht gestartet, die Daten sind unverändert.",
  openCodeDataCopyDamaged:
    "Die Datenbank von OpenCode 1 ist beschädigt und kann nicht kopiert werden. OpenCode 2 wurde nicht gestartet, die Daten sind unverändert.",
  openCodeDataCopyNotFound: "Diese Datenkopie gibt es nicht.",
  localAccountName: (toolName) => `${toolName} · Lokal`,
  notFound: "Account nicht gefunden.",
  localProfileReadOnly: "Das lokale Profil wird hier nicht verändert.",
  invalidApiKey: "Ungültiger API-Key.",
  invalidLaunchMode: "Ungültiger Startmodus für dieses CLI-Tool.",
  skipPermissionsAsRoot:
    "„Ohne Rückfragen“ ist nicht verfügbar, weil AgentPier als root läuft. Claude Code verweigert diesen Modus für root.",
  launchModeRequiresWorkSession:
    "Startmodi gelten nur für neue Coding-Sessions, nicht für die Anmeldung.",
  managedLoginRequired: "Bitte einen separaten Account für die Anmeldung anlegen.",
  apiKeyLoginConflict:
    "Dieses Profil verwendet einen API-Key. Für die Browser-Anmeldung bitte einen Account ohne API-Key anlegen.",
  cliNotInstalled: (toolName) => `${toolName} ist nicht installiert.`,
  supportedShellUnavailable: "Keine unterstützte lokale Shell verfügbar.",
  generatedProfileReadOnly: "Generierte Provider-Profile können nicht bearbeitet werden.",
  keyRotationOrRemoval: "Bitte den Key entweder ersetzen oder entfernen.",
  providerSwitchKeyRequired:
    "Beim Provider-Wechsel bitte einen neuen API-Key angeben oder den gespeicherten Key entfernen.",
  generatedProfileNotRemovable:
    "Generierte Provider-Profile behalten den Session-Verlauf und können nicht als Account entfernt werden.",
  invalidProfileModel: "Ungültiges Profilmodell.",
  providerProfileNoOAuth:
    "Provider-Profile verwenden API-Keys und können keine OAuth-Anmeldung starten.",
  codexConfigUnreadable:
    "Die Codex-Konfiguration dieses Accounts kann nicht gelesen werden. Bitte config.toml im Profil prüfen.",
  folderUnusable: (account, folder) =>
    `„${folder}“ im Profil des Accounts „${account}“ ist kein Ordner oder gehört einem anderen Benutzer. Ersetze es durch einen eigenen Ordner.`,
  folderReplaced: (account, folder) =>
    `Der Ordner „${folder}“ im Profil des Accounts „${account}“ ist ein Link. AgentPier verwendet ihn nicht: Sobald in einem Account eine Sandbox-Session lief, folgt es dort keinem Link. Ersetze ihn durch einen eigenen Ordner.`,
});
