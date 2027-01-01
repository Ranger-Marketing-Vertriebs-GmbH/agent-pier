export const chatComposerCopy = {
  slashTitle: "Slash-Befehle",
  slashHint: "↑↓ wählen · Tab oder Enter übernehmen",
  slashSkill: "Skill",
  slashPrompt: "Prompt",
  slashProject: "Projekt",
  slashBuiltinOnly:
    "Nur eingebaute Befehle: eigene Befehle konnten nicht gelesen werden.",
  requestPending:
    "Beantworte die offene Anfrage oben oder im Terminal. Jetzt gesendete Nachrichten werden danach zugestellt.",
  messageSent: "An die laufende Session gesendet",
  touchSendHint: "Enter: neue Zeile · Senden über den Button",
  answerStop: "Antwort stoppen",
  answerStopShort: "Stoppen",
  answerStopping: "Wird gestoppt …",
  answerStopped: "Antwort gestoppt",
};
export const chatAttachmentsCopy = {
  attachAriaLabel: "Datei hinzufügen",
  choose: "Dateien auswählen",
  uploadFailed: "Die Datei konnte nicht hochgeladen werden.",
  attachButton: "Datei hinzufügen",
  dropHint: "Dateien hier ablegen",
  removeAriaLabel: (name) => `Anhang entfernen: ${name}`,
  listAriaLabel: "Anhänge",
  uploading: "Datei wird hochgeladen …",
  unsupportedSession: "Anhänge sind in dieser Session nicht verfügbar.",
  tooManyFiles: "Es sind höchstens 8 Anhänge pro Nachricht möglich.",
  fileTooLarge: "Dateien dürfen höchstens 10 MiB groß sein.",
};
export const chatImagesCopy = {
  chatImageOpenAriaLabel: (value1) => `Bild öffnen: ${value1}`,
  unavailableImage: "Bild nicht verfügbar",
  chatImageUnavailableHint: "Die Bilddatei konnte nicht geladen werden.",
  chatImageExpand: "Vergrößern ↗",
  chatImageRetry: "Bild erneut laden",
  chatImagesAriaLabel: "Bilder in der Nachricht",
};
export const chatMessageCopy = {
  providerError: "Der Modellanbieter hat die Anfrage abgelehnt:",
  openModelConnections: "Modell-Zugänge öffnen",
  stopped: "Gestoppt",
  stoppedByOwner: "Von dir gestoppt",
  outputOmitted: (size) => `… ${size} ausgelassen …`,
  loadFullOutput: (size) => `Vollständige Ausgabe laden (${size})`,
  loadFullOutputFailed: "Die vollständige Ausgabe konnte nicht geladen werden.",
  changeCreate: "Erstellen",
  changeUpdate: "Ändern",
  changeDelete: "Löschen",
  changeRename: "Umbenennen",
  changeWrite: "Schreiben",
  changeFull: "Dateiinhalt",
  changePatch: "Original-Patch",
  copyCode: "Code kopieren",
  codeCopied: "Kopiert",
  codeCopyFailed: "Kopieren nicht möglich – Text ist markiert.",
  changeExcerpt: "Ersetzungsausschnitt",
  changePreview: "Inhaltsvorschau · vorheriger Inhalt unbekannt",
  changeRaw: "Rohe Argumente und Ausgabe",
  changeCode: "Codeänderungen",
  expandOutput: "Weitere Zeilen anzeigen",
  moreOutput: "Mehr anzeigen",
  collapseOutput: "Auf acht Zeilen kürzen",

  replyStreaming: "schreibt …",
  chatToolLabel: "Tool-Aktivität",
  shellOutputLabel: "Shell-Ausgabe",
  // Names AgentPier gives tool rows the CLI leaves unnamed (history-parsers.js).
  toolNames: {
    command: "Befehl",
    fileChange: "Dateiänderung",
    tool: "Tool",
    viewImage: "Bild ansehen",
    webSearch: "Websuche",
  },
  // The streams of a shell-output row (shell-output.js).
  shellStreams: {
    output: "Ausgabe",
    stdout: "Standardausgabe",
    stderr: "Fehlerausgabe",
  },
  shellOutputOmitted: (size) => `Ältere Ausgabe ausgelassen (${size})`,
  toolDetails: "Details",
  sandboxBlocked: "Wahrscheinlich von der Sandbox blockiert",
  sandboxBlockedHint: (profile) =>
    `Diese Session läuft im nono-Sandbox-Profil ${profile}, und der Fehler sieht nach einem verweigerten Zugriff aus. Führ das Tool in einer Session ohne Sandbox aus oder erlaube den Zugriff im Sandbox-Profil.`,
  subagentLabel: (description, type) =>
    `Unteragent: ${description || "Aufgabe ohne Titel"}${type ? ` (${type})` : ""}`,
  ariaLabel: "Deine Nachricht",
  subtle: "[Bild",
};
export const chatViewCopy = {
  invalidSnapshot:
    "Der Chat konnte nicht vollständig geladen werden. Neuer Versuch läuft …",
  limitWarning: "Limit-Warnung",
  limitBarTitle: "Nutzungslimit erreicht",
  limitChangeModel: "Modell wechseln",
  limitContinue: "Fortsetzen",
  limitContinuePrompt: "Mach weiter.",
  jumpToLatest: "Zur neuesten Nachricht",
  resetRequested: "Neue Unterhaltung angefordert",
  resetConfirmed: "Neue Unterhaltung bereit",
  resetPrevious: "Bisherige Unterhaltung",
  resetPendingHint:
    "Wir warten auf die Bestätigung der neuen Unterhaltung durch Codex. Dein bisheriger Verlauf bleibt unten verfügbar.",
  historyOlder: "Ältere Nachrichten laden",
  historyLoading: "Ältere Nachrichten werden geladen …",
  historyRetry: "Ältere Nachrichten erneut laden",
  historyFailed: "Ältere Nachrichten konnten nicht geladen werden.",

  chatMainAriaLabel: "Chat",
  changeConversation: "Verlauf wechseln",
  terminalFallback: "Terminal ↗",
  terminalApprovals: "Freigaben im Terminal ↗",
  chatEmptyHeading: "Raum für deine nächste Idee.",
  emptyConversationPrefix: "Deine Nachrichten und die Antworten von",
  emptyConversationSuffix: " erscheinen hier.",
  chatNotice: "Unterhaltung wird geladen …",
};
export const conversationPickerCopy = {
  conversationScopeDescription:
    "Wähle die Unterhaltung, die in dieser Session läuft. Angezeigt werden nur Verläufe dieses Accounts im selben Projekt.",
  conversationPickerOption: "Verläufe werden geladen …",
  noConversationsDescription:
    "Noch kein Verlauf vorhanden. Nach der ersten Nachricht kannst du die Liste aktualisieren.",
};
export const backgroundTasksCopy = {
  title: "Hintergrundaufgaben",
  running: "Laufend",
  completed: "Abgeschlossen",
  todos: "To-dos",
  runningLine: (count) =>
    count === 1 ? "1 laufende Aufgabe" : `${count} laufende Aufgaben`,
  todosLine: (done, total) => `Aufgaben ${done}/${total}`,
  kindAgent: "Agent",
  kindShell: "Shell",
  exitCode: (code) => `Exit-Code ${code}`,
  ownerAgent: (name) => `Von ${name}`,
  progress: "Aufgabenfortschritt",
  stop: "Aufgabe stoppen",
  stopRefused: (message, reason) => `${message} (${reason})`,
  showTranscript: "Verlauf anzeigen",
  showOutput: "Ausgabe anzeigen",
  back: "Zurück zur Liste",
  loading: "Wird geladen …",
  transcriptEmpty: "Noch keine Nachrichten.",
  promptFromMainAgent: "Auftrag vom Hauptagenten",
  transcriptTruncated: (count) => `Zeigt die letzten ${count} Nachrichten.`,
  transcriptPartial:
    "Die Aufgabe läuft noch: Der Verlauf enthält nur ihre abgeschlossenen Schritte.",
  outputEmpty: "Noch keine Ausgabe.",
  outputTruncated: "Zeigt das Ende der Ausgabe.",
  outputGone: "Die Ausgabe ist nicht mehr vorhanden.",
};
export const chatAttachmentCopy = {
  attachments: "Anhänge",
  choose: "Dateien auswählen",
  add: "Datei hinzufügen",
  uploading: "Datei wird hochgeladen …",
  remove: (name) => `Anhang entfernen: ${name}`,
  failed: "Die Datei konnte nicht hochgeladen werden.",
  tooLong: "Die Nachricht mit Anhängen ist zu lang. Bitte kürze den Text.",
  prompt: "Bitte berücksichtige diese angehängten Dateien:",
};

export const chatDeliveryCopy = {
  nativeQueued: "In der CLI-Warteschlange",
  nativeAccepted: "Von der CLI übernommen",
  nativeCodexQueueHint:
    "Codex zeigt diese Nachricht für die Übergabe nach dem nächsten Tool-Aufruf an.",
  nativeQueueHint: "Die CLI zeigt diese Nachricht als wartend an.",

  savedNotices: (count) => `Gespeicherte Zustellungsanzeigen (${count})`,
  savedNoticesHint:
    "Diese gespeicherten Anzeigen dokumentieren die Übergabe an die Session. Sie bestätigen keine Bearbeitung und stehen getrennt vom Gesprächsverlauf.",
  ariaLabel: "Nachrichtenzustellung",
  waiting: "Wartet auf Übergabe",
  absent: "Wartet auf Übergabe · noch nicht beim Server angenommen",
  sending: "Wird übergeben …",
  checking: "Zustellung wird geprüft …",
  pending: "Übergabe läuft …",
  "handed-off": "An TUI gesendet · CLI-Bestätigung steht aus",
  commandHandedOff: "Befehl übergeben",
  askCheck:
    "Keine Bestätigung der CLI. Übergabe prüfen oder Nachricht bearbeiten und erneut senden.",
  hookBlocked: "Von einem Hook blockiert",
  hookBlockedDraft:
    "Von einem Hook blockiert. Der Text steht noch im Eingabefeld der CLI.",
  uncertain: "Zustellung unklar",
  waitingRequest:
    "Wartet auf die Antwort zur offenen Anfrage · wird danach automatisch gesendet",
  waitingDialog:
    "Wartet auf einen Dialog in der TUI · wird automatisch gesendet, sobald er beantwortet oder geschlossen ist",
  waitingQueue:
    "Wartet hinter einer früheren Nachricht · wird danach automatisch gesendet",
  waitingStarting: "Wartet, bis die CLI gestartet ist · wird danach automatisch gesendet",
  cancel: "Senden abbrechen",
  rejected: "Nicht zugestellt",
  uncertainHint:
    "Neu zustellen prüft zuerst, ob die Nachricht angekommen ist. Bei unklarem Zustand wird nichts erneut gesendet. Verwerfen beendet die Zustellung und entfernt diesen Hinweis; in der TUI ändert sich nichts.",
  disconnected: "Keine Bestätigung erhalten. Die Nachricht bleibt gespeichert.",
  recovering: "Wird geprüft …",
  redeliver: "Neu zustellen",
  inspect: "Übergabe prüfen",
  openTerminal: "TUI öffnen",
  retry: "Übergabe erneut versuchen",
  check: "Zustellung prüfen",
  restore: "Nach Prüfung als Entwurf übernehmen",
  edit: "Nachricht bearbeiten",
  dismiss: "Zustellungsanzeige schließen",
  dismissDelivery: "Verwerfen",
  prepareFailed:
    "Die Nachricht konnte nicht vorbereitet werden. Bitte Browser aktualisieren und erneut versuchen; der Entwurf bleibt erhalten.",
  lockUnavailable:
    "Dieser Browser unterstützt die sichere Zustellungsverwaltung nicht. Bitte aktualisiere den Browser.",
  storageFailed:
    "Der lokale Entwurfs- oder Zustellungsstand konnte nicht gespeichert werden. Bitte Speicher freigeben; ausstehende Nachrichten bleiben zur Prüfung sichtbar.",
  storageUnreadable:
    "Gespeicherter Entwurf ist nicht lesbar. Er wurde nicht überschrieben; Senden bleibt gesperrt.",
  timeout:
    "Keine rechtzeitige Bestätigung. Die Zustellung wird beim Wiederverbinden geprüft.",
  absentHint:
    "Der Server hat diese Nachricht nicht angenommen. Du kannst sie bearbeiten oder erneut übergeben.",
  // The same reasons after the text was pasted but before Enter (uncertain).
  imagesPasted:
    "Die angehängten Bilder stehen im Eingabefeld der TUI, die Nachricht wurde aber nicht vervollständigt und nicht abgeschickt. Bitte prüfe die TUI, bevor du erneut sendest.",
  // The same reasons with only the image chips in the prompt (images-pasted).
  imagesPastedReasons: {
    CHAT_PROMPT_CHANGED:
      "Die angehängten Bilder wurden in die CLI eingefügt, aber das Eingabefeld hat sich während des Wartens verändert. Die Nachricht wurde deshalb nicht vervollständigt und nicht abgeschickt; bitte prüfe die TUI.",
    CHAT_DIALOG_NOT_CLOSED:
      "Die angehängten Bilder stehen im Eingabefeld der TUI, die Nachricht wurde aber nicht vervollständigt und nicht abgeschickt: In der CLI ist noch ein Dialog offen. Bitte prüfe die TUI, bevor du erneut sendest.",
    CHAT_QUESTION_OPEN:
      "Die angehängten Bilder stehen im Eingabefeld der TUI, die Nachricht wurde aber nicht vervollständigt und nicht abgeschickt: Claude wartet auf die Antwort zu einer Frage. Bitte prüfe die TUI, bevor du erneut sendest.",
    CHAT_REQUEST_PENDING:
      "Die angehängten Bilder stehen im Eingabefeld der TUI, die Nachricht wurde aber nicht vervollständigt und nicht abgeschickt: Eine Anfrage wartet auf Antwort. Bitte prüfe die TUI, bevor du erneut sendest.",
  },
  pastedReasons: {
    CHAT_PROMPT_CHANGED:
      "Die Nachricht wurde in die CLI eingefügt, aber das Eingabefeld hat sich während des Wartens verändert. Sie wurde deshalb nicht abgeschickt; bitte prüfe die TUI.",
    CHAT_DIALOG_NOT_CLOSED:
      "Die Nachricht steht im Eingabefeld der TUI, wurde aber nicht abgeschickt: In der CLI ist noch ein Dialog offen. Bitte prüfe die TUI, bevor du erneut sendest.",
    CHAT_QUESTION_OPEN:
      "Die Nachricht steht im Eingabefeld der TUI, wurde aber nicht abgeschickt: Claude wartet auf die Antwort zu einer Frage. Bitte prüfe die TUI, bevor du erneut sendest.",
    CHAT_REQUEST_PENDING:
      "Die Nachricht steht im Eingabefeld der TUI, wurde aber nicht abgeschickt: Eine Anfrage wartet auf Antwort. Bitte prüfe die TUI, bevor du erneut sendest.",
    CHAT_COMPOSER_DIALOG:
      "Die Nachricht wurde in die CLI eingefügt, aber nicht abgeschickt: Claude zeigt einen Dialog. Bitte prüfe die TUI, bevor du erneut sendest.",
    CHAT_COMPOSER_UNAVAILABLE:
      "Die Nachricht wurde in die CLI eingefügt, aber nicht abgeschickt: Das Eingabefeld ist nicht sicher erkennbar. Bitte prüfe die TUI.",
    CHAT_COMPOSER_NOT_CLEARED:
      "Die Nachricht wurde in die CLI eingefügt, aber nicht abgeschickt. Bitte prüfe die TUI, bevor du erneut sendest.",
    CHAT_IMAGES_UNCONFIRMED:
      "Die Nachricht wurde in die CLI eingefügt, aber nicht abgeschickt: Die CLI zeigt nicht alle angehängten Bilder im Eingabefeld an. Vergrößere das Terminal oder prüfe die TUI, bevor du erneut sendest.",
  },
  // Informational, non-blocking notes on a completed handoff.
  notices: {
    CHAT_APPENDED_TO_DRAFT:
      "Zusammen mit Text gesendet, der bereits im Terminal-Eingabefeld stand.",
    CHAT_PROMPT_UNREADABLE:
      "Das Terminal-Eingabefeld war nicht lesbar; die Nachricht wurde zusammen mit einem eventuell vorhandenen Inhalt gesendet.",
    CHAT_DIALOG_CLOSED:
      "Ein offenes Claude-Menü (z. B. Zurückspulen oder Modellauswahl) wurde vor dem Senden mit Esc geschlossen.",
    CHAT_IMAGES_MAYBE_MISSING:
      "Die CLI hat vor dem Senden nicht alle angehängten Bilder angezeigt; einzelne Bilder fehlen möglicherweise.",
  },
  reasons: {
    CHAT_PROMPT_CHANGED:
      "Die Nachricht wurde in die CLI eingefügt, aber das Eingabefeld hat sich während des Wartens verändert. Sie wurde deshalb nicht abgeschickt; bitte prüfe die TUI.",
    CHAT_QUEUED:
      "Die Nachricht wartete hinter einer früheren Nachricht und wurde noch nicht eingegeben. Sende sie erneut.",
    CHAT_IMAGES_TOO_LARGE:
      "Die angehängten Bilder sind zusammen zu groß für Codex (höchstens etwa 24 MB pro Nachricht). Die Nachricht wurde nicht gesendet und ist zurück im Chat; sende weniger oder kleinere Bilder.",
    CHAT_CANCELLED: "Abgebrochen, bevor die Nachricht in die TUI eingegeben wurde.",
    CHAT_DIALOG_NOT_CLOSED:
      "Die Nachricht wartete auf einen CLI-Dialog und wurde noch nicht eingegeben. Beantworte oder schließe den Dialog im Terminal und sende sie dann erneut.",
    CHAT_QUESTION_OPEN:
      "Die Nachricht wartete auf die Antwort zu einer Frage in der TUI und wurde noch nicht eingegeben. Beantworte die Frage im Terminal und sende sie dann erneut.",
    CHAT_REQUEST_PENDING:
      "Die Nachricht wartete auf die Antwort zu einer offenen Anfrage und wurde noch nicht eingegeben. Sende sie erneut, sobald die Anfrage beantwortet ist.",
    CHAT_CLI_STARTING:
      "Die Nachricht wartete auf den Start der CLI und wurde noch nicht eingegeben. Sende sie erneut, sobald die CLI ihre Eingabezeile zeigt.",
    CHAT_COMPOSER_DIALOG:
      "Claude zeigt gerade einen Dialog oder eine Auswahl. Die Nachricht wurde nicht gesendet; bitte beantworte oder schließe den Dialog in der TUI.",
    CHAT_COMPOSER_UNAVAILABLE:
      "Das Claude-Eingabefeld ist nicht sicher erkennbar. Die Nachricht wurde nicht gesendet; bitte prüfe die TUI.",
    CHAT_COMPOSER_NOT_CLEARED:
      "Der vorhandene Entwurf im Claude-Eingabefeld konnte nicht sicher ersetzt werden. Die Nachricht wurde nicht gesendet; bitte prüfe die TUI.",
    CHAT_SUBMIT_UNCONFIRMED:
      "Die CLI hat die Übernahme der Nachricht nicht bestätigt. Bitte prüfe die TUI, bevor du erneut sendest.",
    CHAT_IMAGES_UNCONFIRMED:
      "Die CLI hat nicht bestätigt, dass alle angehängten Bilder übernommen wurden. Bitte prüfe die TUI, bevor du erneut sendest.",
  },
};
export const chatCliVersionCopy = {
  title: "CLI veraltet",
  outdated: (name, found, required) =>
    `Dieses ${name} ${found} ist älter, als AgentPier unterstützt (${required}). Einige Chat-Funktionen funktionieren eventuell nicht. So aktualisierst du es:`,
  homebrew: "Mit Homebrew, in einem Terminal:",
  npm: "Mit npm, in einem Terminal:",
  unknown:
    "Mit dem Paketmanager, Installer oder Download, mit dem du es installiert hast. AgentPier hat diese Kopie nicht installiert und kann sie nicht aktualisieren.",
  copyCommand: "Befehl kopieren",
  reload: "Lade die Session danach neu, um die neue Version zu nutzen.",
};
