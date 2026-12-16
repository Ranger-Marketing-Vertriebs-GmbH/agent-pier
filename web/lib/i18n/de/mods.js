export const modsCopy = {
  // Eine Seite, die ein Mod in der App anbietet (/m/<id>/…).
  page: {
    notAvailableTitle: "Diese Seite ist nicht verfügbar",
    notAvailable:
      "Der Mod ist aus, läuft nicht oder bietet diese Seite nicht (mehr) an. Auf der Mods-Seite siehst du den Stand.",
    toMods: "Zur Mods-Seite",
    failedTitle: "Diese Seite ist abgestürzt",
    failed: (mod) =>
      `Die Seite des Mods „${mod}“ konnte nicht angezeigt werden. Die App läuft weiter.`,
  },
  // Der Menüeintrag und die Seite des Owners für die Mods, die Sessions schreiben (/mods).
  title: "Mods",
  intro:
    "Mods ergänzen AgentPier um Funktionen, Seiten und Schaltflächen. Eine Coding-Session schreibt einen Mod, und du entscheidest, ob er laufen darf.",
  loading: "Mods werden geladen …",
  backToList: "Mods",
  choose: "Wähle einen Mod, um seine Details zu sehen.",
  notFound: "Diesen Mod gibt es nicht mehr.",
  empty:
    "Noch keine Mods. Eine Session schreibt einen, wenn du sie mit der Startoption „AgentPier-Mods schreiben und einreichen“ startest.",
  switchedOff:
    "Mods sind auf diesem Computer ausgeschaltet (AGENTPIER_MODS=off). Kein Mod läuft, und Sessions bekommen keine Mod-Tools.",
  version: (version) => `Version ${version}`,
  status: {
    running: "Läuft",
    starting: "Startet",
    restarting: "Startet neu",
    failed: "Fehlgeschlagen",
    stopped: "Gestoppt",
    app: "In der App aktiv",
    pending: "Wartet auf Bestätigung",
  },
  // Jedes Recht in einfachen Worten; der technische Name steht daneben.
  permissions: {
    notify: "Dir Benachrichtigungen schicken",
    "sessions.read": "Deine Sessions auflisten",
    "sessions.send": "Laufenden Sessions einen Prompt schicken",
    "sessions.start":
      "Sessions fortsetzen oder neu starten und bestimmen, wie frei sie handeln",
    storage: "Eigene Daten speichern",
    tools: "Sessions eigene Tools anbieten",
    routes: "Anfragen seiner eigenen Seiten in AgentPier beantworten",
    live: "Live-Updates an seine eigenen Seiten schicken",
  },
  widening: {
    new: "Neuer Mod",
    permission: (label) => `Neues Recht: ${label}`,
    tool: (name) => `Neues Tool: ${name}`,
    webNew: "Neu: ein Teil, der in deinem Browser läuft",
    hook: (label) => `Neu: „${label}“`,
  },
  // Worauf ein Mod reagiert: jedes Ereignis in einfachen Worten, mit dem, was der Mod erfährt oder darf.
  hooks: {
    title: "Reagiert auf",
    points: {
      "session.turnFinished": {
        label: "Eine Session beendet einen Zug",
        sub: "Erfährt, welche Session, ihre CLI, ihr Projekt und ihren Namen.",
      },
      "run.finished": {
        label: "Ein Pipeline-Lauf endet",
        sub: "Erfährt den Lauf, sein Projekt, seine Pipeline und wie er endete.",
      },
      "notification.beforeSend": {
        label: "Eine informative Benachrichtigung wird gleich gesendet",
        sub: "Liest den Text informativer Benachrichtigungen und kann sie ändern oder unterdrücken. Freigabe-Anfragen und Warnungen erreichen dich immer.",
      },
    },
    needsUpdate: (written, offered) =>
      `Für Version ${written} dieses Ereignisses geschrieben; dieses AgentPier hat Version ${offered}. Der Mod braucht ein Update.`,
  },
  // Steht auf jeder Seite der App, solange Mods in diesem Browser-Tab aus sind.
  banner: {
    message: "Mods sind in diesem Tab aus.",
    turnOn: "Mods einschalten",
  },
  // Über einem Teil der App (der Chat-Eingabe), solange die Überschreibung eines Mods
  // übersprungen wird, weil sie für eine andere Version des Teils geschrieben ist.
  partNotice: {
    needsUpdate: (mod, part) => `„${mod}“ braucht ein Update für ${part}.`,
    open: "Mods öffnen",
  },
  files: { added: "Hinzugefügt", changed: "Geändert", removed: "Entfernt" },
  detail: {
    request: "Anfrage",
    requestNew: "Dieser Mod wartet auf deine Bestätigung, bevor er laufen kann.",
    requestChange: "Eine Änderung an diesem Mod wartet auf deine Bestätigung.",
    review: "Anfrage prüfen",
    enabled: "Aktiv",
    enabledSub: "Führt den Serverteil des Mods aus und lädt seinen Teil in der App.",
    enabledSubWebOnly:
      "Lädt den Teil des Mods in der App. Er hat keinen Serverteil, der laufen müsste.",
    notInstalled: "Bestätige den Mod, bevor du ihn aktivierst.",
    about: "Über den Mod",
    description: "Beschreibung",
    noDescription: "Keine Beschreibung.",
    author: "Autor",
    unknownAuthor: "Nicht angegeben",
    settings: "Einstellungen",
    appliesTo: "Gilt für",
    allClis: "Alle CLIs",
    allClisSub:
      "Sessions jeder Coding-CLI dürfen die Tools des Mods nutzen, und der Mod erfährt von ihren Zügen und Benachrichtigungen.",
    projects: "Projekte",
    allProjects: "Alle Projekte",
    allProjectsSub:
      "Sessions in jedem Projekt dürfen die Tools des Mods nutzen, und der Mod erfährt von ihren Zügen, Läufen und Benachrichtigungen.",
    noProjectsYet: "Noch keine Projekte.",
    unknownProject: "Entferntes Projekt",
    permissions: "Rechte",
    noPermissions: "Keine Rechte.",
    tools: "Tools",
    noTools: "Keine Tools.",
    toolsReload:
      "Neue Sessions bekommen diese Tools; eine laufende Session bekommt sie nach Neu laden & fortsetzen.",
    developmentMode: "Entwicklungsmodus",
    developmentHint:
      "Solange das an ist, darf eine Session, die Mods schreibt, Änderungen an diesem Mod ohne neue Bestätigung veröffentlichen: seinen Code und den Rest seines Manifests, etwa Tool-Beschreibungen, Eingabeschemas und die CLIs, für die er gilt. Neue Rechte, neue Tools und neue Ereignisse, auf die er reagiert, brauchen immer deine Bestätigung.",
    startLimit: "Session-Starts pro Stunde",
    startLimitSub: "Von 1 bis 60.",
    order: "Reihenfolge",
    orderSub: "Mods mit kleinerer Zahl kommen zuerst.",
    log: "Log",
    logSub: "Die letzten 200 Zeilen vom Mod und von AgentPier über ihn.",
    logEmpty: "Noch keine Log-Zeilen.",
    logSource: "AgentPier",
    logLoading: "Log wird geladen …",
    refresh: "Aktualisieren",
    actions: "Aktionen",
    rollback: "Zurücksetzen",
    rollbackSub: "Kehrt zur Version zurück, die du davor bestätigt hast.",
    rollbackTitle: (name) => `„${name}“ zurücksetzen?`,
    rollbackBody: "Der Mod kehrt zur Version zurück, die du vor dieser bestätigt hast.",
    remove: "Löschen",
    removeSub: "Entfernt den Mod und stoppt ihn.",
    removeTitle: (name) => `Mod „${name}“ löschen?`,
    removeBody:
      "Der Mod wird entfernt und stoppt sofort. Das lässt sich nicht rückgängig machen.",
    deleteData: "Auch die Daten dieses Mods löschen",
    // Der Webteil eines Mods, gelesen aus dem Stand dieses Browser-Tabs.
    app: {
      title: "In der App",
      sub: "Der Teil dieses Mods, der in deinem Browser läuft.",
      loaded: "Geladen",
      off: "Nicht geladen: Mods sind in diesem Tab aus",
      disabled: "Nicht geladen: der Mod ist aus",
      failed: "Fehlgeschlagen",
      failure: (where, message) => `${where}: ${message}`,
      nothing: "Nichts registriert.",
      kinds: {
        route: "Seiten",
        menu: "Menüeinträge",
        search: "Sucheinträge",
        command: "Befehle",
        area: "Bereiche",
        token: "Tokens",
        icon: "Icons",
        message: "Texte",
      },
      partNames: { "chat.composer": "die Chat-Eingabe" },
      partMode: {
        replace: (part) => `Ersetzt ${part}`,
        wrap: (part) => `Erweitert ${part}`,
      },
      partVersion: (written, offered) =>
        `Für Version ${written} dieses Teils geschrieben; dieses AgentPier hat Version ${offered}. Der Mod braucht ein Update.`,
      partConflictOwn:
        "Wird nicht angezeigt, wo eine spätere Ersetzung dieses Mods gilt.",
      partConflict: (name) =>
        `Wird nicht angezeigt, wo „${name}“ denselben Teil ersetzt.`,
    },
  },
  approval: {
    titleNew: (name) => `Mod „${name}“ bestätigen?`,
    titleChange: (name) => `Änderung an „${name}“ bestätigen?`,
    whatIsNew: "Was neu ist",
    nothingNew: "Kein neues Recht, kein neues Tool und kein neues Ereignis.",
    files: "Geänderte Dateien",
    noFiles: "Keine Datei geändert.",
    permissions: "Rechte",
    newMark: "Neu",
    tools: "Tools",
    noTools: "Keine Tools.",
    statementProcess:
      "Der Serverteil eines Mods läuft als Programm unter deinem Benutzerkonto. Er kann Dateien lesen und das Netz nutzen wie jedes Programm, das du startest.",
    statementLimits:
      "Die Rechte unten begrenzen nur, was der Mod von AgentPier verlangen darf.",
    statementWeb:
      "Der Webteil dieses Mods läuft in deinem Browser innerhalb von AgentPier. Er kann dort alles sehen und tun, was du kannst.",
    statementCost:
      "Dieser Mod darf Sessions starten, und Sessions kosten Geld. Die Obergrenze pro Stunde legst du fest.",
    approve: "Bestätigen",
    newVersion:
      "Die Session hat inzwischen eine neue Fassung eingereicht. Sieh dir die Anfrage noch einmal an.",
    reviewNew: "Neue Fassung prüfen",
    goneTitle: "Anfrage erledigt",
    gone: "Diese Anfrage ist nicht mehr offen.",
    close: "Schließen",
    reject: "Ablehnen",
    changed:
      "Die Anfrage hat sich geändert, während du sie gelesen hast. Prüfe die neue Anfrage, bevor du sie bestätigst.",
  },
  // Mods › Dokumentation (/mods/docs): die Anleitungen selbst bleiben englisch.
  docs: {
    entry: "Dokumentation",
    entrySub:
      "Wie Mods für dich funktionieren, und die Anleitung, die Sessions beim Schreiben eines Mods lesen.",
    title: "Dokumentation",
    backToMods: "Mods",
    backToList: "Dokumentation",
    forYou: "Für dich",
    ownerTitle: "So funktionieren Mods",
    unavailable: "Diese Dokumentation gibt es in dieser Installation nicht.",
    forAuthors: "Für Mod-Autoren",
    loading: "Dokumentation wird geladen …",
    notFound: "Dieses Dokument gibt es nicht.",
    copy: "Kapitel kopieren",
    aboutEvents: "Über Ereignisse",
    aboutParts: "Über Teile der App",
    searchWords: { guide: "Mod-Anleitung", authors: "Mod schreiben" },
  },
  // Wörter, die Leute für die Seite tippen; keine alten Namen.
  searchWords: {
    plugins: "Plugins",
    agentpierMods: "AgentPier-Mods",
    extensions: "Erweiterungen für AgentPier",
  },
};
