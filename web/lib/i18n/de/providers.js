import { tokenFileReasonCopy } from "./repositories.js";
export const providerCopy = {
  section: "API-Anbieter & Modell",
  provider: "API-Anbieter",
  native: "Native Tool-Voreinstellungen",
  search: "Modelle suchen",
  model: "Anbietermodell",
  chooseModel: "Modell auswählen",
  missingModel: "Gespeichertes Modell ist im aktuellen Katalog nicht verfügbar.",
  modelRequired: "Wähle ein Modell, um die Session zu starten.",
  noModels: "Keine passenden Modelle für diese CLI gefunden.",
  contextRequired: "Kontext erforderlich",
  modelsNeedContext: (count) =>
    `${count} ${count === 1 ? "Modell braucht" : "Modelle brauchen"} eine Kontextgröße, bevor du ${count === 1 ? "es" : "sie"} nutzen kannst. Trage sie in den Einstellungen des Provider-Zugangs ein:`,
  setContext: (id) => `Kontext von ${id} eintragen`,
  loading: "Anbietermodelle werden geladen …",
  providersLoading: "Anbieter werden geladen …",
  refresh: "Modellkatalog aktualisieren",
  retry: "Anbieter erneut laden",
  bundled: "Gebündelter Katalog",
  cached: "Gespeicherter Katalog",
  current: "Aktueller Katalog",
  stale: "Stand prüfen; ein neuerer Katalog kann verfügbar sein.",
  catalogDate: "Katalogstand",
  source: "Metadatenquelle",
  limits: "Modellgrenzen",
  context: "Angegebenes Kontextfenster",
  routingContext: "Kontext beim Routing-Anbieter",
  output: "Maximale Ausgabe",
  assumedContext: "CLI-Kontext laut Konfiguration",
  unknown: "Nicht angegeben",
  tokens: (value) => `${value} Token`,
  contextNotice:
    "Die Angaben stammen aus dem Katalog. Routing, Account-Zugang und die CLI können das nutzbare Fenster weiter begrenzen.",
  responses: "Responses-API-Zugang bestätigt",
  responsesNote:
    "Mein Z.ai-Konto erlaubt die Responses API für Codex. Ein reiner Chat-Completions-Zugang reicht nicht aus.",
  claudeNotice:
    "Bei Modellen anderer Anbieter unterstützt Anthropic diese Claude-Code-Verbindung nicht. Die CLI prüft Modell und Kontext beim Start.",
  keyRemove: "Gespeicherten API-Key entfernen",
  keyMissing: "API-Key fehlt",
  keySaved: "API-Key gespeichert",
  keyHelp:
    "Der API-Key gilt für den ausgewählten Anbieter. Ein leeres Feld behält den gespeicherten Key; Änderungen gelten für neue Sessions.",
  switchKey:
    "Beim Anbieterwechsel einen neuen API-Key eingeben oder den gespeicherten Key entfernen.",
  configuredModel: (id) => `Konfiguriertes Anbietermodell: ${id}`,
  modelDetails: "Kontext & Anbieter",
  restart: "Modellwechsel benötigt eine neue Session.",
  accountDetails: "Anbietermodell & Kontext",
  // Wo der Schlüssel eines Provider-Zugangs oder eines Kontos mit Katalog-Anbieter liegt
  // (key-storage.js); die Gründe, die GitHub-Tokens teilen, lauten wie dort.
  keyStorage: {
    vault: "Schlüssel im Key-Vault.",
    // Ein Grund, den diese Web-App nicht kennt, sagt trotzdem, dass der Schlüssel eine Datei ist.
    file: (reason) => {
      const text =
        reason === "plain-http"
          ? "Der Endpunkt nutzt unverschlüsseltes HTTP, über das der Key-Vault keine Schlüssel sendet"
          : Object.hasOwn(tokenFileReasonCopy, reason)
            ? tokenFileReasonCopy[reason]
            : null;
      return text
        ? `Schlüssel ist eine lesbare Datei: ${text}.`
        : "Schlüssel ist eine lesbare Datei.";
    },
    missingConnection:
      "Der Schlüssel ist nicht mehr im Key-Vault. Bearbeite den Zugang und gib den Schlüssel erneut ein.",
    missingAccount:
      "Der Schlüssel ist nicht mehr im Key-Vault. Bearbeite das Konto und gib den Schlüssel erneut ein.",
    // Ein Dienstschlüssel der Agenten (Spracherkennung, Websuche), auf seiner Seite eingegeben.
    missingService: "Der Schlüssel ist nicht mehr im Key-Vault. Gib ihn erneut ein.",
  },
};
