/** German operator script output (LANG/LC_ALL de_*), keyed like en/scripts.js. */
export const scripts = Object.freeze({
  invalidSystemdValue: "Ungültiger Wert für die systemd-Konfiguration.",
  invalidServicePath: "Ungültiger absoluter Dienstpfad.",
  serviceNameConflict:
    "Der Dienstname wird von einer anderen Installation verwendet. Bestehende Datei bleibt unverändert.",
  unsupportedServicePlatform: (start) =>
    `Die Dienstinstallation unterstützt macOS und Linux mit systemd. Alternativ ${start} ausführen.`,
  userServiceUnavailable:
    "AgentPier-Dienst ist nicht geladen oder der systemd-Benutzerdienst ist nicht erreichbar.",
  buildRequired: "Bitte zuerst npm run build ausführen.",
  systemctlUnavailable: (start) =>
    `systemctl --user ist nicht erreichbar. Linux mit systemd und eine aktive Benutzer-Session sind erforderlich; alternativ ${start} verwenden.`,
  serviceNotLoaded: "AgentPier-Dienst ist nicht geladen.",
  deploymentHeading: "Dein Terminal. Überall.",
  browserCheckName: (toolName) => `Browserprüfung ${toolName}`,
  httpsPortsOccupied:
    "Alle vorgesehenen HTTPS-Ports sind belegt. Vorhandene Freigaben bleiben unverändert.",
  tailscalePortChoice: (host) =>
    `HTTPS-Port für AgentPier im eigenen Tailnet: 443 ergibt https://${host} (Adresse ohne Port), 8443 ergibt https://${host}:8443.`,
  tailscalePortQuestion: (port) => `Port (443, 8443 oder ein anderer) [${port}]: `,
  tailscalePortInvalid: "443, 8443 oder einen anderen Port von 1 bis 65535 eingeben.",
  tailscalePortTaken: (port) =>
    `Port ${port} ist von einer anderen Tailscale-Freigabe belegt.`,
  tailscaleEarlierShare: (port) =>
    `Die frühere AgentPier-Freigabe auf Port ${port} bleibt bestehen. Entfernen mit: tailscale serve --https=${port} off`,
  tailscaleDisconnected:
    "Tailscale ist nicht verbunden. Mit sudo tailscale up anmelden und den Befehl danach erneut ausführen.",
  previewServeFailed: (port, reason) =>
    `Vorschau-Port ${port} ist nicht über Tailscale freigegeben (${reason === "occupied" ? "von einer anderen Freigabe belegt" : reason}).`,
  previewServeCommands: "Freigabe von Hand einrichten:",
  tailscaleIdentityUnavailable: "Tailscale-Identität konnte nicht ermittelt werden.",
  remoteAccessConfigured: (remoteUrl, service) =>
    `Fernzugriff eingerichtet: ${remoteUrl}\nJedes Mitglied des eigenen Tailnets erreicht die Anmeldeseite; wer AgentPier nutzt, entscheidet die AgentPier-Anmeldung. Dienst mit ${service} neu laden.`,
  serverListening: (port) => `AgentPier läuft auf http://127.0.0.1:${port}`,
  serverListeningNetwork: (urls) =>
    `Netzwerkzugriff aktiv ohne TLS. Erreichbar unter:\n${urls.map((url) => `  ${url}`).join("\n")}`,
  setupCodeStart: (code, command) =>
    `Noch kein Besitzerkonto angelegt. Wer es über das Netzwerk anlegt, braucht den Einrichtungscode ${code} (${command} zeigt ihn erneut). Direkt auf diesem Rechner ist keiner nötig.`,
  setupCodeShown: (code) =>
    `Einrichtungscode: ${code}\nGib ihn ein, wenn du das Besitzerkonto über das Netzwerk anlegst. Direkt auf dem AgentPier-Rechner und über das eigene Tailscale-Konto ist keiner nötig.`,
  setupCodeUsersExist:
    "Es gibt Benutzer, aber kein Besitzerkonto: Lege es direkt auf dem AgentPier-Rechner (http://127.0.0.1) oder über das eigene Tailscale-Konto an. Über das Netzwerk ist das dann nicht möglich, auch nicht mit einem Code.",
  setupCodeOwnerExists:
    "Das Besitzerkonto ist bereits angelegt; es gibt keinen Einrichtungscode mehr.",
  serverListenFailed: (bind, port, code) =>
    `AgentPier konnte nicht auf ${bind}:${port} lauschen (${code}). Bitte Bind-Adresse und Port prüfen.`,
  serviceFileMustBeRegular: "Die Dienstdatei darf kein Symlink oder Verzeichnis sein.",
  absoluteXdgConfigRequired: "XDG_CONFIG_HOME muss ein absoluter Pfad sein.",
  invalidServerPort: "AGENTPIER_PORT muss zwischen 1024 und 65535 liegen.",
  invalidPortCount: "AGENTPIER_PORT_COUNT muss eine ganze Zahl ab 1 sein.",
  portCountWithoutPort: "AGENTPIER_PORT_COUNT ist gesetzt, AGENTPIER_PORT aber nicht.",
  devPortBlockTooSmall: (count) =>
    `npm run dev braucht zwei Ports aus dem Block, er hat nur ${count} (AGENTPIER_PORT_COUNT=${count}). Stattdessen npm run build && npm start verwenden.`,
  devPortOutOfRange: (port) =>
    `Der Vite-Port ${port} liegt über 65535; AGENTPIER_PORT muss kleiner sein.`,
  serviceUsage: (service) => `Verwendung: ${service} install|restart|status|stop`,
  webServiceStopped: "Webdienst gestoppt. Terminal-Sessions laufen in tmux weiter.",
  serviceRestartAsRoot: (service) =>
    `„${service} restart“ als der Benutzer ausführen, unter dem AgentPier läuft, nicht als root: Der Dienst gehört diesem Benutzer.`,
  webServiceRestarted:
    "Webdienst neu gestartet. Terminal-Sessions laufen in tmux weiter.",
  sshConfigUsage: (command) => `Verwendung: ${command} remove`,
  sshConfigRemoved: "AgentPier-Block aus ~/.ssh/config entfernt.",
  sshConfigAbsent: "~/.ssh/config enthält keinen AgentPier-Block.",
  sshConfigRefused: (code) =>
    `~/.ssh/config wurde nicht geändert (${code}). Entferne den Block zwischen „# BEGIN AgentPier“ und „# END AgentPier“ von Hand.`,
  tailscaleUrlMissing: "Tailscale URL fehlt.",
  userServiceConfigured: (port) =>
    `AgentPier-Benutzerdienst eingerichtet: http://127.0.0.1:${port}`,
  serviceConfigured: (port) => `AgentPier-Dienst eingerichtet: http://127.0.0.1:${port}`,
  remoteUsage: (commands, remote) =>
    `Verwendung: ${remote} <${commands}> [--bind 0.0.0.0|::] [--host <Name>]... [--add <Name>] [--remove <Name>] [--accept-plain-http] [--no-restart]`,
  remoteFlagValueRequired: (flag) => `${flag} benötigt einen Wert.`,
  remoteStatus: (enabled, bind, dataDir) =>
    `Netzwerkzugriff: ${enabled ? `aktiv auf ${bind}` : "aus"} · Datenverzeichnis ${dataDir}\nErreichbare Adressen bei aktivem Modus:`,
  remotePlainHttpWarning:
    "WARNUNG: Netzwerkzugriff ohne TLS. Passwort und Inhalte gehen unverschlüsselt durchs Netz. Keine Push-Benachrichtigungen und keine PWA-Installation. Nur in vertrauenswürdigen Netzen verwenden und keine Portweiterleitung ins Internet einrichten. Auch über IPv6 oder eine öffentliche Adresse darf der Port nicht aus dem Internet erreichbar sein; im Zweifel die Firewall des Rechners prüfen.",
  remoteAcceptRequired: "Zum Einschalten --accept-plain-http angeben.",
  remoteRestartSkipped:
    "Neustart übersprungen. Änderungen gelten nach dem nächsten Dienststart.",
  remoteServiceMissing: (service, start) =>
    `Kein installierter Dienst gefunden. Neustart manuell mit ${service} oder ${start}.`,
  remoteRestarted: "Dienst neu gestartet und erreichbar.",
  remoteUnhealthy: (port) =>
    `Dienst antwortet nach dem Neustart nicht auf http://127.0.0.1:${port}/api/health. Bitte Dienststatus prüfen.`,
  remoteHostNotListed: (host) => `${host} steht nicht in der Hostliste.`,
  remoteAuditFailed: "Der Audit-Eintrag konnte nicht geschrieben werden.",
  tailscaleCommandFailed: (command, output) =>
    `tailscale ${command} ist fehlgeschlagen:\n${output}`,
  tailscaleNotInstalled:
    "Tailscale ist auf diesem Computer nicht installiert. Tailscale installieren (https://tailscale.com/download), mit tailscale up anmelden und den Befehl danach erneut ausführen.",
  tailscaleLoginRequired: (url) =>
    `Tailscale verlangt eine Anmeldung. Diesen Link öffnen und den Befehl danach erneut ausführen:\n${url}`,
});
