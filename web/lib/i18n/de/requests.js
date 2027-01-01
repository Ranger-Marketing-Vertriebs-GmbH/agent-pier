export const requestCopy = {
  reloadRequired:
    "Diese Claude-Session braucht ein einmaliges Update für Fragen im Chat. Führe /reload-plugins im Terminal aus. Deine Unterhaltung bleibt geöffnet.",
  legacyQuestion:
    "Claude hat eine Frage gestellt, aber diese Session hat ihre Auswahlmöglichkeiten nicht in den Chat übertragen. Beantworte sie im Terminal und führe danach /reload-plugins aus.",
  hookTrustTitle: "Codex-Hooks prüfen",
  hookTrustDescription:
    "Codex wartet auf die Hook-Freigabe. Vertrauenswürdige Hooks können außerhalb der Sandbox laufen. Dein Chat-Entwurf bleibt bis zu deiner Entscheidung erhalten.",
  hookTrustAllow: "Hooks vertrauen und fortfahren",
  hookTrustSkip: "Ohne Vertrauen fortfahren",
  folderTrustTitle: "Claude-Arbeitsordner vertrauen",
  folderTrustDescription:
    "Claude wartet auf die Freigabe zum Lesen, Bearbeiten und Ausführen von Dateien in diesem Arbeitsordner. Dein Chat-Entwurf bleibt bis zu deiner Entscheidung erhalten.",
  folderTrustAllow: "Ordner vertrauen und fortfahren",
  folderTrustExit: "Session beenden",
  startup: {
    theme: {
      title: "Claude-Textstil wählen",
      description:
        "Claude fragt beim ersten Start nach dem Textstil für das Terminal. Die Wahl lässt sich später mit /theme ändern. Dein Chat-Entwurf bleibt bis zu deiner Entscheidung erhalten.",
    },
    apiKey: {
      title: "API-Key für Claude bestätigen",
      description:
        "Claude hat den API-Key dieses Accounts in der Umgebung erkannt und fragt, ob er verwendet werden soll.",
    },
    securityNotes: {
      title: "Sicherheitshinweise von Claude",
      description:
        "Claude zeigt beim ersten Start Sicherheitshinweise an. Du bist für Claudes Aktionen verantwortlich und solltest sie prüfen, besonders beim Ausführen von Code.",
    },
    login: {
      title: "Claude-Anmeldung erforderlich",
      description:
        "Dieser Account ist noch nicht angemeldet. Die Anmeldung braucht einen Browser-Code und wird im Terminal abgeschlossen.",
    },
    autoModeDefault: {
      title: "Auto-Modus als Standard festlegen?",
      description:
        "Claude fragt, ob der Auto-Modus der Standard-Berechtigungsmodus dieses Accounts werden soll. Im Auto-Modus prüft Claude jeden Tool-Aufruf auf riskante Aktionen, führt die als weniger riskant eingeschätzten aus und blockiert den Rest. Dein Chat-Entwurf bleibt bis zu deiner Entscheidung erhalten.",
    },
    autoModeBilling: {
      title: "Abrechnungshinweis zum Claude-Auto-Modus",
      description:
        "Claude meldet, dass die Klassifizierer-Anfragen des Auto-Modus in dieser Session weiter wie bisher abgerechnet werden. Fortfahren lässt den Auto-Modus weiterlaufen; Abbrechen unterbricht die wartende Aktion. Dein Chat-Entwurf bleibt bis zu deiner Entscheidung erhalten.",
    },
    modelChoice: {
      title: "Neueres Codex-Modell verwenden?",
      description:
        "Codex fragt vor dem Start, ob diese Session vom bisherigen Modell auf ein neueres wechseln soll. Wählst du das neue Modell, wird es auch zum Standard dieses Accounts. Codex merkt sich die Antwort und fragt für das bisherige Modell nicht noch einmal. Dein Chat-Entwurf bleibt bis zu deiner Entscheidung erhalten.",
    },
    addedFolder: {
      title: "Chat-Anhangsordner hinzufügen",
      description:
        "Claude fragt, ob es in diesem Ordner Dateien lesen, bearbeiten und ausführen darf. AgentPier hat ihn für diese Session angelegt, damit er die Bilder aufnimmt, die du im Chat anhängst. Beenden schließt die Session. Dein Chat-Entwurf bleibt bis zu deiner Entscheidung erhalten.",
    },
    sessionOwner: {
      title: "Diese Unterhaltung gehört einem anderen Account",
      description:
        "Ein anderer Account hat diese Unterhaltung begonnen. Zum Weiterarbeiten kopiert Claude sie in den Account, den diese Session jetzt nutzt; das Original bleibt beim anderen Account.",
    },
    sessionCopy: {
      title: "Unterhaltung in diesen Account kopieren?",
      description:
        "Der Account, den diese Session jetzt nutzt, erhält den gesamten Verlauf, auch die Dateien, die Claude gelesen hat.",
    },
    unknown: {
      title: "Claude wartet auf eine Eingabe",
      description:
        "Claude zeigt beim Start ein Auswahlmenü, das der Chat nicht kennt. Bitte im Terminal fortfahren; der Chat sendet solange nichts.",
    },
  },
  startupOptions: {
    apiKey: { yes: "API-Key verwenden", no: "Nicht verwenden (empfohlen)" },
    securityNotes: { continue: "Weiter" },
    autoModeDefault: {
      accept: "Auto-Modus als Standard festlegen",
      decline: "Aktuellen Modus behalten",
    },
    autoModeBilling: { continue: "Im Auto-Modus fortfahren", cancel: "Aktion abbrechen" },
    modelChoice: {
      try: "Neues Modell verwenden",
      existing: "Bisheriges Modell behalten",
    },
    addedFolder: { add: "Ordner hinzufügen und fortfahren", exit: "Session beenden" },
    sessionOwner: { copy: "Kopieren und fortfahren", exit: "Session beenden" },
    sessionCopy: { continue: "Kopieren und fortfahren", cancel: "Zurück" },
  },
  title: "Native Rückfragen",
  permission: "Freigabe erforderlich",
  question: "Antwort erforderlich",
  codexQuestion: "Frage von Codex",
  codexQuestionHint:
    "Codex wartet nicht auf die Antwort. Du kannst die Frage auch ignorieren und eine Nachricht schreiben.",
  progress: (current, total) => `Frage ${current} von ${total}`,
  next: "Nächste Frage",
  previous: "Vorherige Frage",
  answer: "Antwort senden",
  handoff: "Im Terminal beantworten",
  terminal: "Terminal öffnen",
  terminalApproval: "Claude wartet im Terminal auf deine Freigabe.",
  dismissNotice: "Ausblenden",
  unknown: "Zustellung unklar. Im Terminal prüfen.",
  responding: "Antwort wird zugestellt …",
  required: "Bitte jede Frage vollständig beantworten.",
  other: "Andere Antwort",
  otherLabel: (prompt) => `Andere Antwort: ${prompt}`,
  decline: "Ablehnen",
  declineConfirm: "Ablehnen bestätigen",
  note: "Notiz für Claude (optional)",
  noteLabel: (prompt) => `Notiz für Claude: ${prompt}`,
  preview: (label) => `Vorschau: ${label}`,
  details: "Angefragte Aktion",
  // AgentPier's own option labels by their stable key (server/features/requests/
  // option-labels.js); labels a CLI wrote itself arrive as they are.
  optionLabels: {
    once: "Einmal erlauben",
    turnAllow: "Für diesen Turn erlauben",
    sessionAllow: "Für diese Session erlauben",
    always: "Dauerhaft erlauben",
    deny: "Ablehnen",
    cancel: "Abbrechen",
    planAcceptEdits: "Plan annehmen, Änderungen automatisch erlauben",
    planApprove: "Plan annehmen, Änderungen einzeln freigeben",
    planKeep: "Weiter planen",
    rememberSession: "In dieser Session immer erlauben",
    rememberProject: "In diesem Projekt immer erlauben",
  },
  claudeOptions: {
    allow: "Einmal erlauben",
    always: "Dauerhaft erlauben",
    deny: "Ablehnen",
  },
  alwaysRules:
    "Dauerhaft erlauben speichert diese Regeln für diesen Claude-Account, in allen Projekten:",
  planTitle: "Plan zur Freigabe",
  plan: "Vorgeschlagener Plan",
  planHint:
    "Weiter planen hält Claude an, damit du im Chat Feedback geben kannst. Mit einer Notiz überarbeitet Claude den Plan sofort.",
  planOptions: {
    acceptEdits: "Annehmen, Änderungen automatisch erlauben",
    approve: "Annehmen, Änderungen einzeln freigeben",
    keep: "Weiter planen",
  },
  // Ablehnen mit einer Notiz, die das Modell liest.
  rejectNote: {
    open: "Mit Notiz ablehnen",
    label: "Notiz an das Modell",
    send: "Ablehnen und Notiz senden",
  },
  planNote: {
    open: "Mit Notiz weiter planen",
    label: "Feedback zum Plan",
    send: "Notiz senden und weiter planen",
  },
  cwd: "Arbeitsverzeichnis",
  fromAgent: (agent) => `Vom Agenten ${agent}`,
  scopes: {
    turn: "Für diesen Turn",
    once: "Einmal",
    session: "Diese Session",
    persistent: "Dauerhaft",
    project: "Dieses Projekt",
  },
  // "Immer erlauben" für ein Programm oder Werkzeug, von AgentPier gemerkt.
  // Werkzeuge ohne Programm, die ihren Namen nicht selbst erklären.
  rememberTools: { "item/fileChange/requestApproval": "Dateiänderungen" },
  remember: {
    session: (what) => `${what} in dieser Session immer erlauben`,
    project: (what) => `${what} in diesem Projekt immer erlauben`,
  },
  // Über den Optionen eines Befehls, den ein gemerktes Programm nicht abdeckt.
  exactOnly: (programs) =>
    `Eine Freigabe für ${programs} deckt diese Form nicht ab: Sie kann Daten löschen, außerhalb des Projekts schreiben oder ändern, was git ausführt. „Immer erlauben“ merkt sich genau diesen Befehl.`,
  loading: "Native Rückfragen werden geladen …",
};
