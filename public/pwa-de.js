/* global self */
// Deutsche Hinweistexte; public/pwa-en.js hat dieselben Schlüssel.
self.agentPierNotificationCopy = {
  kinds: {
    permission: {
      title: "AgentPier: Freigabe erforderlich",
      body: "Eine Session wartet auf deine Entscheidung.",
      name: "Freigabe erforderlich",
    },
    question: {
      title: "AgentPier: Rückfrage",
      body: "Eine Session wartet auf deine Antwort.",
      name: "Rückfrage",
    },
    "session-completed": {
      title: "AgentPier: Antwort bereit",
      body: "Öffne AgentPier, um den aktuellen Stand anzusehen.",
      name: "Antwort bereit",
    },
    "session-waiting": {
      title: "AgentPier: Session wartet",
      body: "Eine Session wartet im Terminal auf dich.",
      name: "Wartet im Terminal",
    },
    "session-ended": {
      title: "AgentPier: Session beendet",
      body: "Öffne AgentPier, um den Status anzusehen.",
      name: "Session beendet",
    },
    "pipeline-gate": {
      title: "AgentPier: Pipeline wartet",
      body: "Eine Pipeline wartet auf deine Entscheidung.",
      name: "Pipeline wartet",
    },
    "pipeline-completed": {
      title: "AgentPier: Pipeline abgeschlossen",
      body: "Öffne AgentPier, um das Ergebnis anzusehen.",
      name: "Pipeline abgeschlossen",
    },
    "pipeline-failed": {
      title: "AgentPier: Pipeline fehlgeschlagen",
      body: "Öffne AgentPier, um zu sehen, was fehlschlug.",
      name: "Pipeline fehlgeschlagen",
    },
    "agent-approval": {
      title: "AgentPier: Freigabe erforderlich",
      body: "Ein Agent wartet auf deine Entscheidung.",
      name: "Freigabe erforderlich",
    },
    "agent-checkin": {
      title: "AgentPier: Agent meldet sich",
      body: "Ein Agent hat etwas für dich. Öffne den Chat des Agenten.",
      name: "Meldet sich",
    },
    "agent-routine": {
      title: "AgentPier: Routine- oder Hook-Ergebnis",
      body: "Eine Routine oder ein Hook hat in den Chat eines Agenten geschrieben.",
      name: "Routine- oder Hook-Ergebnis",
    },
    "agent-reminder": {
      title: "AgentPier: Erinnerung",
      body: "Eine Erinnerung, um die du einen Agenten gebeten hast, ist fällig. Öffne den Chat des Agenten.",
      name: "Erinnerung",
    },
    "agent-hook-throttled": {
      title: "AgentPier: Hook-Limit erreicht",
      body: "Ein Hook hat in dieser Stunde mehr Ereignisse erhalten, als er seinen Agenten wecken darf. Weitere Ereignisse werden nur aufgezeichnet.",
      name: "Hook-Limit erreicht",
    },
    "agent-memory-review-failed": {
      title: "AgentPier: Gedächtnis nicht geprüft",
      body: "Nach dem Modellwechsel konnte das Gedächtnis des Agenten nicht geprüft werden. Prüfe es auf seiner Gedächtnis-Seite.",
      name: "Gedächtnis nicht geprüft",
    },
    "telegram-revocation": {
      title: "AgentPier: Telegram-Zugang noch aktiv",
      body: "Ein entfernter Bot oder eine entfernte Person ließ sich nicht stoppen. Starte den Agentendienst neu.",
      name: "Telegram-Zugang noch aktiv",
    },
    "github-token": {
      title: "AgentPier: GitHub-Token prüfen",
      body: "Ein gespeicherter GitHub-Token ist ungültig, abgelaufen oder läuft bald ab.",
      name: "GitHub-Token prüfen",
    },
    "disk-space": {
      title: "AgentPier: Speicherplatz wird knapp",
      body: "Auf dem Laufwerk mit den AgentPier-Daten sind weniger als 10 % frei.",
      name: "Speicherplatz wird knapp",
    },
    "session-limited": {
      title: "AgentPier: Nutzungslimit erreicht",
      body: "Die CLI einer Session hat ihr Rate-Limit oder Nutzungskontingent erreicht.",
      name: "Nutzungslimit erreicht",
    },
    "session-resume-failed": {
      title: "AgentPier: Session nicht fortgesetzt",
      body: "Eine Session konnte nicht automatisch fortgesetzt werden. Öffne sie, um sie neu zu starten.",
      name: "Session nicht fortgesetzt",
    },
    "ticket-needs-owner": {
      title: "AgentPier: Ein Ticket braucht dich",
      body: "Eine Ticketfolge wartet auf dich.",
      name: "Ticket braucht dich",
    },
    "ticket-rule-failed": {
      title: "AgentPier: Eine Label-Regel braucht dich",
      body: "Eine Label-Regel eines Projekts ist fehlgeschlagen. Öffne den Tab Tickets, um den Grund zu sehen.",
      name: "Label-Regel braucht dich",
    },
    "schedule-failed": {
      title: "AgentPier: Ein Zeitplan braucht dich",
      body: "Ein Zeitplan konnte seine Pipeline nicht starten. Öffne den Tab Zeitpläne, um den Grund zu sehen.",
      name: "Zeitplan braucht dich",
    },
    "craft-question": {
      title: "AgentPier: Ein Nachbau braucht dich",
      body: "Ein Nachbau von Craft Anything wartet auf deine Antwort oder Freigabe.",
      name: "Nachbau braucht dich",
    },
    "session-message": {
      title: "AgentPier: Nachricht von einer Session",
      body: "Eine Session hat eine Nachricht für dich.",
      name: "Nachricht von einer Session",
    },
    mod: {
      title: "AgentPier: Nachricht von einem Mod",
      body: "Ein Mod hat eine Nachricht für dich.",
      name: "Nachricht von einem Mod",
    },
    "update-available": {
      title: "AgentPier: Update verfügbar",
      body: "Eine neue AgentPier-Version ist verfügbar. Öffne die Updates, um sie zu installieren.",
      name: "Update verfügbar",
    },
    "update-failed": {
      title: "AgentPier: Update fehlgeschlagen",
      body: "Das Installieren, Aktivieren oder Zurücksetzen einer AgentPier-Version ist fehlgeschlagen.",
      name: "Update fehlgeschlagen",
    },
    test: {
      title: "AgentPier: Testbenachrichtigung",
      body: "Benachrichtigungen erreichen dieses Gerät.",
      name: "Testbenachrichtigung",
    },
  },
  // Eine Art, die neuer ist als der installierte Service Worker.
  unknown: {
    title: "AgentPier",
    body: "Etwas braucht deine Aufmerksamkeit. Öffne AgentPier.",
  },
  // Was ein Agent freigeben lassen will.
  subjects: {
    exec: "Shell-Befehl",
    ssh: "SSH-Befehl",
    coding: "Coding-Auftrag",
    codingSession: "Coding-Session",
    memory: "Gedächtniseintrag",
    grant: "Berechtigung für ein Mitglied",
    hook: "Hook-Vorschlag",
    sshAccess: "SSH-Zugangsvorschlag",
    team: "Team-Vorschlag",
    sftp: "SFTP-Übertragung",
    mail: "E-Mail-Versand",
    question: "Frage",
  },
  // Worauf ein Betreff wartet, wenn es keine Entscheidung ist.
  subjectBodies: {
    question: "Ein Agent wartet auf deine Antwort.",
  },
  tools: {
    claude: "Claude Code",
    codex: "Codex",
    opencode: "OpenCode",
  },
  quote: (text) => `„${text}“`,
  // Der Titel einer Session-Nachricht (session-message), immer als Nachricht markiert.
  message: (title) => `Nachricht: ${title}`,
  toolRequest: (name) => `Eine Session möchte ${name} verwenden.`,
  actions: { allow: "Einmal erlauben", deny: "Ablehnen" },
};
