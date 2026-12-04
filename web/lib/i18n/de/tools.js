export const toolInstallerCopy = {
  externalUpdateNotice: (name, found, required) =>
    `${name} ${found} ist älter als die Mindestversion ${required}. AgentPier hat diese Installation nicht eingerichtet und kann sie nicht aktualisieren: Aktualisiere sie mit dem Paketmanager, über den sie installiert wurde (zum Beispiel Homebrew oder npm). Sessions starten trotzdem.`,
  versionLabel: (version) => `Version ${version}`,
  versionUnknown: "Version unbekannt",
  updateRequiredBadge: "Update nötig",
  minimumVersion: (required) => `Mindestens ${required} erforderlich`,
  installedVersion: (version) => `Installiert: ${version}`,
  pinnedVersion: (version) => `Verfügbar: ${version}`,
  chromeForTesting: "Chrome for Testing von Google, Version fest in AgentPier hinterlegt",
  chromiumInstallationDescription:
    "AgentPier lädt den Browser selbst, prüft Größe und SHA-256 und legt ihn in seinem eigenen Ordner ab. Kein Homebrew, keine Administratorrechte.",
  unsupportedBadge: "Nicht unterstützt",
  unsupportedNotice: (name, found, minimum) =>
    `${name} ${found} wird noch nicht unterstützt: AgentPier arbeitet mit ${name} ab ${minimum}, aber nicht mit dieser neueren Hauptversion. Installiere eine unterstützte Version, um eine Session zu starten.`,
  updateRequiredNotice: (name, found, required) =>
    `${name} ${found} ist älter als die Mindestversion ${required}. Aktualisiere die CLI, um eine Session zu starten.`,
  versionUnknownNotice: (name) =>
    `AgentPier konnte die Version von ${name} nicht lesen. Die Session startet trotzdem; falls etwas nicht funktioniert, aktualisiere die CLI.`,
  updateCli: "CLI aktualisieren",
  updateBrowser: "Browser aktualisieren",
  browserUpdateDescription:
    "Lädt die in AgentPier hinterlegte neuere Version des Agenten-Browsers. Laufende Agenten-Browser behalten bis zu einem Neustart des Agentendienstes die bisherige Version.",
  browserUpdating: "Browser wird aktualisiert …",
  browserUpdated: "Browser aktualisiert",
  browserUpdateReady: "Browser-Update",
  updateTitle: (name) => `${name} aktualisieren`,
  updateDescription:
    "Aktualisiert die CLI auf dem AgentPier-Server. Laufende Sessions arbeiten weiter; neue oder neu geladene Sessions verwenden die aktualisierte Version.",
  migrationDescription:
    "Diese CLI wurde über npm von AgentPier installiert. Sie wird zuerst mit dem offiziellen Installationsskript auf eine native Installation umgestellt. Die bisherigen Programmdateien bleiben für laufende Sessions erhalten; Accounts und Unterhaltungen bleiben bestehen.",
  backgroundUpdateDescription:
    "Du kannst dieses Fenster schließen. Das Update läuft im Hintergrund weiter.",
  migrateNow: "Umstellen & aktualisieren",
  updateNow: "Jetzt aktualisieren",
  updating: "CLI wird aktualisiert …",
  updated: "CLI aktualisiert",
  updateReady: "CLI-Update",
  nativeInstaller: "Offizieller nativer Installer",
  nativeInstallationDescription:
    "Verwendet das offizielle Installationsskript im Benutzerverzeichnis des AgentPier-Servers. Die CLI behält ihren nativen Update-Mechanismus; Claude und OpenCode können automatisch aktualisieren. Account-Anmeldungen bleiben in ihren getrennten Profilen. Bestehende Installationen werden nicht ersetzt.",
  serverInstallationDescription:
    "Installiert wird auf dem Rechner, auf dem AgentPier läuft (Server).",
  installationPreparing: "Installation wird vorbereitet …",
  toolInstallDetailsText: "Zielverzeichnis auf dem Server",
  isolatedInstallationDescription:
    "AgentPier installiert die CLI in seinem eigenen Verzeichnis. Bestehende Installationen bleiben erhalten.",
  backgroundInstallationDescription:
    "Du kannst dieses Fenster schließen. Die Installation läuft im Hintergrund weiter.",
  toolInstallReason:
    "Eine andere CLI wird gerade installiert. Bitte warte, bis sie fertig ist.",
  refreshInstallationStatus: "Status aktualisieren",
  refreshingInstallationStatus: "Status wird aktualisiert …",
  githubCredentials: "GitHub-Zugänge",
  startingInstallation: "Installation startet …",
  reinstallationReady: "CLI fehlt – bereit zur erneuten Installation",
  retryInstallation: "Erneut installieren",
};
export const useToolInstallationCopy = {
  installationUnavailable: "Für dieses Tool ist keine Installation verfügbar.",
  cliNotDetected: "Die CLI wird noch nicht erkannt. Bitte den Status aktualisieren.",
};

export const sessionToolsCopy = {
  title: "Reverse Engineering",
  names: {
    rea: "REA",
    "craft-anything": "Craft Anything",
  },
  searchLabel: "REA und Craft Anything",
  launchHint:
    "Bei jeder neuen Session aus: Nur eine Session, für die du ein Tool einschaltest, erhält es samt seinen Tool-Definitionen. Eine laufende Session ändert das über „Neu laden & fortsetzen“.",
  launchSummary: (count) =>
    count === 1 ? "1 Reverse-Engineering-Tool" : `${count} Reverse-Engineering-Tools`,
  reloadHint:
    "Wird sofort gespeichert; die Session erhält die Änderung mit diesem oder dem nächsten „Neu laden & fortsetzen“.",
  reloadUnavailable:
    "Nicht installiert: Die Freigabe gilt, sobald das Tool wieder da ist.",
  connectNote:
    "AgentPier bindet dieses Tool an keine Coding-CLI: Gewähre es einer Session unter Neue Session › Erweiterungen oder einer laufenden über „Neu laden & fortsetzen“.",
  profileHint:
    "Standardmäßig aus. Sessions und Pipeline-Schritte dieses Profils erhalten nur die hier eingeschalteten Tools, solange sie installiert sind.",
};
