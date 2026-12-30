export const chatDeliveryCopy = {
  recoveryUncertain:
    "Es ist nicht sicher erkennbar, ob die Nachricht bereits abgeschickt wurde. Bitte prüfe die TUI.",
  recoveryLimit:
    "Zu viele Wiederherstellungsversuche für diese Nachricht. Bitte prüfe die TUI.",
  recoveryPending: "Ein Übergabeversuch läuft bereits.",
  recoveryChanged:
    "Der Zustellungsstand hat sich inzwischen geändert. Bitte aktualisiere den Status.",
  recoveryRuntime:
    "Die ursprüngliche CLI-Session ist nicht mehr eindeutig zugeordnet. Bitte prüfe die TUI.",
  recoveryComposer:
    "Die TUI-Eingabe enthält anderen Text oder ist nicht vollständig lesbar. Sie wurde nicht verändert.",
  recoveryAttachmentMissing:
    "Ein angehängtes Bild ist nicht mehr verfügbar, daher lässt sich die TUI-Eingabe nicht prüfen. Sie wurde nicht verändert; bitte prüfe die TUI.",
  recoveryReadyText:
    "Die Bilder stehen noch in der TUI. Mit Neu zustellen werden nur der Text ergänzt und die Nachricht abgeschickt.",
  recoveryReadySubmit:
    "Der vollständige Text steht noch in der TUI. Mit Neu zustellen wird nur das Abschicken nachgeholt.",
  recoveryReadyResend:
    "Die Nachricht wurde noch nicht geschrieben und kann neu zugestellt werden.",
  recoveryReadyServer:
    "Der Server der CLI hat die Nachricht möglicherweise schon. Mit Neu zustellen fragt AgentPier dort nach und sendet sie nur, wenn sie fehlt.",
  recoveryMissing:
    "Der Server der CLI hat die Nachricht nicht. Öffne ihre Unterhaltung im Terminal und stelle sie neu zu, oder hole sie als Entwurf zurück.",
  recoveryMissingQueued:
    "Der Server der CLI hat die Nachricht nicht. Andere Nachrichten warten noch auf ihre Zustellung; stelle sie danach neu zu.",
  recoveryMissingRequest:
    "Der Server der CLI hat die Nachricht nicht. Beantworte die offene Anfrage und stelle sie neu zu.",
  recoveryTaken: "Der Server der CLI hat die Nachricht angenommen.",
  recoveryHandedOff: "Die Nachricht wurde an die TUI übergeben.",
  unknownDelivery: "Diese Zustellung ist nicht bekannt.",
  dismissed: "Diese Zustellung wurde verworfen und wird nicht erneut zugestellt.",
  invalid: "Ungültiger Zustellauftrag.",
  scope: "Der Zustellauftrag gehört nicht zur aktuellen Session.",
  conflict: "Diese Zustell-ID wurde bereits für einen anderen Auftrag verwendet.",
  storage: "Der Zustellbeleg kann nicht sicher gespeichert oder gelesen werden.",
  cancelPasted:
    "Die Nachricht steht bereits im Eingabefeld der TUI. Entferne oder sende sie dort.",
  cancelImagesPasted:
    "Die angehängten Bilder stehen bereits im Eingabefeld der TUI. Entferne sie dort oder sende die Nachricht dort.",
  recoveryHeld: "Die Nachricht wartet und wird zugestellt, sobald die TUI frei ist.",
  rejected:
    "Die Eingabe wurde vor der Terminal-Übergabe abgelehnt. Bitte prüfe die Session und offene Freigaben.",
  uncertain:
    "Die Terminal-Übergabe ist unklar. Erneutes Senden kann die Eingabe duplizieren.",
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
  // The same reasons after the text was pasted but before Enter (uncertain).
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
  // Stable reason identifiers; the browser translates them by code.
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
    CHAT_HOOK_BLOCKED:
      "Ein Hook der CLI hat die Nachricht blockiert. Sie wurde nicht gesendet und steht wieder im Chat, sodass du sie bearbeiten oder erneut senden kannst.",
    CHAT_HOOK_BLOCKED_DRAFT:
      "Ein Hook der CLI hat die Nachricht blockiert. Sie wurde nicht gesendet, ihr Text kann aber noch im Eingabefeld der CLI stehen, das AgentPier unverändert gelassen hat. Leere das Eingabefeld in der TUI, bevor du sie erneut sendest.",
  },
};
