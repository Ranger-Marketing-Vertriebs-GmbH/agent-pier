export const dashboardPageCopy = {
  toolGridCodex: "Von der Idee zum nächsten Commit.",
  toolGridClaude: "Mehr Kontext für große Aufgaben.",
  toolGridOpencode: "Offen für deinen eigenen Workflow.",
  toolGridShell: "Dein Terminal für Befehle und lokale Tools.",
  toolGridGh: "GitHub-Zugänge für deine Agenten und Projekte.",
  toolGridNono: "Sandbox für Sessions, die nur das Nötigste dürfen.",
  toolGridChromium: "Eigener Browser der Agenten, getrennt von deinem Chrome.",
  toolGridRea:
    "Reverse Engineering für deine Agenten: Binärdateien, Decompiler, dynamische Analyse.",
  toolGridCraftAnything:
    "Anwendungen mit deinen Agenten untersuchen: von außen oder, wenn du es erlaubst, tiefer.",
  removeTool: "Entfernen",
  githubCredentials: "GitHub-Zugänge",
  workspaceLoading: "Dein Workspace wird geladen …",
  shellUnavailable: "Shell nicht verfügbar",
};

export const startPageCopy = {
  overview: "Übersicht",
  eyebrow: (date) => `Übersicht · ${date}`,
  greeting: {
    morning: "Guten Morgen.",
    day: "Guten Tag.",
    evening: "Guten Abend.",
  },
  summary: {
    sessions: (count) =>
      count === 1 ? "1 Session arbeitet" : `${count} Sessions arbeiten`,
    agents: (count) => (count === 1 ? "1 Agent arbeitet" : `${count} Agenten arbeiten`),
    attention: (count) =>
      count === 1 ? "1 Ding braucht dich" : `${count} Dinge brauchen dich`,
  },
  calm: "Gerade braucht dich nichts.",
  newAgent: "Neuer Agent",
  newSession: "Neue Session",
  newAgentShort: "Agent",
  newSessionShort: "Session",
  needsYou: "Braucht dich",
  attentionClear: "Alles erledigt – nichts wartet auf dich.",
  moreAttention: (count) =>
    count === 1 ? "1 weiterer Hinweis" : `${count} weitere Hinweise`,
  openInbox: "Eingang öffnen",
  fewerAttention: "Weniger anzeigen",
  attentionKind: {
    cliUpdate: "Update erforderlich",
    browserUpdate: "Update verfügbar",
    connections: "Zugänge",
    appUpdate: "AgentPier-Update",
    agentsStopped: "Agentendienst",
    diskLow: "Speicherplatz",
    serviceError: "Dienst",
  },
  attention: {
    cliUpdate: (name, version) => `${name} ${version} oder neuer`,
    cliUpdateSub: (version) => `Installiert: ${version} · neue Sessions starten nicht`,
    cliUpdateUnknown: "Installierte Version unbekannt · neue Sessions starten nicht",
    browserUpdate: (name) => `Neuer ${name} bereit`,
    browserUpdateSub: "Die Agenten nutzen ihn ab dem nächsten Browserstart.",
    connections: (count) =>
      count === 1
        ? "1 Zugang braucht Aufmerksamkeit"
        : `${count} Zugänge brauchen Aufmerksamkeit`,
    connectionsSub: "Eine Anmeldung ist abgelaufen oder eine Prüfung fehlgeschlagen.",
    appUpdate: (version) =>
      version
        ? `AgentPier ${version} ist verfügbar`
        : "Ein neues AgentPier ist verfügbar",
    appUpdateSub: "Einstellungen › Betrieb › Updates installiert es.",
    agentsStopped: "Der Agentendienst ist gestoppt",
    agentsStoppedSub: "Agenten antworten wieder, sobald er läuft.",
    serviceError: "AgentPier ist nicht erreichbar",
    serviceErrorSub: "Die Angaben auf dieser Seite sind womöglich veraltet.",
  },
  attentionAction: {
    question: "Antworten",
    approval: "Prüfen",
    gate: "Entscheiden",
    action: "Prüfen",
    team: "Prüfen",
    terminal: "Öffnen",
    update: "Aktualisieren",
    connections: "Zugänge öffnen",
    appUpdate: "Updates öffnen",
    agentsStopped: "Dienst öffnen",
    diskLow: "Platz schaffen",
  },
  sessions: "Sessions",
  sessionsCount: (running, stopped) => `${running} laufen · ${stopped} gestoppt`,
  sessionsSearch: "Name oder Projekt",
  sessionsFilter: "Sessions filtern",
  sessionFilters: {
    running: "Laufend",
    waiting: "Wartet auf dich",
    working: "Arbeitet",
    ready: "Bereit",
    stopped: "Gestoppt",
  },
  columns: {
    session: "Session",
    state: "Zustand",
    cpu: "CPU",
    memory: "RAM",
    open: "Öffnen",
  },
  openSession: (name) => `${name} öffnen`,
  since: (span) => `seit ${span}`,
  ago: (span) => `vor ${span}`,
  span: {
    now: "gerade eben",
    minutes: (count) => `${count} Min`,
    hours: (count) => `${count} Std`,
    days: (count) => (count === 1 ? "1 Tag" : `${count} Tagen`),
  },
  shownOf: (shown, total) => `${shown} von ${total}`,
  sessionOrder: "wartende zuerst, dann nach letzter Aktivität",
  agentOrder: "wer dich braucht zuerst, dann wer arbeitet",
  showMore: (count) => `${count} weitere anzeigen`,
  showLess: "Weniger anzeigen",
  noSessionMatch: "Keine Session passt zu Filter und Suche.",
  noSessions: "Noch keine Session. Starte eine mit Neue Session.",
  showAllSessions: (count) =>
    count === 1 ? "Die 1 Session anzeigen" : `Alle ${count} Sessions anzeigen`,
  agents: "Agenten",
  agentsSearch: "Agent suchen",
  agentsFilter: "Agenten filtern",
  agentFilters: {
    all: "Alle",
    needsYou: "Braucht dich",
    working: "Arbeitet",
    ready: "Bereit",
  },
  noAgentMatch: "Kein Agent passt zu Filter und Suche.",
  noAgents: "Noch kein Agent. Lege einen mit Neuer Agent an.",
  showAllAgents: (count) =>
    count === 1 ? "Den 1 Agenten anzeigen" : `Alle ${count} Agenten`,
  team: {
    lead: (count) => (count === 1 ? "Lead, 1 Mitglied" : `Lead, ${count} Mitglieder`),
    shared: (count) => `geteilt, ${count} Benutzer`,
    own: (count) => `eigen, ${count} Benutzer`,
  },
  service: {
    ready: "Agentendienst läuft",
    down: "Agentendienst gestoppt",
    other: "Agentendienst startet",
  },
  agentsSummary: (needsYou, working) =>
    [
      needsYou ? `${needsYou} ${needsYou === 1 ? "braucht" : "brauchen"} dich` : "",
      working ? `${working} ${working === 1 ? "arbeitet" : "arbeiten"}` : "",
    ]
      .filter(Boolean)
      .join(" · "),
  pipelines: "Pipelines",
  allRuns: "Alle Läufe",
  noRuns: "Kein Lauf ist aktiv oder wartet.",
  runsUnavailable: "Die Läufe konnten nicht geladen werden.",
  runStage: (stage, total) => `Stufe ${stage} von ${total}`,
  runsSummary: {
    running: (count) => `${count} ${count === 1 ? "läuft" : "laufen"}`,
    decisions: (count) => `${count} ${count === 1 ? "Entscheidung" : "Entscheidungen"}`,
    failed: (count) => `${count} fehlgeschlagen`,
  },
  tools: "Deine Tools",
  toolsReady: (ready, total) => `${ready} von ${total} bereit`,
  toolsProfiles: (count) => (count === 1 ? "1 Profil" : `${count} Profile`),
  toolsLink: "CLIs und Erweiterungen",
  toolsUpdates: (count) =>
    count === 1 ? "1 Update erforderlich" : `${count} Updates erforderlich`,
  toolAction: {
    start: "Starten",
    install: "Installieren",
    update: "Aktualisieren",
    credentials: "Zugänge",
    updateOptional: "Update",
  },
  toolActionLabel: (action, name) => `${action}: ${name}`,
  moreActions: (name) => `Weitere Aktionen für ${name}`,
  systemDetails: "Details",
  systemCores: (count) => (count === 1 ? "1 Kern" : `${count} Kerne`),
  systemMemory: (used, total) => `${used} / ${total}`,
  systemAgentPier: (cpu, memory) => `AgentPier: ${cpu} CPU · ${memory} RAM`,
  keepsRunning: "Deine Sessions laufen weiter, auch wenn du den Browser schließt.",
  reach: {
    local: "Lokal ausgeführt",
    tailscale: "In deinem Tailnet erreichbar",
    network: "Im Netzwerk erreichbar",
  },
  onlyYou: "nur du hast Zugriff",
  withUsers: (count) =>
    count === 1
      ? "du und 1 weiterer Benutzer habt Zugriff"
      : `du und ${count} weitere Benutzer habt Zugriff`,
};
