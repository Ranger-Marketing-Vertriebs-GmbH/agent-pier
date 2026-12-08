/** German browser-visible server messages, addressed through English semantic keys. */
export const providers = Object.freeze({
  invalidAccessSelection: "Ungültige Zugriffsauswahl für die Session.",
  nativeOrProviderModel:
    "Bitte entweder ein natives Modell oder ein Provider-Modell wählen.",
  connectionRequiredForModel:
    "Bitte für das Provider-Modell einen Provider-Zugang wählen.",
  nativeAccountToolMismatch: "Der native Account gehört nicht zum gewählten CLI.",
  connectionRequiresWorkSession: "Provider-Zugänge benötigen eine Coding-Session.",
  apiKeyRequiredForSession:
    "Bitte vor dem Start dieser Session einen Provider-API-Key hinterlegen.",
  apiKeyRequiredForAccount:
    "Bitte vor dem Start dieses Accounts einen Provider-API-Key hinterlegen.",
  connectionToolUnsupported:
    "Dieser Provider-Zugang unterstützt das gewählte CLI nicht oder hat keinen angegebenen Zugriff auf die Responses API.",
  invalidModelId: "Ungültige Modell-ID.",
  modelNotInCatalog:
    "Das Modell ist nicht im unterstützten Provider-Katalog. Bitte den Katalog aktualisieren oder ein anderes Modell wählen.",
  catalogRefreshFailed:
    "Die Katalogaktualisierung ist fehlgeschlagen; der bisherige Katalog bleibt verfügbar.",
  invalidConnectionFields: "Ungültige Angaben für den Provider-Zugang.",
  invalidApiKey: "Ungültiger Provider-API-Key.",
  invalidKeyRemoval: "Ungültige Auswahl zum Entfernen des Keys.",
  responsesAccessBoolean:
    "Der Zugriff auf die Responses API muss ausdrücklich als Wahrheitswert angegeben werden.",
  connectionNotFound: "Provider-Zugang nicht gefunden.",
  connectionPreparingSession:
    "Mit dieser Verbindung wird gerade eine Session vorbereitet. Bitte nach dem Session-Start erneut versuchen.",
  responsesEntitlementZaiOnly:
    "Die Responses-Berechtigung gilt nur für Z.ai-Verbindungen.",
  unknownProvider: "Unbekannter Provider.",
  invalidProviderSelection:
    "Ungültige Provider-Auswahl. Modellgrenzen ermittelt der Server.",
  providerToolUnsupported: "Dieser Provider unterstützt das gewählte CLI nicht.",
  zaiCodexRequiresResponses:
    "Z.ai mit Codex erfordert einen Account mit Zugriff auf die Responses API. Reine Chat-Accounts werden nicht unterstützt.",
  responsesAccessZaiCodexOnly: "Der Responses-Zugriff gilt nur für Z.ai mit Codex.",
  claudeVersionUnverified:
    "Die Version von Claude Code konnte nicht geprüft werden. Bitte den Start wiederholen; falls das Problem bleibt, prüfen, ob das CLI auf --version antwortet.",
  contextLimitUnverified:
    "Für dieses Modell ist keine geprüfte Kontextgrenze bekannt. Bitte den Katalog aktualisieren, bevor es in Claude Code gestartet wird.",
  managedConfigInvalid:
    "Die verwaltete Provider-Konfiguration ist ungültig. Bitte vor dem Start reparieren.",
  managedOpenCodeConfigInvalid:
    "Die verwaltete OpenCode-Konfiguration ist ungültig. Bitte vor dem Start reparieren.",
  unsafeConnectionStorage: "Unsicherer Speicher für Provider-Zugänge.",
  unsafeConnectionDirectory: "Unsicheres Verzeichnis für Provider-Zugänge.",
  invalidConnectionStorage: "Ungültiger Speicher für Provider-Zugänge.",
  invalidEndpoint: "Ungültige Einstellungen für den eigenen Endpunkt.",
  invalidEndpointUrl:
    "Gib eine http- oder https-Basis-URL ohne Zugangsdaten, Query oder Fragment an.",
  endpointUrlPlaceholder:
    "Ersetze den Platzhalter in spitzen Klammern, etwa <resource>, durch deinen eigenen Wert, zum Beispiel den Namen deiner Azure-Ressource.",
  invalidEndpointHeader: "Dieser Name für den Auth-Header ist nicht erlaubt.",
  invalidEndpointRouting: "Die CLI-Zuordnung der Verbindung ist ungültig.",
  invalidEndpointCapabilities: "Die Adapter-Fähigkeiten der Verbindung sind ungültig.",
  invalidEndpointModels:
    "Ungültige Modellliste: Prüfe IDs, Duplikate und Token-Grenzen (1024 bis 10.000.000).",
  endpointUrlNotAllowed:
    "Diese Endpunkt-Adresse ist nicht erlaubt. Unverschlüsseltes http ist nur für lokale, private oder Tailscale-Adressen erlaubt.",
  endpointHostUnresolved:
    "Der Endpunkt-Host konnte nicht aufgelöst werden. Prüfe Netzwerk, VPN oder Tailscale-Verbindung.",
  endpointProtocolDisabled:
    "Dieser Endpunkt bietet das Protokoll nicht an, das diese CLI braucht.",
  endpointModelUnknown: "Das Modell ist in dieser Endpunkt-Verbindung nicht eingetragen.",
  endpointContextRequired:
    "Trage für dieses Modell in der Endpunkt-Verbindung die Kontextgröße ein, bevor du es startest.",
  endpointKeyReentryRequired:
    "Die Endpunkt-Adresse oder der Auth-Header hat sich geändert. Gib den API-Key erneut ein oder entferne ihn.",
  endpointTestBusy:
    "Ein anderer Endpunkt-Test läuft gerade. Versuche es gleich noch einmal.",
  endpointTestConnectionInvalid:
    "Nur eigene Endpunkt-Verbindungen können getestet werden.",
  modelAccessUnavailable:
    "Der Modellzugang von AgentPier ist nicht verfügbar; starte AgentPier neu.",
  providerKeyUnreadable:
    "Dieser Provider-API-Key kann nicht gelesen werden. Gib ihn in AgentPier erneut ein.",
  providerKeyNoLongerAvailable:
    "Dieser Provider-API-Key ist nicht mehr verfügbar: Er liegt nur in einem Key-Vault, den dieses AgentPier nicht nutzt. Gib ihn in AgentPier erneut ein.",
});
