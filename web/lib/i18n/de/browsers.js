export const browsersCopy = {
  // Der Menüeintrag und die Seite mit den Browsern des Owners für Coding-Sessions.
  area: "Browser",
  singular: "Browser",
  intro:
    "Browser, mit denen deine Coding-Sessions Webseiten öffnen, klicken, tippen und sich anmelden. Jeder hat sein eigenes Profil, damit Anmeldungen getrennt bleiben, und immer nur eine Session benutzt ihn. Übernimm einen, um dich selbst anzumelden oder eine Prüfung zu lösen.",
  loading: "Browser werden geladen …",
  newBrowser: "Neuer Browser",
  empty: "Noch keine Browser. Lege einen mit Neuer Browser an.",
  choose: "Wähle einen Browser, um zu sehen, wofür er verwendet wird.",
  backToList: "Browser",
  status: {
    running: "Läuft",
    stopped: "Beendet",
    held: "Von dir übernommen",
    inUse: (name) => `Verwendet von „${name}“`,
    inUseUnnamed: "Von einer Session verwendet",
    requests: (count) => (count === 1 ? "1 Übernahmebitte" : `${count} Übernahmebitten`),
  },
  form: {
    createTitle: "Neuer Browser",
    editTitle: (name) => `„${name}“ bearbeiten`,
    name: "Name",
    namePlaceholder: "Shop-Tests",
    nameHint: "Bis zu 60 Zeichen, auf diesem Computer eindeutig.",
    headless: "Ohne Fenster",
    headlessSub:
      "Läuft ohne Fenster auf diesem Computer. Die Live-Ansicht funktioniert so oder so. Gilt ab dem nächsten Start.",
    privateNetworks: "Private Netze erlauben",
    privateNetworksSub:
      "Erlaubt dem Browser Adressen in deinem lokalen Netz, auf diesem Computer und Cloud-Metadaten-Adressen. Standardmäßig aus.",
    projects: "Projekte",
    projectType: "Projekt",
    projectsEmpty: "Es gibt noch keine Projekte.",
    projectsHint:
      "Sessions, die du in diesen Projekten startest, können den Browser ohne Zuordnung verwenden. Von Agenten oder Autopilot gestartete Sessions brauchen eine eigene Zuordnung.",
    projectsLoading: "Projekte werden geladen …",
    create: "Browser anlegen",
    save: "Speichern",
  },
  detail: {
    settings: "Einstellungen",
    edit: "Bearbeiten",
    on: "An",
    off: "Aus",
    projects: "Projekte",
    noProjects: "Kein Projekt",
    unknownProject: "Unbekanntes Projekt",
    usedBy: "Verwendet von",
    nobody: "Gerade darf keine laufende Session diesen Browser verwenden.",
    viaProject: "Vom Projekt verwaltet",
    viaSession: "Der Session zugeordnet",
    holds: "Verwendet ihn gerade",
    requests: "Übernahmebitten",
    requestFrom: (name) => `„${name}“ bittet dich, zu übernehmen`,
    requestUnnamed: "Eine Session bittet dich, zu übernehmen",
    dismiss: "Bitten verwerfen",
    actions: "Aktionen",
    liveView: "Live-Ansicht öffnen",
    liveViewSub: "Den Browser ansehen und übernehmen.",
    start: "Browser starten",
    stop: "Browser beenden",
    reset: "Profil zurücksetzen",
    resetSub:
      "Beendet den Browser und löscht sein Profil mit allen Anmeldungen, Cookies und seinem Verlauf.",
    resetTitle: (name) => `Profil von „${name}“ zurücksetzen?`,
    resetBody:
      "Alle Anmeldungen, Cookies, gespeicherten Passwörter und der Verlauf dieses Browsers werden gelöscht. Name, Einstellungen und Zuordnungen bleiben.",
    remove: "Browser löschen",
    removeSub: "Beendet den Browser und löscht ihn mit seinem Profil.",
    removeTitle: (name) => `„${name}“ löschen?`,
    removeBody:
      "Der Browser, sein Profil mit allen Anmeldungen und seine Zuordnungen werden gelöscht. Sessions, die ihn verwenden, verlieren ihn sofort.",
    removeConfirm: "Löschen",
    busy: "Wird ausgeführt …",
  },
  takeOver: "Browser übernehmen",
  handBack: "Zurückgeben",
  host: {
    noApp:
      "AgentPier hat auf diesem Computer keine eigene Browser-App. Installiere eine, damit Sessions Browser verwenden können.",
    startFailed: "Die Browser-App konnte auf diesem Computer nicht gestartet werden.",
    unknown: "Browser können auf diesem Computer gerade nicht starten.",
    install: "Browser installieren",
    installSub:
      "Lädt Chrome for Testing in das Datenverzeichnis von AgentPier. Deine eigenen Browser bleiben unberührt.",
    installing: "Der Browser wird installiert …",
  },
  errors: {
    BROWSER_INVALID: "Prüfe die Eingaben: Der Name braucht 1 bis 60 Zeichen.",
    BROWSER_NOT_FOUND: "Diesen Browser gibt es nicht mehr.",
    BROWSER_NAME_TAKEN:
      "Es gibt schon einen Browser mit diesem Namen. Wähle einen anderen Namen.",
    BROWSER_NO_APP:
      "AgentPier hat auf diesem Computer keine eigene Browser-App. Installiere zuerst eine.",
    BROWSER_NO_DISPLAY:
      "Dieser Computer hat keinen Bildschirm für einen sichtbaren Browser. Schalte für diesen Browser „Ohne Fenster“ ein.",
    BROWSER_START_FAILED:
      "Der Browser konnte nicht gestartet werden. Versuche es noch einmal.",
    BROWSER_UNAVAILABLE:
      "Browser sind gerade nicht verfügbar. Versuche es gleich noch einmal.",
    BROWSER_ASSIGNMENT_INVALID:
      "Einen der gewählten Browser gibt es nicht mehr. Prüfe die Auswahl und speichere erneut.",
    BROWSER_SESSION_INELIGIBLE:
      "Diese Session kann keine Browser verwenden: nur deine eigenen interaktiven Coding-Sessions können das.",
    BROWSER_HELD: "Du steuerst diesen Browser gerade.",
    BROWSER_BUSY: "Eine Session verwendet diesen Browser gerade.",
    BROWSER_CLOSED: "Der Browser wurde inzwischen geschlossen.",
    BROWSER_TAB_UNRESPONSIVE:
      "Ein Tab dieses Browsers antwortet nicht. Lade den Tab neu oder öffne einen anderen.",
    BROWSER_TAB_CRASHED:
      "Ein Tab dieses Browsers ist abgestürzt. Lade den Tab neu oder öffne einen anderen.",
    BROWSER_DIALOG_OPEN:
      "Eine Seite dieses Browsers zeigt einen eigenen Dialog und wartet auf die Antwort. Beantworte ihn, dann geht es weiter.",
    BROWSER_PENDING:
      "Eine Änderung an diesem Browser läuft noch. Warte, bis sie fertig ist, und versuche es dann erneut.",
  },
  unknownCode: (code) => `Die Anfrage wurde abgelehnt (${code}).`,
  live: {
    subtitle: "Live-Ansicht",
    picture: (name) => `Live-Ansicht des Browsers „${name}“`,
    holder: (name) => `Verwendet von „${name}“`,
    holderUnnamed: "Von einer Session verwendet",
    takeOverHint:
      "Übernimm den Browser, um dich anzumelden oder eine Prüfung zu lösen. Sessions warten so lange.",
    controlMine:
      "Du steuerst den Browser. Sessions warten, bis du ihn zurückgibst, und die Session, die ihn verwendet, erfährt beides.",
    controlWarning:
      "Ohne Eingabe geht der Browser in einer Minute an die Sessions zurück.",
    stopBody:
      "Eine Session verwendet den Browser oder jemand steuert ihn. Beenden schließt jetzt seine Tabs; der nächste Aufruf startet ihn wieder.",
    keyboard: "Tastatureingabe für den Browser",
    follow: "Der Session folgen",
    privacy:
      "Nur du siehst diese Ansicht. AgentPier speichert keine Bilder, und Übernahmen werden nicht protokolliert.",
    reasons: {
      missing: "Diesen Browser gibt es nicht mehr.",
      request: "Der Browser antwortet nicht. Neuer Versuch läuft.",
      service: "Der Browser ist noch nicht bereit.",
    },
    navigationBlocked:
      "Dieser Browser darf diese Adresse nicht öffnen. Für Adressen in deinem Netz schalte „Private Netze erlauben“ für ihn ein.",
  },
  session: {
    title: "Browser",
    summary: "Welche Browser diese Session verwenden darf.",
    hint: "Die Session verwendet einen Browser über ihre AgentPier-Tools: Sie öffnet Seiten, liest sie als nummerierte Elemente, klickt und tippt. Immer nur eine Session verwendet einen Browser.",
    scope:
      "Browser des Projekts der Session erscheinen als Vom Projekt verwaltet; entferne sie am Browser oder unter Projekte.",
    typeLabel: "Browser",
    empty: "Es gibt noch keine Browser. Lege einen unter Browser an.",
    manage: "Browser verwalten",
    liveGroup: "Live-Ansicht",
    loading: "Die Browser der Session werden geladen …",
    busy: "Wird gespeichert …",
    saved: "Gespeichert. Die Session kann die Änderung mit ihrem nächsten Aufruf nutzen.",
    tools: {
      ready: "Die Session hat die AgentPier-Tools, die die Browser-Tools mitbringen.",
      missing:
        "Die Session wurde ohne AgentPier-Tools gestartet und bekommt deshalb keine Browser-Tools. Lade sie mit AgentPier-Tools neu, um Browser zu verwenden.",
    },
    ineligible:
      "Diese Session kann keine Browser verwenden: nur deine eigenen interaktiven Coding-Sessions können das.",
    projectManaged: "Vom Projekt verwaltet",
    explicit: "Dieser Session zugeordnet",
    removeExplicit: "Zuordnung entfernen",
    launchHint:
      "Sessions, die du startest, bekommen auch die Browser ihres Projekts. Die Session verwendet sie über ihre AgentPier-Tools.",
    launchSummary: (count) => (count === 1 ? "1 Browser" : `${count} Browser`),
    toolsOff:
      "Ohne AgentPier-Tools bekommt die Session keine Browser-Tools: Schalte sie oben ein.",
  },
  project: {
    group: "Browser",
    assign: "Browser zuordnen",
    none: "Diesem Projekt gehört kein Browser. Sessions, die du hier startest, bekommen die ihm zugeordneten Browser.",
    noBrowsers: "Es gibt noch keine Browser. Lege einen unter Browser an.",
    remove: (name) => `„${name}“ aus diesem Projekt entfernen`,
    open: (name) => `Den Browser „${name}“ öffnen`,
  },
  search: {
    sessionBrowsers: "Browser",
    liveView: "Live-Ansicht",
    newBrowser: "Neuer Browser",
    // Frühere und andere Namen, die Leute für die Seite verwenden.
    webBrowser: "Webbrowser",
    sessionBrowser: "Session-Browser",
  },
};
