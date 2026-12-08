export const connectionCopy = {
  description:
    "Einen API-Key pro Provider-Zugang speichern und mit kompatiblen CLIs verwenden: OpenRouter, Z.ai, Azure OpenAI oder lokale Modelle mit Ollama und llama.cpp. CLI, Modell und Startmodus wählst du für jede Session.",
  add: "Provider-Zugang hinzufügen",
  name: "Name des Zugangs",
  key: "API-Key",
  save: "Zugang speichern",
  provider: "API-Anbieter",
  loading: "Anbieter werden geladen …",
  empty:
    "Noch keine zentralen Provider-Zugänge. Füge einen für OpenRouter, Z.ai, Azure OpenAI oder lokale Modelle mit Ollama und llama.cpp hinzu.",
  native: "Native CLI-Accounts",
  legacy: "Bestehende Anbieterbindung · nur für diese CLI",
  legacyHelp:
    "Diese ältere Anbieterbindung bleibt bearbeitbar. Neue gemeinsame API-Zugänge verwaltest du unter „Zentrale Provider-Zugänge“.",
  providerNames: {
    "openai-chatgpt": "ChatGPT",
    openrouter: "OpenRouter",
    zai: "Z.ai API",
    "zai-coding-plan": "Z.ai Coding Plan",
    endpoint: "Eigener Endpunkt",
  },
  keySaved: "API-Key gespeichert",
  keyNotRequired: "Kein API-Key nötig",
  keyMissing: "API-Key fehlt",
  keyPlaceholder: "Leer lassen, um den gespeicherten Key zu behalten",
  keyOptional: "Kann auch später ergänzt werden",
  keyHelp:
    "Der Key wird zentral gespeichert. Änderungen gelten für neue Sessions; laufende native Prozesse werden nicht beendet.",
  removeKey: "Gespeicherten API-Key entfernen",
  delete: "Zugang löschen",
  deleteTitle: (name) => `Zugang „${name}“ löschen?`,
  deleteNow: "Jetzt löschen",
  restartRequired:
    "Agenten nutzen diesen Zugang. Die Änderung startet ihr Gateway neu; die Agenten sind dabei kurz nicht erreichbar.",
  saveAndRestart: "Speichern und Agenten neu starten",
  deleteAndRestart: "Löschen und Agenten neu starten",
  deleteConfirm: (name, hasKey) =>
    `Provider-Zugang „${name}“${hasKey ? " und seinen gespeicherten Key" : ""} löschen? Neue Sessions können diesen Zugang dann nicht mehr verwenden. Bestehende Sessions und ihre Verläufe bleiben erhalten.`,
  responses: "Responses-API-Zugang bestätigt",
  responsesHelp:
    "Mein Z.ai-Zugang erlaubt die Responses API für Codex. Diese Angabe ist eine eigene Bestätigung und keine automatische Prüfung.",
  noCompatible: "Keine kompatible CLI verfügbar",
  cli: "CLI",
  access: "Zugang",
  nativeModel: "Natives Modell (optional)",
  nativeModelHelp:
    "Leer lassen für die CLI-Voreinstellung oder eine exakte native Modell-ID eingeben. Die verfügbare Modellauswahl kannst du auch in der laufenden Session öffnen.",
  nativeDefault: "CLI-Voreinstellung",
  noAccess: "Kein kompatibler Zugang",
  isolated:
    "Dieser Provider-Zugang verwendet ein eigenes CLI-Profil. Anmeldungen, MCP-Konfiguration und Plugins nativer Accounts werden nicht übernommen.",
  localLaunch:
    "Nutzt die eigene CLI-Anmeldung und die Einstellungen dieses Computers (die CLI-Konfiguration im Home-Ordner), kein von AgentPier verwaltetes Konto.",
  legacyLaunch:
    "Diese bestehende Anbieterbindung verwendet ihr gespeichertes Modell. Für eine unabhängige Modellwahl einen zentralen Provider-Zugang verwenden.",
  chooseAccess: "Bitte einen kompatiblen Zugang und ein verfügbares Modell wählen.",
  directoryPlaceholder: "/Pfad/zum/Projekt",
  routes: {
    native: "nativ",
    adapter: (protocol) => `über Adapter · ${protocol}`,
    notOffered: "nicht angeboten",
    shortNames: {
      messages: "Messages",
      responses: "Responses",
      chatCompletions: "Chat Completions",
    },
  },
  endpoint: {
    routing: {
      title: "CLIs und Routen",
      help: "Automatisch nutzt das native Protokoll der CLI, sonst den Protokoll-Adapter (Responses vor Messages vor Chat Completions). OpenCode nutzt eigene Provider für Responses vor Chat Completions vor Messages.",
      select: (cli) => `Route für ${cli}`,
      choices: {
        auto: "Automatisch",
        native: (protocol) => `Nativ (${protocol})`,
        adapter: (protocol) => `Über Adapter (${protocol})`,
        sdk: (protocol) => protocol,
        off: "Aus",
      },
      resolved: (route) => `Verwendet: ${route}`,
      unavailable: (reason) => `Nicht verfügbar: ${reason}`,
      choiceUnavailable: (choice, reason) => `${choice} – nicht verfügbar: ${reason}`,
      toolSearch: (cli) => `Tool-Suche für ${cli}`,
      toolSearchHelp: {
        claude:
          "Claude Code lädt MCP-Tool-Definitionen dann erst, wenn es sie braucht. Das schaltet für diesen Zugang alle Beta-Funktionen von Claude Code auf der Messages-API wieder ein. Nur einschalten, wenn dieser Endpunkt sie alle annimmt, wie Anthropics eigene API; sonst können seine Anfragen scheitern.",
        codex:
          "Codex lädt MCP-Tool-Definitionen dann erst, wenn es sie braucht. Nur einschalten, wenn die Responses-API dieses Endpunkts Codex' Tool tool_search annimmt, wie OpenAIs eigene API; sonst können seine Anfragen scheitern.",
      },
      toolSearchInactive: "Inaktiv: gilt nur für die native Route.",
      reasons: {
        protocolOff: "Protokoll nicht aktiviert",
        anthropicUrlMissing: "Anthropic-kompatible Basis-URL fehlt",
        openaiUrlMissing: "OpenAI-kompatible Basis-URL fehlt",
        other: "Voraussetzung nicht erfüllt",
      },
    },
    adapter: {
      title: "Adapter-Optionen",
      none: "Mit diesen Einstellungen nutzt keine CLI den Protokoll-Adapter.",
      source: (protocol) => `Adapter-Optionen · ${protocol}`,
      reset: "Standard wiederherstellen",
      proposed: "vom Test vorgeschlagen",
      standard: "Standard",
      edited: "von dir geändert",
      resetFor: (protocol) => `Standard wiederherstellen für ${protocol}`,
      applied: "Adapter-Optionen mit den Testvorschlägen aktualisiert.",
      appliedKept:
        "Adapter-Optionen mit den Testvorschlägen aktualisiert. Von dir geänderte Optionen behalten ihren Wert.",
      restored: (protocol) => `Standard für ${protocol} wiederhergestellt.`,
      thinkInactive:
        "Inaktiv: Mit diesen Einstellungen nutzt keine CLI eine Adapter-Route über Chat Completions.",
      capabilities: {
        promptCache: "Prompt-Cache-Breakpoints setzen",
        thinkingBudget:
          "Reasoning als Token-Budget senden (Modelle ohne adaptives Denken)",
        promptCacheKey: "prompt_cache_key senden",
        reasoningEffort: "Reasoning-Stufe senden",
        parallelToolCalls: "parallel_tool_calls weitergeben",
        streamUsage: "Token-Verbrauch im Stream anfordern",
        reasoningReplay: "Reasoning-Text zurücksenden (Denkmodi von DeepSeek, GLM, Kimi)",
        systemMessages: "System-Nachrichten mitten im Verlauf",
        maxTokensField: "Feld für das Ausgabelimit",
      },
      choices: {
        merge: "In die nächste Nutzernachricht einbetten",
        inline: "Als System-Nachrichten belassen",
        max_tokens: "max_tokens",
        max_completion_tokens: "max_completion_tokens",
      },
      think: "<think>-Tags als Reasoning auswerten",
      thinkHelp:
        "Nur für Adapter-Routen über Chat Completions, für Modelle, die ihr Reasoning in den Antworttext schreiben.",
    },
    preset: "Server-Typ",
    presets: {
      ollama: "Ollama",
      llamacpp: "llama.cpp",
      azure: "Azure OpenAI",
      custom: "Benutzerdefiniert (OpenAI/Anthropic-kompatibel)",
    },
    presetHelp: {
      azure:
        "Basis-URL: https://<resource>.openai.azure.com/openai/v1 mit dem Namen deiner Azure-OpenAI-Ressource, oder füge die Ziel-URI eines Deployments ein. Modelle sind deine Deployment-Namen mit ihrer Kontextgröße; der Key wird im Header api-key gesendet.",
      custom:
        "Für LM Studio, vLLM, LiteLLM und jeden anderen OpenAI- oder Anthropic-kompatiblen Server.",
    },
    openaiBaseUrl: "OpenAI-kompatible Basis-URL",
    openaiHelp:
      "Endet meist auf /v1. Wird für die Protokolle Responses und Chat Completions verwendet.",
    advanced: "Erweitert",
    anthropicBaseUrl: "Anthropic-kompatible Basis-URL",
    anthropicHelp:
      "Wird für das Protokoll Anthropic Messages verwendet. Leer lassen, wenn der Server keine Anthropic-Messages-API hat.",
    authHeader: "Name des Auth-Headers",
    authHeaderHelp:
      "Leer lassen, um den Key als Authorization: Bearer zu senden. Beispiel: api-key.",
    keyOptional: "Für lokale Server optional",
    keyReentry:
      "Die Adresse oder der Auth-Header hat sich geändert. Gib den API-Key erneut ein oder entferne ihn.",
    test: "Verbindung testen",
    testing: "Teste …",
    testCost:
      "Der Test sendet pro Protokoll ein paar Tokens. Bezahlte Endpunkte können dafür abrechnen.",
    probeModel: "Testmodell",
    probeAuto: "Automatisch",
    probeHint: "Bei Azure OpenAI wähle eines deiner Deployments als Testmodell.",
    protocols: "Protokolle",
    protocolNames: {
      messages: "Anthropic Messages",
      responses: "OpenAI Responses",
      chatCompletions: "OpenAI Chat Completions",
    },
    nativeFor: {
      messages: "nativ für Claude Code",
      responses: "nativ für Codex",
    },
    statuses: {
      ok: "Verfügbar",
      unsupported: "Nicht unterstützt",
      failed: "Fehlgeschlagen",
      skipped: "Nicht getestet",
    },
    reasons: {
      notFound: "Endpunkt nicht gefunden",
      modelNotFound: "Modell auf dem Server nicht gefunden",
      auth: "Anmeldung fehlgeschlagen (401/403)",
      http: "Unerwartete Serverantwort",
      invalidKey: "Der API-Key enthält Zeichen, die nicht gesendet werden können",
      invalidResponse: "Antwort nicht lesbar",
      timeout: "Zeitüberschreitung",
      network: "Server nicht erreichbar oder Adresse nicht erlaubt",
      tooLarge: "Antwort zu groß",
      aborted: "Abgebrochen",
      rejectedRequest: "Minimale Testanfrage abgelehnt; der Endpunkt existiert",
      basePath: "Unter dieser Adresse nichts gefunden; prüfe den Pfad der Basis-URL",
    },
    warnings: {
      ollamaContextUnknown:
        "Ollama meldet für manche Modelle nicht den geladenen Kontext. Bestätige die Kontextgröße; das Modell-Maximum ist nur ein Hinweis.",
      modelIdSkipped:
        "Einige Modell-IDs waren nicht nutzbar (z. B. Dateipfade). Starte llama.cpp mit --alias oder trage das Modell manuell ein.",
      storedKeyNotUsed:
        "Der gespeicherte Key wurde nicht gesendet, weil sich die Adresse geändert hat.",
      azureBasePath:
        "Basis-URLs von Azure OpenAI enden auf /openai/v1, etwa https://<resource>.openai.azure.com/openai/v1.",
      modelListTruncated:
        "Ein Provider-Zugang fasst höchstens 200 Modelle. Manuelle Modelle bleiben erhalten; einige erkannte Modelle wurden nicht übernommen.",
      azureBaseModels:
        "Azure listet die Basismodelle der Ressource, nicht deine Deployments, deshalb wurden sie nicht übernommen. Trage deine Deployment-Namen als Modelle ein.",
      deploymentRequired:
        "Trage unten einen Deployment-Namen als Modell ein und teste erneut, um die Protokolle zu prüfen.",
    },
    contextNeeded: (count) =>
      count === 1
        ? "Trage die Kontextgröße dieses Modells ein. Kein Server meldet sie, und ohne sie können Sessions und Agenten das Modell nicht nutzen:"
        : "Trage die Kontextgröße dieser Modelle ein. Kein Server meldet sie, und ohne sie können Sessions und Agenten die Modelle nicht nutzen:",
    contextAsk:
      "Speichere erneut, um ohne Kontextgröße zu speichern. Das Modell bleibt unbenutzbar, bis du eine einträgst.",
    setContext: (id) => `Kontext von ${id}`,
    noProtocol:
      "Kein Protokoll ist angehakt. Keine CLI kann diesen Provider-Zugang nutzen, und der Dialog „Neue Session“ führt ihn nicht auf. Hake mindestens ein Protokoll an.",
    deploymentFromUrl: (name) =>
      `Basis-URL aus der Deployment-URL übernommen. Das Deployment ${name} wurde als Modell hinzugefügt; trage unten seine Kontextgröße ein.`,
    notListed:
      "Die Modellliste konnte nicht gelesen werden. Bisher erkannte und manuelle Modelle bleiben erhalten.",
    notListedNetwork:
      "Der Server war nicht erreichbar, deshalb wurde nichts getestet. Prüfe die Adresse und ob der Server läuft.",
    notListedAuth:
      "Anmeldung fehlgeschlagen (401/403): Der Server hat den API-Key abgelehnt. Prüfe den Key und den Header.",
    models: "Modelle",
    modelId: "Modell-ID",
    context: "Kontext",
    output: "Max. Output",
    source: "Herkunft",
    images: "Bilder",
    imagesFor: (id) => `Bilder ${id}`,
    imageChoices: { auto: "Automatisch", yes: "Ja", no: "Nein" },
    imagesHelp:
      "Nein lässt den Adapter Bild-Eingaben für dieses Modell ablehnen; Codex führt es ohne Bildeingang.",
    sources: { detected: "Erkannt", manual: "Manuell" },
    contextHint: (tokens) => `max. ${tokens}`,
    contextMissing: "Erforderlich",
    addModel: "Modell hinzufügen",
    removeModel: (id) => `${id} entfernen`,
    removeDetected: (count) =>
      count === 1
        ? "Erkanntes Modell entfernen"
        : `Alle ${count} erkannten Modelle entfernen`,
    azureHint: "Azure OpenAI: Trage deine Deployment-Namen als Modell-IDs ein.",
    noModels: "Noch keine Modelle. Teste die Verbindung oder füge ein Modell hinzu.",
    modelProblems: {
      invalidId:
        "Diese Modell-ID kann nicht verwendet werden. Nutze Buchstaben, Ziffern und . _ : + ~ - ohne Leerzeichen und ohne führenden Schrägstrich.",
      duplicate: "Diese Modell-ID kommt mehrfach vor.",
      contextRange: "Der Kontext muss eine ganze Zahl von 1.024 bis 10.000.000 sein.",
      outputRange:
        "Die maximale Ausgabe muss eine ganze Zahl von 1.024 bis 10.000.000 sein.",
      outputOverContext: "Die maximale Ausgabe darf den Kontext nicht überschreiten.",
    },
    tooManyModels: (max) =>
      `Ein Provider-Zugang enthält höchstens ${max} Modelle. Entferne einige.`,
  },
};
