export const assistantCopy = {
  updates: {
    title: "OpenClaw-Updates",
    description:
      "Bereite die von AgentPier geprüfte Version vor und aktiviere sie anschließend mit Datensicherung und Wiederherstellung.",
    current: "Aktuelle Version",
    target: "Zielversion",
    stage: "Update vorbereiten",
    activate: "Update aktivieren",
    recover: "Wiederherstellung fortsetzen",
    phase: "Update-Status",
    blocked:
      "Aktive oder ungeklärte Arbeit verhindert die Aktivierung. Prüfe Chats, Aufträge und Zustellungen.",
    blockers: {
      ASSISTANT_WORK: "Ein Agenten-Chat arbeitet noch oder wartet auf deine Prüfung.",
      TEAM_WORK: "Ein Teamauftrag läuft noch.",
      CHANNEL_WORK:
        "Eine Telegram-Nachricht oder -Benachrichtigung ist noch offen. Prüfe sie beim Agenten unter Kanäle › Telegram-Aktivität.",
      ACCOUNT_LOGIN: "Eine Anmeldung bei einem Modellkonto läuft noch.",
      WORKFLOW_WORK: "Eine Agentenaktion ist freigegeben oder läuft noch.",
      SCHEDULED_WORK: "Eine Erinnerung oder Routine läuft gerade.",
    },
    unknownBlocker: "Weitere offene Arbeit.",
    openWork: "Offene Arbeit",
    itemKinds: {
      chat_turn: "Chat-Antwort",
      chat_summary: "Chat-Zusammenfassung",
      team_task: "Teamauftrag",
      channel_input: "Telegram-Eingang",
      channel_notice: "Telegram-Benachrichtigung",
      workflow: "Agentenaktion",
      routine_run: "Routine-Lauf",
      login: "Anmeldung bei einem Modellkonto",
    },
    itemLabel: (kind, agent) => (agent ? `${kind} · ${agent}` : kind),
    since: (time) => `Seit ${time}`,
    resolutions: {
      stop: "Die laufende Antwort wird gestoppt.",
      review: "Wird als geprüft markiert. Es wird nichts erneut gesendet.",
      cancel: "Wird abgebrochen und als abgebrochen protokolliert.",
      close: "Wird ohne Versand geschlossen. Es wird nichts erneut gesendet.",
      wait: "Lässt sich in AgentPier nicht stoppen. Das Update wartet bis zu zwei Minuten auf das Ende; nichts Neues startet.",
      none: "Wird für das Update nicht abgebrochen. Schließe die Anmeldung zuerst unter Zugänge › Modell-Zugänge ab oder brich sie dort ab.",
    },
    pause: "Agenten anhalten und aktualisieren",
    pauseHint:
      "Hält die Agenten an, erledigt offene Arbeit wie in der Bestätigung aufgeführt und aktiviert dann das Update.",
    pauseLoginHint:
      "Eine Anmeldung bei einem Modellkonto läuft. Schließe sie unter Zugänge › Modell-Zugänge ab oder brich sie ab, dann halte die Agenten an und aktualisiere.",
    pauseTitle: (version) => `Agenten anhalten und auf ${version} aktualisieren?`,
    pauseBody:
      "Kein Agent beginnt neue Arbeit, bis das Update abgeschlossen ist. AgentPier erledigt dann die offene Arbeit unten wie aufgeführt, protokolliert jeden Schritt im Aktivitätsprotokoll, legt eine Sicherung an, aktiviert die neue Version und prüft sie. Schlägt die Prüfung fehl, wird die vorherige Version wiederhergestellt.",
    pauseNoResume:
      "Gestoppte Antworten und abgebrochene Aufträge laufen nach dem Update nicht weiter.",
    pauseNothing: "Gerade läuft keine Arbeit und nichts ist offen.",
    pauseLoading: "Offene Arbeit wird geprüft …",
    pauseConfirm: "Anhalten und aktualisieren",
    phases: {
      idle: "Bereit",
      staging: "Wird vorbereitet",
      staged: "Vorbereitet",
      draining: "Arbeit wird abgeschlossen",
      snapshotting: "Datensicherung läuft",
      activating: "Wird aktiviert",
      migrating: "Daten werden migriert",
      validating: "Wird geprüft",
      committed: "Aktiviert; Betrieb wird fortgesetzt",
      complete: "Update abgeschlossen",
      rolling_back: "Vorherige Version wird wiederhergestellt",
      rollback_committed: "Wiederhergestellt; Betrieb wird fortgesetzt",
      rolled_back: "Vorherige Version wieder aktiv",
      recovery_required: "Wiederherstellung erforderlich",
    },
    cause: (detail) => `Ursache: ${detail}`,
    failedAt: (step, detail) =>
      `Fehlgeschlagener Schritt: ${step}${detail ? ` (${detail})` : ""}`,
    steps: {
      stop: "Anhalten",
      snapshot: "Sicherung",
      migrate: "Datenmigration",
      start: "Start",
      validate: "Prüfung",
      verify: "Prüfung der Sicherung",
    },
    diagnostics: {
      UPDATE_STAGE_FAILED:
        "Vorbereitung fehlgeschlagen. Die aktive Version bleibt erhalten.",
      UPDATE_STAGE_INTERRUPTED: "Vorbereitung wurde unterbrochen. Erneut vorbereiten.",
      UPDATE_BLOCKED: "Aktive oder ungeklärte Arbeit blockiert das Update.",
      UPDATE_CONFIG_BUSY:
        "Die Laufzeit nimmt gerade keine Konfigurationsänderungen an. Versuche es in einer Minute erneut.",
      UPDATE_PREPARE_FAILED:
        "Die Laufzeit konnte nicht für das Update vorbereitet werden. Die aktive Version bleibt erhalten; versuche es gleich erneut.",
      UPDATE_ROLLED_BACK:
        "Aktivierung fehlgeschlagen; vorherige Version wiederhergestellt.",
      UPDATE_MIGRATION_FAILED:
        "Die Daten konnten nicht auf die neue Version migriert werden; vorherige Version wiederhergestellt.",
      UPDATE_RECOVERY_REQUIRED:
        "Wiederherstellung erforderlich. Der Dienst bleibt angehalten.",
      UPDATE_RESUME_REQUIRED:
        "Der Zustand wurde übernommen. Fortsetzen ohne Zurücksetzen späterer Arbeit.",
      UPDATE_ROLLED_BACK_LOGIN_REQUIRED:
        "Aktivierung fehlgeschlagen; vorherige Version wiederhergestellt. Seit der Datensicherung widerrufene Zugangsdaten wurden nicht wiederhergestellt. Melde dich bei Bedarf erneut an.",
      INSUFFICIENT_SPACE:
        "Nicht genug freier Speicherplatz für die Datensicherung. Gib Speicher frei und aktiviere erneut.",
      RUNTIME_BUSY:
        "Ein anderer AgentPier-Prozess installiert gerade OpenClaw. Versuche es später erneut.",
      SNAPSHOT_FAILED:
        "Die Datensicherung konnte die unten genannte Datei nicht aufnehmen. Die vorherige Version bleibt aktiv.",
    },
    snapshotProgress: (copied, total) => `Datensicherung läuft: ${copied} von ${total}`,
    upToDate: "Die geprüfte Version ist bereits aktiv.",
    affected: (count, members = 0) =>
      `${count} ${count === 1 ? "Agent" : "Agenten"} betroffen${members ? ` (+${members} ${members === 1 ? "Teammitglied" : "Teammitglieder"})` : ""}`,
  },

  personal: {
    memoryGroup: "Gedächtnis & Erinnerungen",
    webGroup: "Web & Dokumente",
    enableWebSearch: "Im Web suchen",
    enableWebFetch: "Webseiten lesen",
    enableBrowser: "Einen Browser nutzen",
    enableDocuments: "Bilder lesen",
    enableCreateImages: "Bilder erstellen",
    memoryDescription: "Führt eigene Notizen über Unterhaltungen hinweg.",
    remindersDescription: "Sendet Erinnerungen und führt Zeitpläne über Telegram aus.",
    webSearchDescription: "Recherchiert mit dem in den Zugängen gewählten Suchanbieter.",
    webFetchDescription: "Öffnet eine Webadresse und liest den Text der Seite.",
    browserDescription:
      "Steuert ein eigenes, dauerhaftes Browserprofil für Seiten, die Klicken oder Anmelden erfordern.",
    documentsDescription:
      "Betrachtet Bilder in seinem Arbeitsordner. Braucht ein Modell, das Bilder annimmt.",
    createImagesDescription:
      "Erstellt und bearbeitet Bilder mit deinem ChatGPT-Konto (gpt-image-2) und gibt sie dir im Chat.",
    imagesUnavailable:
      "Verbinde unter Zugänge › Modell-Zugänge ein ChatGPT-Konto, um Bilder zu erstellen.",
    imagesRuntimeMove: (runtime) =>
      `Agenten auf ${runtime} erstellen Bilder mit einer ChatGPT-Anmeldung, die AgentPier hält. Verschiebe deine ChatGPT-Anmeldung unter Zugänge › Modell-Zugänge zu AgentPier.`,
    browserUnavailable:
      "Auf diesem Rechner wurde kein unterstützter Browser gefunden. Installiere Chrome, Brave, Edge oder Chromium, um dies zu nutzen.",
    searchUnavailable:
      "Die Websuche ist nicht eingerichtet. Wähle in den Zugängen einen Anbieter und hinterlege seinen Schlüssel.",
    availableAfterSaving: "Nach dem Speichern verfügbar",
    webHint:
      "Webseiten können Anweisungen enthalten, die den Agenten in die Irre führen sollen. Schalte das nur für Agenten ein, deren übrige Tools du dem anvertrauen würdest.",
    restartTitle: "Agentendienst neu starten?",
    restartBody:
      "Diese Änderung startet den Dienst der Agenten kurz neu. Laufende Arbeit wird nicht unterbrochen: Ist ein Agent beschäftigt, wird das Speichern abgelehnt und nichts ändert sich.",
    restartAffected: (names, members = 0) =>
      `Kurz nicht erreichbar: ${names || "keine Agenten"}${members ? ` (+${members} Teammitglied${members === 1 ? "" : "er"})` : ""}`,
    restartConfirm: "Speichern und neu starten",
    restartCancel: "Abbrechen",
    capabilities: "Persönliche Assistenz",
    enableMemory: "Informationen merken",
    enableReminders: "Erinnerungen und Routinen erlauben",
    capabilityHint:
      "Jeder Agent hat eigene Notizen. Beim Abschalten der Erinnerungen werden seine Zeitpläne pausiert.",
    memory: "Gedächtnis",
    memoryHint:
      "Verwalte dauerhafte Notizen und Vorlieben dieses Agenten oder durchsuche seine gespeicherten Notizen.",
    noteType: "Notizart",
    facts: "Dauerhafte Notizen",
    preferences: "Vorlieben",
    agentNotes: "Notizen des Agenten",
    agentNotesHint:
      "Diese Notizen schreibt der Agent selbst. Sie werden hier nur angezeigt; bitte den Agenten, sie zu ändern.",
    editableNotesHint:
      "Der Agent schreibt und liest diese Notiz ebenfalls. Deine Änderungen gelten ab seinem nächsten Lesen.",
    deleteNote: "Notiz löschen",
    deleteNoteTitle: (name) => `Notiz „${name}“ löschen?`,
    deleteNoteBody:
      "Die Notiz wird aus dem Gedächtnis des Agenten entfernt. Nachrichten im Chatverlauf bleiben erhalten.",
    notes: "Gespeicherte Notizen",
    saveNotes: "Notizen speichern",
    clearNotes: "Entwurf leeren",
    reload: "Notizen neu laden",
    clearHint:
      "Speichere eine leere Notiz, um sie zu leeren. Nachrichten im Chatverlauf bleiben erhalten.",
    searchMemory: "Gedächtnis durchsuchen",
    search: "Suchen",
    noResults: "Keine passenden Notizen gefunden.",
    openNote: "Notiz öffnen",
    openNoteNamed: (name) => `Notiz ${name} öffnen`,
    reminders: "Erinnerungen",
    remindersHint:
      "Erhalte einmalige oder tägliche Erinnerungen im Chat dieses Agenten, mit Push-Benachrichtigung. Du kannst Erinnerungen auch im Chat beauftragen.",
    reminderName: "Name der Erinnerung",
    reminderText: "Erinnerungstext",
    repeat: "Wiederholung",
    once: "Einmalig",
    daily: "Täglich",
    when: "Datum und Uhrzeit",
    time: "Uhrzeit",
    timezone: "Zeitzone",
    localTime: (zone) => `Ortszeit (${zone})`,
    createReminder: "Erinnerung erstellen",
    noReminders: "Noch keine Erinnerungen.",
    unknownReminder: "Erinnerung wartet auf Abgleich",
    pauseReminder: "Erinnerung pausieren",
    resumeReminder: "Erinnerung fortsetzen",
    removeReminder: "Erinnerung entfernen",
    removeReminderTitle: (name) => `Erinnerung „${name}“ entfernen?`,
    removeReminderBody:
      "Sie wird nicht mehr gesendet. Bereits gesendete Erinnerungen bleiben im Chat.",
    reviewReminder: "Als geprüft markieren",
    reviewReminderHint:
      "Ob diese Erinnerung angelegt wurde, ist unklar. Sie wird nicht automatisch erneut angelegt.",
    history: "Ausführungsverlauf",
    noRuns: "Noch keine Ausführungen.",
    nextRun: (time) => `Nächste Ausführung: ${time}`,
    telegramDelivery: (state) => `Telegram: ${state}`,
    invalidTime: "Wähle ein gültiges Datum mit Uhrzeit in der Zukunft.",
    states: {
      active: "Aktiv",
      paused: "Pausiert",
      completed: "Abgeschlossen",
      unknown: "Ausgang unbekannt – vor erneutem Versuch prüfen",
      failed: "Fehlgeschlagen",
      removed: "Entfernt",
      succeeded: "Abgeschlossen",
      ok: "Abgeschlossen",
      error: "Fehlgeschlagen",
      skipped: "Übersprungen",
    },
  },
  team: {
    modelChanged: "Modell: seit der Übernahme vom leitenden Agenten geändert",
    modelOriginal: "Modell: wie vom leitenden Agenten übernommen",
    followsLeadModel:
      "Läuft auf dem aktuellen Modell des leitenden Agenten und wechselt mit ihm.",
    followLeadModelChoice: "Dem Modell des leitenden Agenten folgen",
    instructionsChanged: "Anweisungen: seit Erstellung geändert",
    instructionsOriginal: "Anweisungen: wie bei Erstellung",
    setupUnknown:
      "Die Einrichtung könnte bereits erfolgt sein. Prüfe den Zustand, bevor du die Unklarheit bestätigst. Der Dienst wird neu gestartet; das Mitglied wird als fehlgeschlagen abgeschlossen und nicht ersetzt.",
    title: "Teams",
    settings: "Team-Einstellungen",
    memberSettings: "Team-Mitglied",
    allowOnce: "Ein Team für diese Nachricht erlauben",
    startedBecause: (quote) => `Gestartet, weil du geschrieben hast: „${quote}“`,
    approvalHint:
      "Dieses Team wartet auf deine Freigabe. Die Mitglieder erhalten eigene Chats.",
    approve: "Team freigeben",
    decline: "Team ablehnen",
    stopTeam: "Team stoppen",
    stopMember: "Mitglied stoppen",
    allowedChip: "Team erlaubt",
    archive: "Archivieren",
    restore: "Wiederherstellen",
    autonomous: "Teams ohne erneute Rückfrage erlauben",
    // Wie ein Lead seine Mitglieder von sich aus einbezieht (Server team-guidance.js).
    usage: "Team nutzen",
    usageLevels: {
      onRequest: "Auf Anfrage",
      suggest: "Vorschlagen",
      autonomous: "Selbstständig",
    },
    usageHints: {
      onRequest:
        "Der Agent fragt seine Mitglieder oder übergibt ihnen Aufgaben nur, wenn du ihn darum bittest.",
      suggest:
        "Der Agent schlägt in einem Satz vor, ein passendes Mitglied einzubeziehen, und wartet auf dein Ja. Dein Ja gilt als deine Anfrage.",
      autonomous:
        "Der Agent fragt Mitglieder und übergibt passende Aufgaben von sich aus; nur sehr viele Aktionen in kurzer Zeit halten ihn an, damit keine Schleife ausufert. Seine eigenen Aufgaben dürfen den Arbeitsbereich des Mitglieds ändern; Shell, SSH, Projektordner, GitHub und neue Teams behalten ihre üblichen Freigaben.",
    },
    memberShellSsh: "Team-Mitglieder dürfen Shell und SSH nutzen",
    memberShellSshHint:
      "Leitende Agenten geben ihren auftragsgebundenen Mitgliedern nur, was sie selbst haben. Mit dieser Option dürfen sie zusätzlich Shell geben, höchstens mit ihrer eigenen Stufe, und SSH auf ihren eigenen Hosts; jede spätere Freigabe bestätigst du. Sie gilt für Teams, die vorgeschlagen werden, während sie an ist. Mitglieder arbeiten unbeaufsichtigt, und Inhalte, die sie lesen, können sie lenken.",
    permissionHint:
      "Standardmäßig fragt der Agent nach. /team oder die Nachrichtenoption erlaubt ein Team für einen Auftrag.",
    maxMembers: "Maximale Teamgröße",
    timeout: "Zeitlimit pro Mitglied (Minuten)",
    timeoutHint:
      "Gilt für die Arbeit eines Teams an seinem Auftrag und für Fragen. Eine Aufgabe, die der Agent einem Mitglied oder ein Mitglied einem anderen gibt, darf bis zu 60 Minuten laufen; Fragen an ein Mitglied, das daran arbeitet, können so lange warten.",
    capacity: "Gleichzeitig aktive Mitglieder auf diesem Host",
    capacityRange: (min, max) => `Wähle einen Wert von ${min} bis ${max}.`,
    concurrentHint:
      "Alle Mitglieder dürfen gleichzeitig arbeiten, solange die gemeinsame Kapazität reicht.",
    save: "Team-Einstellungen speichern",
    permanent: "Dauerhafter Agent",
    taskBound: "Auftragsgebundenes Mitglied",
    independent:
      "Modell und Anweisungen gehören diesem Agenten. Änderungen am leitenden Agenten überschreiben sie nicht.",
    independentTask:
      "Die Anweisungen sind eine unabhängige Kopie, die Änderungen am leitenden Agenten nicht überschreiben; nach Abschluss kannst du sie ändern. Das Modell folgt dem leitenden Agenten, solange das Mitglied kein eigenes erhält.",
    promote: "Als dauerhaften Agenten behalten",
    states: {
      partial: "Teilweise erfolgreich",
      awaiting_approval: "Wartet auf Freigabe",
      approved: "Freigegeben",
      queued: "Wartet auf Kapazität",
      provisioning: "Wird eingerichtet",
      provisioning_uncertain: "Einrichtung unklar",
      ready: "Bereit",
      admitting: "Wird gestartet",
      running: "Arbeitet",
      stopping: "Wird gestoppt",
      uncertain: "Ergebnis unklar",
      completed: "Abgeschlossen",
      failed: "Fehlgeschlagen",
      cancelled: "Abgebrochen",
      declined: "Abgelehnt",
    },
    internalTurns: {
      "coding-start":
        "Das Ergebnis des freigegebenen Coding-Starts wurde dem Agenten mitgeteilt.",
      "team-result": "Team-Ergebnisse eingegangen. Der Agent fasst sie zusammen.",
      "member-result": "Antwort eines Mitglieds eingegangen. Der Agent gibt sie weiter.",
      "peer-result":
        "Antwort eines anderen Mitglieds eingegangen. Der Agent arbeitet weiter.",
      "coding-result": "Ergebnis eines Coding-Laufs eingegangen.",
      "memory-result":
        "Eine Notiz im Projektwissen wurde nicht gespeichert. Der Agent wurde informiert.",
      "ssh-result": "Ergebnis eines SSH-Befehls eingegangen.",
      "sftp-result": "Ergebnis eines SFTP-Vorgangs eingegangen.",
      "mail-result": "Ergebnis eines E-Mail-Versands eingegangen.",
      "ssh-access-result":
        "Das Ergebnis eines SSH-Zugangsvorschlags wurde an den Agenten übergeben.",
      "memory-step":
        "Der Agent wurde gebeten, vor der Zusammenfassung seine Erinnerungen zu speichern.",
      "member-long-chat":
        "Der Chat eines Mitglieds ist lang geworden. Der Agent wurde informiert.",
      "goal-continuation":
        "AgentPier hat den Agenten gebeten, an seinem Ziel weiterzuarbeiten.",
      "coding-session": "Eine Coding-Session hat sich geändert. Der Agent macht weiter.",
      "device-hand-back":
        "Ein Android-Gerät steht dem Agenten wieder zur Verfügung. Der Agent wurde informiert.",
      "browser-hand-back":
        "Der Browser steht dem Agenten wieder zur Verfügung. Der Agent wurde informiert.",
    },
    // Alle Ergebnisse einer Aufgabe an eine Gruppe, in einem Zug (statt
    // internalTurns["member-result"]).
    groupResults: (group) =>
      `Ergebnisse der Gruppe ${group} eingegangen. Der Agent fasst sie zusammen.`,
    // Eine Frage oder Aufgabe eines Mitglieds, die ohne Ergebnis endete (statt
    // internalTurns["member-result"]).
    memberOutcomes: {
      deadline: "Ergebnis eines Mitglieds: abgebrochen (Zeitlimit)",
      owner: "Ergebnis eines Mitglieds: von dir abgebrochen",
      lead: "Ergebnis eines Mitglieds: vom leitenden Agenten abgebrochen",
      stopped: "Ergebnis eines Mitglieds: gestoppt",
      cancelled: "Ergebnis eines Mitglieds: abgebrochen",
      failed: "Ergebnis eines Mitglieds: fehlgeschlagen",
    },
    // Dasselbe im Chat des fragenden Mitglieds (statt internalTurns["peer-result"]).
    peerOutcomes: {
      deadline: "Ergebnis eines anderen Mitglieds: abgebrochen (Zeitlimit)",
      owner: "Ergebnis eines anderen Mitglieds: von dir abgebrochen",
      lead: "Ergebnis eines anderen Mitglieds: vom leitenden Agenten abgebrochen",
      stopped: "Ergebnis eines anderen Mitglieds: gestoppt",
      cancelled: "Ergebnis eines anderen Mitglieds: abgebrochen",
      failed: "Ergebnis eines anderen Mitglieds: fehlgeschlagen",
    },
    notes: {
      started: (title) => `Team gestartet: ${title}`,
      completed: (title) => `Team abgeschlossen: ${title}`,
      partial: (title) => `Team teilweise abgeschlossen: ${title}`,
      failed: (title) => `Team fehlgeschlagen: ${title}`,
      cancelled: (title) => `Team abgebrochen: ${title}`,
      unsent: (title) =>
        `Team-Ergebnisse konnten nicht an den Agenten übergeben werden: ${title}`,
      declined: (title) => `Teamvorschlag abgelehnt: ${title}`,
    },
    awaitingReview: "Wartet auf deine Prüfung",
    reviewTitle: (title) => `Prüfung nötig: ${title}`,
    reviewHint:
      "Das Ergebnis dieser Mitglieder ist unklar. Das Team kann erst abschließen, wenn du sie prüfst.",
    reviewMember: (name) => `${name} prüfen`,
    pendingTitle: "Teams warten auf dich",
    listHint:
      "Alle Teams, die dieser Agent gestartet hat, mit Mitgliedern, Status und Ergebnissen. Öffne ein Mitglied, um seinen Chat zu lesen.",
    filterLabel: "Teams anzeigen",
    active: (count) => `Aktiv (${count})`,
    archived: (count) => `Archiviert (${count})`,
    noTeams: "Dieser Agent hat noch kein Team gestartet.",
    noActive: "Keine aktiven Teams.",
    noArchived: "Keine archivierten Teams.",
    showInChat: "Im Chat zeigen",
    report: "Bericht",
    noReport: "Kein schriftlicher Bericht",
    // A report stored incomplete beyond the history limit.
    reportShortened: "Gekürzt – der vollständige Bericht steht im Chat des Mitglieds.",
    openMemberChat: "Chat öffnen",
    results: {
      queued: "Ergebnisse warten auf die Zusammenfassung",
      pending: "Ergebnisse werden im Chat zusammengefasst",
      accepted: "Ergebnisse werden im Chat zusammengefasst",
      running: "Ergebnisse werden im Chat zusammengefasst",
      completed: "Ergebnisse im Chat zusammengefasst",
      failed: "Die Zusammenfassung ist fehlgeschlagen",
      cancelled: "Die Zusammenfassung wurde gestoppt",
      interrupted: "Ergebnis der Zusammenfassung unklar",
      uncertain: "Ergebnis der Zusammenfassung unklar",
      reviewed: "Ergebnis der Zusammenfassung geprüft",
      skipped: "Keine Zusammenfassung",
      unsent:
        "Die Ergebnisse konnten nicht an den Agenten übergeben werden. Lies die Berichte hier.",
    },
    inherited: (name, revision) =>
      `Erstellt von ${name} · übernommene Revision ${revision}`,
  },
  remoteChanged: (fields) =>
    `Dieser Agent wurde auf dem Server geändert, während du ihn bearbeitet hast (${fields}). Deine Änderungen bleiben erhalten; lade neu, um stattdessen die aktuellen Werte zu verwenden.`,
  reloadLatest: "Aktuelle Werte laden",
  sidebarLabel: (name, detail, status) => `${name}, ${detail}, ${status}`,
  runtimeDiagnostics: {
    RESTART_LIMIT:
      "Der Agentendienst startet nach wiederholten Fehlern nicht mehr automatisch neu. Starte ihn manuell neu.",
    WRITE_GUARD_PENDING:
      "Der Agentendienst läuft, aber Gedächtnis-Schreibzugriffe warten auf seinen Schreibschutz. Bis dahin können Agenten das Gedächtnis nur lesen.",
  },
  conversationDiagnostics: {
    SESSION_UNAVAILABLE:
      "Die Session dieses Chats ist im Agentendienst gerade nicht verfügbar. Neue Antworten können sich verzögern; AgentPier versucht es automatisch erneut.",
    AGENT_DEGRADED:
      "Dieser Agent konnte im Agentendienst nicht starten. Starte den Agentendienst neu, um ihn wiederherzustellen.",
  },
  restartAgentService: "Agentendienst neu starten",
  conversation: "Unterhaltung",
  settingsTab: "Einstellungen",
  messagePlaceholder: "Nachricht an deinen Agenten …",
  webSearch: {
    title: "Websuche",
    description:
      "Der Suchanbieter, den Agenten bei eingeschalteter Websuche nutzen. Änderungen können den Agentendienst neu starten.",
    provider: "Suchanbieter",
    duckduckgo: "DuckDuckGo (kein Schlüssel nötig)",
    perplexity: "Perplexity (über eine OpenRouter-Verbindung)",
    brave: "Brave Search (API-Schlüssel)",
    connection: "OpenRouter-Verbindung",
    noConnection: "Verbindung wählen",
    noConnections:
      "Lege unter Modell-Zugänge eine OpenRouter-Verbindung an, um Perplexity zu nutzen.",
    braveKey: "Brave-API-Schlüssel",
    braveKeyStored: "Schlüssel gespeichert",
    braveKeyMissing: "Kein Schlüssel gespeichert",
    removeKey: "Brave-Schlüssel entfernen",
    perplexityKey: "OpenRouter-Schlüssel für die Websuche",
    perplexityKeyNeeded:
      "Der Schlüssel dieses Zugangs liegt im Key-Vault, den die Perplexity-Suche von OpenClaw nicht nutzen kann. Gib den Schlüssel erneut ein; AgentPier behält diese Kopie nur für die Websuche.",
    ready: "Bereit",
    notConfigured:
      "Nicht eingerichtet: Agenten können das Web erst durchsuchen, wenn dies vollständig ist.",
    save: "Sucheinstellungen speichern",
    saving: "Speichert …",
  },
  speech: {
    title: "Spracherkennung",
    description:
      "Ein zentraler Deepgram-Zugang für das Diktat in Coding-Sessions und Agenten-Chats und für Sprachnachrichten deiner Agenten. Funktioniert auch ohne Agenten. Audio wird zur Transkription an Deepgram gesendet.",
    saved: "Schlüssel gespeichert",
    missing: "Kein Schlüssel eingerichtet",
    key: "Deepgram-API-Schlüssel",
    model: "Erkennungsmodell",
    language: "Erkennungssprache",
    auto: "Automatisch erkennen",
    german: "Deutsch",
    english: "Englisch",
    save: "Spracheinstellungen speichern",
    remove: "Sprachschlüssel entfernen",
    group: "Deepgram-Spracherkennung",
    dictationSend: "Diktierte Nachrichten sofort senden",
    dictationSendHint:
      "Aus: Der diktierte Text bleibt im Nachrichtenfeld, damit du ihn vor dem Senden bearbeiten kannst.",
  },
  channel: {
    language: "Sprache der Telegram-Hinweise",
    languageDe: "Deutsch",
    languageEn: "Englisch",
    languageHint:
      "Hinweise von AgentPier (Freigaben, Team-Updates, Links) verwenden diese Sprache. Sie wird beim ersten Verbinden aus diesem Browser übernommen; erneutes Koppeln behält Ihre Wahl. Bereits eingereihte Hinweise behalten ihren Text; die Antworten des Agenten werden nicht übersetzt.",
    appUrl: "AgentPier-Adresse für Links",
    appUrlHint:
      "Telegram-Hinweise verlinken auf diese Adresse. Sie wird beim Verbinden oder Koppeln aus diesem Browser übernommen; leer lassen, um Hinweise ohne Links zu senden.",
    ignored: (privateCount, groupCount) =>
      `Ignorierte Nachrichten: ${privateCount} aus anderen privaten Chats, ${groupCount} aus Gruppen.`,
    teamNotification: "Team-Benachrichtigung",
    fileNotification: "Vom Agenten geteilte Datei",
    connected: (chatId) => `Mit privatem Chat ${chatId} verbunden`,
    description:
      "Nutze den gemeinsamen Chat dieses Agenten aus deinem privaten Telegram-Chat. Antworten auf Telegram-Nachrichten kommen in Telegram an.",
    paused: "Pausiert oder wartet auf Kopplung",
    disconnected: "Getrennt",
    failed: "Die Kanal-Aktion konnte nicht abgeschlossen werden.",
    token: "Telegram-Bot-Token",
    botHint:
      "Erstelle mit BotFather einen eigenen Bot. Wird er bereits von einem anderen Dienst genutzt, trenne ihn dort zuerst.",
    connect: "Telegram verbinden",
    pairHint:
      "Öffne den Link und sende die Startnachricht, um deinen privaten Chat zu koppeln. Der Code gilt zehn Minuten.",
    pair: "Meinen privaten Chat koppeln",
    newPair: "Neuen Kopplungscode erstellen",
    pause: "Telegram pausieren",
    resume: "Telegram fortsetzen",
    disconnect: "Bot trennen",
    activity: "Telegram-Aktivität",
    voice: "Sprachnachricht",
    media: "Foto, Video oder Datei",
    retry: "Erneut versuchen",
    review: "Ohne erneuten Versand bestätigen",
    openChat: "Agenten-Chat prüfen",
    title: "Telegram",
    inProgress:
      "Noch in Bearbeitung. Hier erscheint eine Prüfaktion, sobald deine Entscheidung nötig ist.",
    states: {
      partial: "Teilweise erfolgreich",
      queued: "In der Warteschlange",
      voice_pending: "Wartet auf Transkription",
      transcribing: "Wird transkribiert",
      transcription_failed: "Transkription fehlgeschlagen",
      dispatching: "Agent wird gestartet",
      running: "Agent arbeitet",
      model_uncertain: "Ausgang der Anfrage unklar",
      model_reviewed: "Ausgang im Chat geprüft",
      outbound: "Wartet auf Versand",
      delivering: "Antwort wird gesendet",
      delivered: "Zugestellt",
      delivery_failed: "Zustellung fehlgeschlagen",
      delivery_uncertain: "Ausgang der Zustellung unklar",
      reply_unavailable: "Antwort ohne Text",
      failed: "Fehlgeschlagen",
      cancelled: "Abgebrochen",
      reviewed: "Zur Kenntnis genommen",
    },
    diagnostics: {
      FILE_UNAVAILABLE: "Die geteilte Datei ist in AgentPier nicht mehr verfügbar.",
      FILE_TOO_LARGE: "Die geteilte Datei ist größer, als Telegram annimmt.",
      CHANNEL_DESTINATION_CHANGED:
        "Die Chat-Verknüpfung hat sich geändert. Prüfe diesen Eingang, bevor es weitergeht.",
      TELEGRAM_CONFLICT:
        "Ein anderer Dienst ruft diesen Bot ab. Stoppe ihn vor dem Fortsetzen.",
      TELEGRAM_WEBHOOK:
        "Für diesen Bot ist bereits ein Webhook eingerichtet. Trenne zuerst die andere Integration.",
      TELEGRAM_UNAVAILABLE: "Telegram ist gerade nicht erreichbar.",
      TELEGRAM_REJECTED:
        "Telegram hat die Anfrage abgewiesen. Prüfe die Bot-Verbindung und ob der Chat Nachrichten zulässt.",
      TELEGRAM_RATE_LIMIT:
        "Telegram verlangt eine Pause. Der Versand wird nach der Wartezeit fortgesetzt.",
      MEDIA_TOO_LARGE: "Sprachnachrichten sind auf 10 MB und zehn Minuten begrenzt.",
      MEDIA_UNSUPPORTED: "Nur Ogg-Sprachnachrichten können transkribiert werden.",
      MEDIA_REFUSED:
        "Nichts aus dieser Nachricht konnte an den Agenten weitergegeben werden. Der Telegram-Chat hat erfahren, was fehlgeschlagen ist.",
      VOICE_TOO_LONG:
        "Die Sprachnachricht war zu lang und wurde vor dem Herunterladen abgelehnt.",
      TRANSCRIPTION_REJECTED:
        "Deepgram hat die Audiodatei abgelehnt. Die Antwort von Deepgram steht darunter.",
      TRANSCRIPTION_QUOTA:
        "Das Deepgram-Guthaben oder Kontingent ist erschöpft. Prüfe dein Deepgram-Konto.",
      TRANSCRIPTION_RATE_LIMITED:
        "Deepgram hat nach mehreren Versuchen weiterhin eine Pause verlangt. Du kannst die Transkription später erneut versuchen.",
      MEDIA_DOWNLOAD: "Die Sprachnachricht konnte nicht heruntergeladen werden.",
      SPEECH_NOT_CONFIGURED: "Richte vor der Transkription Deepgram unter Zugänge ein.",
      SPEECH_AUTH:
        "Deepgram hat den Schlüssel abgewiesen. Aktualisiere ihn unter Zugänge.",
      TRANSCRIPTION_EMPTY: "Es wurde keine Sprache erkannt.",
      TRANSCRIPTION_FAILED:
        "Transkription fehlgeschlagen. Du kannst sie gezielt erneut versuchen.",
      TRANSCRIPTION_INTERRUPTED:
        "Die Transkription wurde unterbrochen und nicht automatisch wiederholt.",
      MODEL_REQUEST_FAILED:
        "Die Agenten-Anfrage ist fehlgeschlagen oder wurde abgebrochen.",
      MODEL_OUTCOME_UNKNOWN:
        "Prüfe und kläre zuerst die ungewisse Anfrage im Agenten-Chat.",
      REPLY_UNAVAILABLE: "Warte auf die bestätigte Antwort zu dieser Anfrage.",
      REPLY_TOO_LARGE:
        "Die Antwort überschreitet das Versandlimit dieser Telegram-Anbindung.",
      REPLY_WITHOUT_TEXT:
        "Der Agent hat ohne Textantwort geendet. Prüfe sie im Agenten-Chat; an Telegram wurde nichts gesendet.",
      CHANNEL_QUEUE_FULL:
        "Die Telegram-Warteschlange ist voll. Neue Nachrichten werden abgelehnt, bis wartende Eingänge verarbeitet oder geprüft sind.",
      DECISION_FAILED:
        "Eine Entscheidung aus Telegram konnte nicht gespeichert werden. Entscheide stattdessen in AgentPier.",
      MODEL_OUTCOME_REVIEWED:
        "Die ungewisse Anfrage wurde im Agenten-Chat geprüft. An Telegram wurde nichts gesendet.",
      CALLBACK_FAILED:
        "Ein Telegram-Button konnte nicht verarbeitet werden. Entscheide stattdessen in AgentPier.",
      TEAM_NOTIFICATION_FAILED:
        "Telegram-Benachrichtigungen für ein Team konnten nicht vorbereitet werden. Prüfe das Team in AgentPier.",
      DELIVERY_UNCERTAIN:
        "Telegram könnte die Antwort erhalten haben. Prüfe vor der Bestätigung deinen Chat; es wird nichts automatisch erneut gesendet.",
      RUNTIME_UPDATE_CLOSED:
        "Ohne Versand geschlossen, als du die Agenten für ein OpenClaw-Update angehalten hast.",
    },
  },
  accountsTitle: "ChatGPT für Agenten",
  accountsDescription:
    "Verbinde dein ChatGPT-Konto und wähle es in den Einstellungen eines Agenten aus.",
  accountsOffline: "Starte den Agentendienst, um diese Verbindungen zu verwalten.",
  accountConnect: "ChatGPT verbinden",
  accountCheck: "Verbindung prüfen",
  accountDisconnect: "Abmelden",
  accountHeldByOpenClaw:
    "Diese Anmeldung hält OpenClaw und erneuert sie selbst. Verschiebe sie zu AgentPier, damit AgentPier sie erneuert und auch Hermes-Agenten sie nutzen können. Deine Agenten behalten ihre Einstellungen.",
  accountMove: "Diese ChatGPT-Anmeldung zu AgentPier verschieben",
  accountMoved: "Die Anmeldung hält jetzt AgentPier.",
  accountVerified: "Verbindung bestätigt",
  accountCheckFailed:
    "Verbindung konnte nicht bestätigt werden. Versuche es erneut oder melde dich neu an.",
  loginInstructions: "Gib diesen Code auf der OpenAI-Anmeldeseite ein.",
  loginOpen: "Anmeldeseite öffnen",
  loginPage: "Anmeldeseite:",
  loginCancel: "Anmeldung abbrechen",
  loginStatus: {
    starting: "Anmeldung wird gestartet …",
    awaiting_user: "Warte auf deine Anmeldung",
    completed: "ChatGPT verbunden",
    cancelled: "Anmeldung abgebrochen",
    failed: "Anmeldung fehlgeschlagen. Bitte versuche es erneut.",
  },
  loginFailure: {
    LOGIN_UNAVAILABLE:
      "OpenAI bietet die Anmeldung mit Code derzeit nicht an. Versuche es später erneut.",
    UNSUPPORTED_LOGIN_STEP:
      "Die Anmeldung verlangte einen Schritt, den AgentPier nicht unterstützt.",
    LOGIN_EXPIRED: "Der Code ist abgelaufen, bevor die Anmeldung abgeschlossen wurde.",
    CONNECTION_LOST: "Die Verbindung zum Agentendienst wurde unterbrochen.",
    LOGIN_FAILED:
      "OpenAI hat die Anmeldung mit einem Fehler beendet. Details stehen im AgentPier-Protokoll.",
    NETWORK:
      "AgentPier konnte OpenAI nicht erreichen. Prüfe die Internetverbindung dieses Computers und versuche es erneut.",
  },
  accountStatus: {
    ok: "Verbunden",
    expiring: "Verbunden · Erneuerung steht bevor",
    expired: "Abgelaufen · Verbindung für einen Erneuerungsversuch prüfen",
    missing: "Anmeldung erforderlich",
    invalid: "Anmeldung erforderlich",
    unknown: "Status unbekannt",
    offline: "Dienst offline",
  },
  title: "Agenten",
  chats: "Agenten-Chats",
  agentsGroup: "Agenten",
  sidebarOffline:
    "Verbindung unterbrochen. Angezeigt werden die zuletzt bekannten Agenten.",
  // Agentendienst gestoppt: Zeilen der Seitenleiste gedimmt mit „offline“.
  sidebarServiceOffline: "offline",
  feature: {
    title: "Agenten aktivieren",
    description:
      "Agenten werden von OpenClaw verwaltet. Solange dies aus ist, zeigt AgentPier keine Agenten-Navigation und keine Account-Bereiche und startet auf diesem Host keine Agentenverbindungen oder Hintergrundarbeit.",
    saving: "Wird gespeichert …",
    diagnostic: "Agenten-Diagnose",
    problem: (code) => `Agenten meldeten ein Problem (${code}).`,
    errors: {
      FEATURE_CHECK_FAILED:
        "Es konnte nicht geprüft werden, ob Agenten aktiv sind. AgentPier versucht es weiter.",
      ASSISTANT_STORAGE_UNSAFE:
        "Der Agenten-Datenordner ist kein normaler, AgentPier gehörender Ordner. Korrigiere den Besitzer oder entferne ihn und versuche es erneut.",
      ASSISTANT_INITIALIZATION_FAILED:
        "Agenten konnten nicht gestartet werden. Prüfe die Diagnose und versuche es erneut.",
    },
    offTitle: "Agenten sind aus",
    offDescription:
      "Aktiviere Agenten in den Einstellungen, um Agenten anzulegen und mit ihnen zu chatten.",
    openSettings: "Agenten-Einstellungen öffnen",
  },
  showMembers: (count) => `Teammitglieder anzeigen (${count})`,
  hideMembers: (count) => `Teammitglieder ausblenden (${count})`,
  description: "Dauerhafte Agenten für deine Ideen und Alltagsplanung.",
  create: "Neuer Agent",
  empty: "Erstelle deinen ersten Agenten und beginne eine Unterhaltung.",
  name: "Name",
  instructions: "Anweisungen",
  generatedInstructions: "Von der Teamleitung erstellt – vor der Verwendung prüfen.",
  confirmInstructions: "Als geprüft markieren",
  connection: "Provider-Zugang",
  model: "Modell-ID",
  modelChoice: "Modell",
  chooseModel: "Modell auswählen",
  noMatchingModels: "Keine passenden Modelle gefunden.",
  customModel: "Eigene Modell-ID …",
  refreshAccountModels: "Modelle aktualisieren",
  accountModelsLoading: "ChatGPT-Modelle werden geladen …",
  accountModelsStale:
    "Die ChatGPT-Modellliste konnte nicht aktualisiert werden und ist eventuell veraltet. Eine eigene Modell-ID bleibt möglich.",
  accountModelsUnverified:
    "Das Gateway hat diese Liste mit einem anderen ChatGPT-Konto geprüft. Manche Modelle funktionieren mit diesem Konto eventuell nicht.",
  accountModelsFailed:
    "Die ChatGPT-Modellliste konnte nicht geladen werden. Gib eine Modell-ID ein oder versuche es später erneut.",
  chooseConnection: "Zugang auswählen",
  connections: "Zugänge verwalten",
  noConnections: "Verbinde unter Zugänge ChatGPT oder OpenRouter, um zu starten.",
  save: "Agent speichern",
  settings: "Agenten-Einstellungen",
  connectionUse: {
    agents: (names) =>
      `${new Intl.ListFormat("de", { type: "conjunction" }).format(names)} ${names.length === 1 ? "nutzt" : "nutzen"} diesen Provider-Zugang. ${names.length === 1 ? "Er funktioniert" : "Sie funktionieren"} erst wieder, wenn du ${names.length === 1 ? "ihm" : "ihnen"} einen anderen Provider-Zugang zuweist.`,
    members: (count) =>
      `Außerdem ${count === 1 ? "nutzt ein temporäres Teammitglied" : `nutzen ${count} temporäre Teammitglieder`} diesen Provider-Zugang.`,
  },
  connectionMissingHint:
    "Der Provider-Zugang dieses Agenten wurde gelöscht. Wähle in den Agent-Einstellungen einen anderen Zugang.",
  chat: "Chat öffnen",
  revisions: (saved, applied) =>
    `Gespeicherte Revision: ${saved} · Angewendete Revision: ${applied}`,
  pendingConfig: "Gespeicherte Änderungen gelten ab der nächsten Nachricht.",
  pendingConfigShort: "Gilt ab der nächsten Nachricht.",
  message: "Nachricht",
  send: "Senden",
  stop: "Antwort stoppen",
  stopShort: "Stoppen",
  // A second press while the message is still on its way: nothing is lost or sent twice.
  sendUnderway:
    "Deine Nachricht ist noch unterwegs; sie bleibt im Feld, bis AgentPier sie bestätigt.",
  // A message written while the agent works waits above the composer until it is done.
  queued: {
    send: "Senden, wenn fertig",
    notice: (name) => `Wird gesendet, sobald ${name} fertig ist`,
    files: (count) => (count === 1 ? "1 Datei" : `${count} Dateien`),
    edit: "Bearbeiten",
    editLabel: "Wartende Nachricht bearbeiten",
    label: "Wartende Nachricht",
    sending: "Wird jetzt gesendet …",
    retrying: (name) =>
      `Noch nicht gesendet: AgentPier versucht weiter, sie an ${name} zu senden`,
    blocked: (name) =>
      `Noch nicht gesendet: ${name} kann gerade keine Nachrichten annehmen`,
    failed: (reason) => `Nicht gesendet: ${reason}`,
    unknownError: "Der Agent hat sie nicht angenommen.",
  },
  // The next message the agent's runtime suggests, offered in the empty composer.
  suggestion: {
    label: "Vorgeschlagene Nachricht",
    accept: (text) => `Vorschlag übernehmen: ${text}`,
    dismiss: "Vorschlag ausblenden",
    hint: (text) =>
      `Vorgeschlagene Nachricht: ${text}. Tab übernimmt sie ins Feld, Escape blendet sie aus.`,
    key: "Tab",
  },
  showApprovals: "Anzeigen",
  memberCount: (count) => (count === 1 ? "1 Mitglied" : `${count} Mitglieder`),
  options: "Optionen",
  optionsClose: "Optionen schließen",
  backToChat: "Zurück zur Unterhaltung",
  you: "Du",
  // Under a message longer than the chat can load (65,536 characters).
  messageCut: "Gekürzt: Der Rest dieser Nachricht ist zu lang für die Anzeige.",
  // Under a long message whose rest the chat has not loaded yet.
  messagePartial: "Der Rest dieser Nachricht wird gleich geladen.",
  // The meta line under a message that reached the agent through Telegram.
  telegramSource: {
    via: "über Telegram",
    // The meta line under the bubble, and what screen readers hear instead.
    at: (via, time) => `${via} · ${time}`,
    spokenAt: (via, time) => `${via}, ${time}`,
  },
  earlier: "Ältere Nachrichten",
  emptyChat: "Woran möchtest du arbeiten?",
  loading: "Wird geladen …",
  unavailable: "Dieser Agent ist nicht verfügbar.",
  runtimeLink: "Agenten › Laufzeit",
  runtime: "Agentendienst",
  runtimeDescription:
    "Ein verwalteter OpenClaw-Dienst führt deine Agenten auf diesem Rechner aus.",
  enable: "Dienst aktivieren",
  start: "Dienst starten",
  stopService: "Dienst stoppen",
  restart: "Dienst neu starten",
  // Die Laufzeit eines Agenten (ADR 0006) in seinen Einstellungen.
  agentRuntime: "Laufzeit",
  agentRuntimeDescription: (runtime) =>
    `${runtime} führt diesen Agenten in einem von AgentPier verwalteten Dienst auf diesem Rechner aus.`,
  serviceState: "Dienst",
  syncState: "Synchronisierung",
  details: "Technische Details",
  version: "Runtime-Version",
  diagnostic: "Diagnosecode",
  disconnected:
    "Verbindung unterbrochen. Dein Entwurf bleibt erhalten; der Verlauf wird nach der Verbindung aktualisiert.",
  stale: "Gespeicherter Verlauf, während der Dienst nicht erreichbar ist.",
  uncertain:
    "Die vorherige Anfrage wurde möglicherweise ausgeführt. Ihr Ausgang ist noch unklar; sie wird nicht automatisch erneut gesendet.",
  recover: "Dienst neu starten und Ungewissheit bestätigen",
  // Ein gesendeter Turn, dessen Annahme der Dienst noch nicht bestätigt hat.
  unconfirmed:
    "Bestätigung vom Agenten-Dienst steht aus. Die Anfrage läuft vermutlich bereits; sie wird nicht erneut gesendet.",
  recoverNotice:
    "Prüfe zuerst den Verlauf. Der Dienst wird neu gestartet und der Chat freigegeben; bisherige Auswirkungen bleiben unklar. Es wird nichts automatisch erneut gesendet.",
  // On an agent service that takes up interrupted work after a restart (OpenClaw
  // 2026.11.13 and later).
  recoverNoticeResumes:
    "Prüfe zuerst den Verlauf. Der Dienst wird neu gestartet und der Chat freigegeben; bisherige Auswirkungen bleiben unklar. Nach dem Neustart kann der Agent die unterbrochene Anfrage fortsetzen und antworten.",
  reviewed:
    "Unklaren Ausgang zur Kenntnis genommen. Prüfe bisherige Auswirkungen, bevor du diese Anfrage wiederholst.",
  pending: "Anfrage empfangen. Warte auf den Agenten.",
  error: "Die Agenten-Aktion konnte nicht abgeschlossen werden.",
  retry: "Aktualisieren",
  future: "Telegram, Sprache und Teams folgen als nächste Integrationsschritte.",
  status: {
    unknown: "Unbekannt, solange offline",
    connectionMissing: "Zugang fehlt",
    archived: "Archiviert",
    disconnected: "Verbindung unterbrochen",
    disabled: "Gestoppt",
    installing: "Wird installiert",
    starting: "Startet",
    ready: "Bereit",
    reconnecting: "Verbindet erneut",
    stopping: "Wird gestoppt",
    maintenanceWindow: "Wartung",
    failed: "Fehlgeschlagen",
    current: "Aktuell",
    reconciling: "Status wird geprüft",
    stale: "Nicht synchronisiert",
    pending: "Ausstehend",
    accepted: "Angenommen",
    running: "Arbeitet",
    completed: "Abgeschlossen",
    interrupted: "Unterbrochen",
    uncertain: "Ausgang unklar",
    unconfirmed: "Bestätigung ausstehend",
    cancelled: "Abgebrochen",
    compacting: "Fasst Verlauf zusammen",
    savingMemories: "Speichert Erinnerungen",
    degraded: "Konnte nicht starten",
    question: "Wartet auf deine Antwort",
  },
  // Ein Lauf, der zuerst seinen langen Verlauf kürzt (Server compactions.js).
  compaction: {
    memory: "Speichert Erinnerungen vor der Zusammenfassung …",
    running:
      "Fasst den bisherigen Verlauf zusammen – bei langen Chats kann das ein paar Minuten dauern.",
    note: (before, after) =>
      `Ältere Nachrichten wurden zusammengefasst (etwa ${before}k → ${after}k Tokens).`,
    noteWithoutTokens: "Ältere Nachrichten wurden zusammengefasst.",
  },
  teamActive: {
    working: "Team arbeitet",
    awaiting: "Team wartet auf Freigabe",
  },
};
