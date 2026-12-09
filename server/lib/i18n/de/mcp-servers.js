export const mcpServers = {
  invalidName:
    "Bitte einen Servernamen mit 1 bis 30 Zeichen aus Buchstaben, Ziffern, Unterstrich oder Bindestrich eingeben; das erste Zeichen muss ein Buchstabe sein.",
  nameTaken: "Dieser Servername ist bereits vergeben.",
  invalidTransport: "Bitte HTTP, SSE oder stdio als Verbindung wählen.",
  transportLocked: "Die Verbindungsart eines Servers lässt sich nicht ändern.",
  invalidCwd: "Bitte ein absolutes Arbeitsverzeichnis angeben.",
  invalidStartupTimeout:
    "Bitte als Start-Timeout ganze Sekunden von 1 bis 600 angeben oder das Feld leer lassen.",
  invalidToolTimeout:
    "Bitte als Tool-Timeout ganze Sekunden von 1 bis 3600 angeben oder das Feld leer lassen.",
  commandNotFound:
    "Der Befehl wurde nicht gefunden oder ist nicht ausführbar. Bitte einen installierten Befehl oder einen absoluten Pfad angeben.",
  invalidTarget: "Dieses Ziel unterstützt keine MCP-Server.",
  invalidRequest: "Ungültige Anfrage für MCP-Server.",
  notFound: "MCP-Server nicht gefunden.",
  conflict: "Der MCP-Server wurde inzwischen geändert. Bitte neu laden.",
  stdioConfirmationRequired:
    "Ein stdio-Server führt einen Befehl mit deinen Rechten und ohne Sandbox aus. Bitte bestätigen.",
  stdioTelegramSenders:
    "Agenten mit eigenem Telegram-Bot für andere Personen können keine stdio-Server nutzen: Diese führen Befehle auf diesem Rechner aus. Entfernte Server bleiben möglich; trenne zuerst den Bot, um einen stdio-Server zu nutzen.",
  agentNotEligible:
    "Diesem Agenten lassen sich keine MCP-Server zuordnen: Temporäre Teammitglieder erhalten sie über die Teamfreigabe, archivierte Agenten gar nicht.",
  oauthNotOAuth: "Dieser Server meldet sich nicht mit OAuth an.",
  oauthNotCompiled:
    "Der Server ist noch nicht aktiv. Bitte ihn einem Agenten zuordnen und warten, bis die Assistenz läuft.",
  oauthPlainHttpRemote:
    "OAuth braucht HTTPS oder den AgentPier-Rechner selbst. Bitte AgentPier über Tailscale (HTTPS) oder direkt auf dem AgentPier-Rechner öffnen.",
  oauthLoopbackRedirect:
    "Die Anmeldung kehrt zur lokalen Adresse des AgentPier-Rechners zurück. Bitte AgentPier direkt auf diesem Rechner öffnen oder Tailscale (HTTPS) einrichten.",
  oauthStateInvalid:
    "Diese Anmeldung ist abgelaufen, wurde ersetzt oder ist unbekannt. Bitte die Anmeldung neu starten.",
  oauthNoDynamicRegistration:
    "Dieser Anbieter unterstützt keine automatische Client-Registrierung. Er verlangt einen vorab registrierten Client oder ein Client-Metadatendokument, das AgentPier noch nicht einrichten kann. Bietet der Anbieter diesen Server als MCP-Paket an, etwa mit API-Schlüssel, bitte stattdessen das Paket hinzufügen.",
  oauthResourceMismatch: (resource) =>
    `Der Anbieter nennt für diesen Server die Adresse ${resource}. Bitte diese Adresse beim Server eintragen und die Anmeldung erneut starten.`,
  oauthRedirectRejected: (redirect) =>
    `Der Anbieter hat die Rücksprungadresse ${redirect} abgelehnt.`,
  oauthSessionMissing:
    "Die Anmelde-Session ist nicht mehr gültig. Bitte die Anmeldung neu starten.",
  oauthCliTimeout:
    "Die Anmeldung hat nicht rechtzeitig geantwortet. Bitte erneut versuchen.",
  oauthRuntimeUnavailable: "Die Assistenz-Laufzeit ist nicht verfügbar.",
  oauthRuntimeBusy:
    "Der Agentendienst wird gerade gewartet oder neu gestartet. Bitte gleich erneut versuchen.",
  oauthLoginFailed: "Die OAuth-Anmeldung ist fehlgeschlagen. Bitte erneut versuchen.",
  oauthLogoutFailed:
    "Die OAuth-Anmeldung des Servers ließ sich nicht entfernen. Bitte erneut versuchen.",
  oauthLogoutDeferred:
    "Gespeichert. Die bisherige OAuth-Anmeldung ließ sich gerade nicht entfernen; AgentPier versucht es im Hintergrund weiter. Bis dahin bleibt ein Server mit demselben Namen und derselben Adresse inaktiv.",
  oauthRateLimited:
    "Zu viele OAuth-Anmeldungen und -Abmeldungen. Bitte in einer Minute erneut versuchen.",
  oauthLogoutPending:
    "Die bisherige Anmeldung wird noch entfernt. Bis dahin ist der Server nicht aktiv.",
  cliNotConflict:
    "Dieser Eintrag in der CLI steht nicht mehr im Konflikt. Bitte neu laden.",
  cliFindChanged:
    "Der Eintrag in der CLI hat sich seit der Anzeige geändert. Bitte neu laden.",
  cliNotAdoptable:
    "AgentPier kann diesen Eintrag nicht übernehmen, ohne Einstellungen zu verlieren, die es nicht verwaltet.",
  cliFindEnvReferences:
    "Der Eintrag nutzt Verweise auf Umgebungsvariablen oder Dateien (${…}, {env:…}, {file:…}). Eine andere CLI oder ein Agent würde sie anders lesen; er bleibt deshalb in der CLI.",
  cliChangeEnvReferences:
    "Die Änderung nutzt Verweise auf Umgebungsvariablen oder Dateien (${…}, {env:…}, {file:…}). Eine andere CLI oder ein Agent würde sie anders lesen; sie lässt sich deshalb nicht übernehmen.",
  valueReference:
    "AgentPier speichert Werte wörtlich. Verweise wie ${…}, {env:…} oder {file:…} würden die CLIs jeweils anders auflösen und Agenten gar nicht; bitte den Wert selbst eintragen.",
  cliChangeNotAdoptable:
    "Die Änderung lässt sich nicht übernehmen: Die Verbindungsart weicht ab oder der Eintrag nutzt Einstellungen, die AgentPier nicht verwaltet.",
  placeholderInvalid:
    "Nur {agent.workspace} und {agent.attachments} sind als Platzhalter erlaubt, und nur in den Argumenten, im Arbeitsverzeichnis und in den Einstellungen eines lokalen Servers: als ganzer Wert oder mit einem Unterordner wie {agent.workspace}/ausgabe, in einem Argument auch nach festem Text wie --dir=. Weder . noch .. dürfen folgen.",
  cliPlaceholderUnsupported:
    "Coding-CLIs bekommen keine Server mit Agenten-Platzhaltern: Ihre Konfiguration gilt für jede Session gleich. Gib solche Server nur Agenten.",
  cliTransportUnsupported:
    "Diese Coding-CLI unterstützt die Verbindungsart des Servers nicht.",
  cliCwdUnsupported:
    "Diese Coding-CLI kann einen lokalen Befehl nicht in einem Arbeitsverzeichnis starten. Bitte das Arbeitsverzeichnis entfernen oder nur Codex oder OpenCode wählen.",
  cliStatusConflict:
    "Der Eintrag wurde in der CLI von Hand geändert. AgentPiers Fassung schreiben oder die Änderung übernehmen.",
  cliStatusNameTaken:
    "Die CLI hat schon einen eigenen Eintrag mit diesem Namen. Übernehmen, um ihn AgentPier zu überlassen.",
  cliReasonUnreadable: "Die Konfiguration der CLI kann nicht gelesen werden.",
  cliReasonTooLarge:
    "Die Konfiguration der CLI ist größer als 64 MiB; AgentPier liest und ändert sie nicht.",
  cliReasonChanged:
    "Die Konfiguration der CLI wurde laufend geändert und konnte nicht geschrieben werden. Bitte später erneut versuchen.",
  cliReasonLayout:
    "Die Konfiguration der CLI lässt sich nicht gezielt bearbeiten, ohne andere Einträge zu verändern.",
  cliReasonWriteFailed: "Die Konfiguration der CLI kann nicht geschrieben werden.",
  cliReasonFailed:
    "Die MCP-Server dieser CLI konnten nicht vorbereitet werden. AgentPier versucht es beim nächsten Session-Start erneut.",
  cliReasonInvalid: "Diese Coding-CLI kann den Server so nicht eintragen.",
  cliReasonDuplicate:
    "Die CLI führt diesen Namen mehrfach. Bitte einen der Einträge in der CLI entfernen.",
  cliReasonPackage: "Das Paket des Servers ist noch nicht installiert oder fehlt.",
  cliReasonProxy:
    "Die Werte des Servers liegen im Key-Vault und erreichen die CLI über AgentPiers MCP-Proxy, der noch nicht läuft. AgentPier schreibt den Eintrag erneut, sobald er läuft.",
  cliReasonVault:
    "Die Header-Werte des Servers liegen im Key-Vault, den AgentPier gerade nicht nutzt. Bitte die Header in AgentPier neu eingeben.",
  cliFindProxyEntry:
    "Der Eintrag zeigt auf AgentPiers MCP-Proxy und funktioniert nur über ihn; er wird nicht als Server übernommen.",
  cliLoginNotBound:
    "Der Server ist Codex nicht zugeordnet. Bitte Codex unter den Coding-CLIs des Servers auswählen.",
  cliLoginNotInEffect:
    "Codex führt den Eintrag dieses Servers nicht, etwa weil ein eigener Eintrag in Codex den Namen belegt. Bitte zuerst den Status des Servers in Codex klären.",
  cliLoginAccountInvalid:
    "Anmelden lässt sich nur in einem von AgentPier verwalteten Codex-Account. Im eigenen Codex-Profil bitte codex mcp login im Terminal ausführen.",
  cliLoginCodexMissing:
    "Für die Anmeldung muss Codex auf dem AgentPier-Rechner installiert sein.",
  cliLoginLimit:
    "Zu viele offene Codex-Anmeldungen. Bitte eine abschließen oder abbrechen und erneut versuchen.",
  cliLoginPrepareFailed:
    "Der Codex-Account ließ sich nicht vorbereiten. Bitte erneut versuchen, sobald keine Plugin-Aktion mehr läuft.",
  cliLoginEnded:
    "Die Anmeldung wurde beendet, bevor Codex sie starten konnte (abgebrochen oder ersetzt).",
  cliLoginFailed: "Codex konnte die Anmeldung nicht starten. Bitte erneut versuchen.",
  managedLocked:
    "AgentPier verwaltet diesen Server für ein Tool. Name, Befehl, Argumente, Arbeitsverzeichnis, Paket und die verwalteten Umgebungsvariablen lassen sich nur auf dessen Karte unter CLIs & Erweiterungen › Installation ändern; eigene Umgebungsvariablen, Timeouts und Zuweisungen bleiben hier änderbar.",
  managedSessionOnly:
    "Reverse Engineer Anything und Craft Anything sind an keine CLI gebunden: Eine Session erhält sie einzeln unter Neue Session › Erweiterungen oder später über Neu laden & fortsetzen.",
  managedRemoveThroughTool:
    "AgentPier verwaltet diesen Server für ein Tool. Er lässt sich nur über dessen Karte unter CLIs & Erweiterungen › Installation entfernen.",
  headersReenter:
    "Bitte alle Header-Werte neu eingeben: Die Werte im Key-Vault lassen sich nicht auf die neue Adresse des Servers übertragen und nicht auf Header, die der Key-Vault nicht annimmt.",
  headersVaultFull:
    "Der Key-Vault ist voll: Der neue Header-Wert lässt sich nicht speichern. Bitte nicht mehr benötigte Tokens oder Header-Werte entfernen und erneut versuchen.",
  headerValueReserved:
    "Ein Header-Wert darf nicht mit der Markierung beginnen, die AgentPier für Werte im Key-Vault verwendet.",
};
