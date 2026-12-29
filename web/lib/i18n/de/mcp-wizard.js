export const mcpWizardCopy = {
  newTitle: "Neuer MCP-Server",
  continue: "Weiter",
  stepsLabel: "Einrichtungsschritte",
  stepOf: (current, total) => `Schritt ${current} von ${total}`,
  stages: {
    source: "Quelle",
    setup: "Einrichten",
    install: "Installieren",
    connect: "Verbinden",
  },
  discardTitle: "Neuen Server verwerfen?",
  discardBody: "Nichts von deinen Eingaben ist gespeichert.",
  discard: "Verwerfen",
  keepEditing: "Weiter bearbeiten",
  waitingTitle: "Vor dem Verbinden verlassen?",
  waitingBody: "Deine Auswahl an CLIs und Agents ist noch nicht gespeichert.",
  leave: "Verlassen",
  lost: "Die Einrichtung wurde nicht gespeichert. Fang bitte neu an.",
  emptyTitle: "Noch keine MCP-Server",
  emptyBody:
    "MCP-Server geben deinen Agents und Coding-CLIs neue Tools, zum Beispiel Zugriff auf einen Router, ein Wiki oder ein Ticketsystem.",
  addFirst: "Ersten Server hinzufügen",
  source: {
    title: "Woher kommt der Server?",
    package: "Paket aus npm oder PyPI",
    packageHint: "AgentPier installiert eine feste Version und prüft jede Datei.",
    remote: "Server im Internet",
    remoteHint: "Der Anbieter nennt dir eine Adresse wie https://example.com/mcp.",
    command: "Eigener Befehl",
    commandHint: "Ein Programm, das auf diesem Rechner schon installiert ist.",
    advanced: "Erweitert",
    paste: "Einrichtung aus einer Anleitung einfügen",
    pasteHint:
      "Für Anleitungen mit einem JSON-Block für Claude Desktop, Cursor oder VS Code.",
  },
  package: {
    title: "Welches Paket?",
    found: (name, version, date) => `Gefunden: ${name} · neueste ${version} · ${date}`,
    foundUndated: (name, version) => `Gefunden: ${name} · neueste ${version}`,
    publishedBy: (publisher, registry) =>
      `Veröffentlicht von ${publisher} (laut ${registry})`,
    sourceLink: (host) => `Quelle: ${host}`,
    linkNote: "Link vom Herausgeber, nicht geprüft.",
    checkPublisher: "Prüfe vor der Installation, wer das Paket veröffentlicht hat.",
    moreOptions: "Weitere Optionen",
    deprecated: "Die Maintainer haben diese Version als veraltet markiert.",
    yanked: "Die Maintainer haben diese Version zurückgezogen. Wähle bitte eine andere.",
  },
  remote: {
    title: "Wo liegt der Server?",
    connection: (kind) => `Verbindung: ${kind}`,
    change: "Ändern",
    sseNote: "SSE ist eine ältere Art; Codex und OpenCode können sie nicht nutzen.",
    guessed: "Aus der Adresse geschlossen; ändere das bei Bedarf.",
    signIn: "Anmeldung",
    signIns: {
      oauth: "OAuth",
      headers: "API-Schlüssel oder Token",
      none: "Keine Anmeldung",
    },
    signInHints: {
      oauth: "Nach dem Speichern meldest du dich einmal pro CLI an.",
      headers: "Wird bei jeder Anfrage als Header mitgeschickt.",
      none: "Jeder, der die Adresse kennt, kann den Server nutzen.",
    },
    headerName: "Header-Name",
    token: "Token",
    bearer: "Als „Bearer <Token>“ senden",
    insecure:
      "Diese Adresse ist nicht verschlüsselt. Nutze https://, außer der Server läuft auf diesem Rechner.",
    tokenInQuery: "Leg den Token besser in einen Header; Adressen werden angezeigt.",
  },
  command: {
    title: "Welcher Befehl?",
    checking: "Befehl wird gesucht …",
    found: (path) => `Gefunden: ${path}`,
    missing: "Auf diesem Rechner nicht gefunden.",
    looksLikePackage:
      "Das sieht nach einem Paket aus. Soll AgentPier es stattdessen installieren?",
    switchToPackage: "Zum Paket wechseln",
    docker:
      "Docker wird nicht unterstützt; es läuft als eigener Befehl mit deinen Benutzerrechten.",
  },
  settings: {
    title: (name) => `Einstellungen für ${name}`,
    intro:
      "Diese Werte bekommt der Server, wenn er startet. Die Anleitung des Anbieters sagt, welche er braucht.",
    headersIntro: "Diese Header werden bei jeder Anfrage an den Server mitgeschickt.",
    noHeaders: "Bei dieser Anmeldung werden keine Header mitgeschickt.",
    required: "Pflicht",
    secret: "Geheim",
    optional: "Optional",
    noDescription: "Keine Beschreibung",
    remove: (name) => `${name} entfernen`,
    removeShort: "Entfernen",
    add: "Einstellung hinzufügen",
    addHeader: "Header hinzufügen",
    name: "Name",
    value: "Wert",
    show: (name) => `Wert von ${name} anzeigen`,
    hide: (name) => `Wert von ${name} verbergen`,
    writeSwitch:
      "Diese Einstellung entscheidet, ob der Server etwas ändern darf. Lass sie aus, dann kann er erst mal nur lesen.",
    problems: {
      requiredEmpty: "Wird zum Starten des Servers gebraucht.",
      reference:
        "Dieser Wert verweist auf eine andere Einstellung (${…}). Trag hier den echten Wert ein.",
      envName: "Buchstaben, Ziffern und Unterstriche; nicht mit einer Ziffer beginnen.",
      headerName: "Ein Header-Name hat keine Leer- oder Sonderzeichen.",
      duplicate: "Dieser Name kommt doppelt vor.",
      tooLong: "Dieser Wert ist zu lang (höchstens 16 KiB).",
      lineBreak: "Ein Wert darf keine Zeilenumbrüche enthalten.",
      placeholder:
        "Nutze {agent.workspace} oder {agent.attachments}, allein oder mit einem Unterordner wie /voice. Ein Ordner . oder .. ist nicht erlaubt.",
      placeholderRemote:
        "Agenten-Platzhalter gibt es nur in den Einstellungen eines lokalen Servers.",
    },
    placeholdersHint:
      "Ein Pfad kann auf den eigenen Ordner jedes Agenten zeigen: {agent.workspace} oder {agent.attachments}.",
    placeholdersLabel: "So funktionieren Agenten-Platzhalter",
    placeholdersFolders:
      "{agent.workspace} ist der Arbeitsbereich des Agenten, {agent.attachments} der Anhänge-Ordner darin. Ein Unterordner darf folgen, etwa {agent.workspace}/voice. In einem Argument darf fester Text davorstehen, etwa --dir={agent.workspace}.",
    placeholdersPerAgent:
      "AgentPier startet den Server für jeden Agenten einzeln und setzt dessen Ordner ein. Kein Agent liest oder schreibt die Dateien eines anderen, und kein gemeinsamer Ordner braucht Zugriff.",
    placeholdersClis: "Coding-CLIs können keinen Server mit Agenten-Platzhaltern nutzen.",
    useWorkspace: "Arbeitsbereich des Agenten",
    useAttachments: "Anhänge des Agenten",
    useWorkspaceFor: (name) => `Arbeitsbereich des Agenten für ${name} verwenden`,
    useAttachmentsFor: (name) => `Anhänge-Ordner des Agenten für ${name} verwenden`,
    placeholderNote: "Jeder Agent bekommt hier seinen eigenen Ordner.",
    argumentPlaceholder:
      "Ein Argument nutzt einen Agenten-Platzhalter falsch. Nutze {agent.workspace} oder {agent.attachments}, allein, mit einem Unterordner oder nach festem Text wie --dir=.",
    cwdPlaceholder:
      "Nutze hier {agent.workspace} oder {agent.attachments}, allein oder mit einem Unterordner.",
    useWorkspaceCwd: "Arbeitsbereich des Agenten als Arbeitsordner verwenden",
    argsTitle: "Argumente und Arbeitsordner",
    argsNone: "keine",
    argsHint: "Nur nötig, wenn die Anleitung zusätzliche Argumente nennt.",
    argument: (n) => `Argument ${n}`,
    argumentRequired:
      "Dieses Argument braucht einen Wert. Trage ihn ein oder entferne das Argument.",
    addArgument: "Argument hinzufügen",
    removeArgument: (n) => `Argument ${n} entfernen`,
    cwd: "Arbeitsordner (optional, absoluter Pfad oder Agenten-Platzhalter)",
    cwdNote: "Claude Code kann keinen Server mit Arbeitsordner nutzen.",
  },
  install: {
    title: (name) => `${name} installieren`,
    summary: (name, count, secret) =>
      `${name} · ${count} Einstellungen (${secret} geheim)`,
    checking: "Das Paket und alle Abhängigkeiten werden geprüft …",
    previewFailed:
      "Das Paket konnte nicht geprüft werden. Geh zurück und versuch es erneut.",
    progressTitle: "Installation",
    saved: "Gespeichert",
    installing: (count) =>
      `${count} Pakete werden installiert (beim ersten Mal wird auch die Toolchain geladen)`,
    checkingProgram: "Programm wird geprüft",
    installed: "Installiert",
    choose: "Programm zum Starten wählen",
    failed: "Installation fehlgeschlagen",
    tryAgain: "Erneut versuchen",
    changeVersion: "Version ändern",
    nextConnect: "Weiter: verbinden",
    background:
      "Die Installation läuft im Hintergrund weiter; du findest sie unter MCP-Server.",
    backToPackage: "Zurück zum Paket",
  },
  review: {
    title: "Prüfen und speichern",
    name: "Name",
    address: "Adresse",
    commandLine: "Befehlszeile",
    workingDirectory: "Arbeitsverzeichnis",
    settingNames: (names) => `${names} (Werte verborgen)`,
    noSettings: "Keine",
    signIn: "Anmeldung",
    settings: "Einstellungen",
    settingsCount: (count) => `${count}, Werte nach dem Speichern verborgen`,
    save: "Server speichern",
    allowAndSave: "Erlauben und speichern",
  },
  connect: {
    title: (name) => `Wer darf ${name} nutzen?`,
    intro:
      "Wähl die Coding-CLIs und Agents, die die Tools dieses Servers bekommen. Du kannst das jederzeit ändern.",
    clis: "Coding-CLIs",
    clisHomeNote:
      "Eine Coding-CLI wird über ihr eingebautes lokales Profil verbunden: AgentPier trägt den Server in deine eigene Konfiguration im Home-Ordner dieses Rechners ein, die jeder Account dieser CLI nutzt, auch wenn du sie im Terminal startest.",
    cliHint: (file) => `Schreibt in ${file}, für alle Accounts`,
    agents: "Agents",
    agentsLoading: "Agents werden geladen …",
    agentsFailed: "Die Agents konnten nicht geladen werden.",
    shell: (level) => `Shell: ${level}`,
    telegramLocked:
      "Hat einen eigenen Telegram-Bot für andere Personen und darf deshalb keine lokalen Programme starten.",
    allows: "Was das erlaubt",
    stdioRights:
      "Läuft auf diesem Rechner mit deinen Benutzerrechten. Jede Session der gewählten CLIs und Agents startet ihn, auch wenn du eine CLI im Terminal startest.",
    writeOff: (name) => `${name} ist aus, er kann also nur lesen.`,
    writeOn: (name) => `${name} ist an, er kann also etwas ändern.`,
    writeStored: (name) =>
      `${name} ist gespeichert; AgentPier kann den Wert nicht zeigen.`,
    writeNone:
      "Kein bekannter Schreibschalter – was er ändern kann, hängt vom Schlüssel ab, den du ihm gibst.",
    shellSeparate:
      "Shell ist etwas anderes: Agents mit Shell-Zugriff können ohnehin jeden Befehl ausführen.",
    agentShell: (name, level) => `${name}: Shell ${level}`,
    agentSettings: (name) => `Einstellungen von ${name} öffnen`,
    oauthNote:
      "Nach dem Speichern meldest du dich einmal pro CLI an; der nächste Schritt zeigt wie.",
    waiting: "Wird verbunden, sobald das Paket installiert ist …",
    save: "Speichern und verbinden",
    allow: "Erlauben und verbinden",
    whenInstalled: "Nach der Installation verbinden",
    skip: "Erst mal überspringen",
    saveChanges: "Änderungen speichern",
  },
  done: {
    ready: (name) => `${name} ist bereit`,
    saved: (name) => `${name} ist gespeichert`,
    package: "Paket",
    packageStates: {
      ready: "installiert",
      installing: "wird im Hintergrund installiert",
      failed: "Installation fehlgeschlagen",
      missing: "nicht installiert",
      choosing: "wartet auf die Programmwahl",
    },
    clis: "Coding-CLIs",
    cliFailed: (reason) => `Die Coding-CLIs konnten nicht geändert werden: ${reason}`,
    agents: "Agents",
    agentConnected: (name) => `${name} · verbunden`,
    agentRemoved: (name) => `${name} · entfernt`,
    agentFailed: (name, reason) => `${name} · nicht verbunden: ${reason}`,
    agentGone: "Den Agent gibt es nicht mehr.",
    packageNotReady: "Nichts wurde verbunden, weil das Paket nicht installiert ist.",
    tryAgain: "Erneut versuchen",
    settings: "Einstellungen",
    settingsStored: (count) => `${count} gespeichert, Werte verborgen`,
    next: "Als Nächstes",
    restart: "Starte laufende Sessions neu, damit die neuen Tools erscheinen.",
    open: "Server öffnen",
    another: "Weiteren Server hinzufügen",
    changesSaved: "Änderungen gespeichert",
    backToServer: "Zurück zum Server",
  },
  overview: {
    sourceTitle: "Quelle und Name",
    settingsTitle: "Einstellungen",
    usersTitle: "Wer darf ihn nutzen",
    change: "Ändern",
    changeNamed: (title) => `Ändern: ${title}`,
    packageLine: (name, version) => `Paket ${name}@${version}`,
    startupTimeoutLine: (seconds) => `Start-Timeout ${seconds} s`,
    toolTimeoutLine: (seconds) => `Tool-Timeout ${seconds} s`,
    noSettings: "Keine Einstellungen",
    nobody: "Noch niemand",
    agentFoldersTitle: "Agentenordner",
    agentFoldersHint: "Jeder Agent startet den Server mit seinem eigenen Ordner.",
    agentFoldersNone: "Noch kein Agent nutzt ihn.",
    agentFolderStates: {
      active: "in Gebrauch",
      pending: "gilt ab der nächsten Änderung oder dem nächsten Start",
      unsafe: "nicht gestartet: Ein Link oder eine Datei blockiert den Ordner",
      unavailable: "Agenten sind noch nicht eingerichtet",
    },
    agentFolderLine: (name, state) => `${name}: ${state}`,
    argumentLabel: (n) => `Argument ${n}`,
    cwdLabel: "Arbeitsordner",
  },
  edit: {
    save: "Änderungen speichern",
    renameNote:
      "Laufende Sessions behalten den alten Namen bis zum Neustart; OAuth-Anmeldungen unter dem alten Namen werden abgemeldet.",
  },
  paste: {
    title: "Einrichtung einfügen",
    label: "Einrichtung aus der Anleitung",
    helper:
      "Füge den JSON-Block für Claude Desktop, Cursor oder eine ähnliche App ein. AgentPier liest ihn in diesem Browser. Nur der Paketname wird bei npm oder PyPI nachgeschlagen; deine Werte bleiben auf diesem Rechner.",
    pasteButton: "Einfügen",
    read: "Einrichtung lesen",
    editText: "Text bearbeiten",
    foundTitle: "Das haben wir gefunden",
    source: "Quelle",
    sources: {
      npm: (name) => `npm-Paket ${name}`,
      pypi: (name) => `PyPI-Paket ${name}`,
      remote: (kind) => `Online (${kind})`,
      command: (command) => `Eigener Befehl ${command}`,
    },
    args: "Argumente",
    settings: "Einstellungen",
    valueTaken: "Wert übernommen",
    valueMissing: "braucht einen Wert",
    fields: { args: "Ein Argument", url: "Die Adresse", command: "Der Befehl" },
    refusedLeft: (names) =>
      `Nicht übernommen aus diesem Block: ${names}. Richte sie von Hand ein.`,
    secretsNote:
      "Alle Werte werden nur auf diesem Rechner gespeichert und nie wieder angezeigt.",
    reviewNote:
      "Eine Anleitung ist keine Sicherheitsprüfung. Prüfe vor der Installation, wer das Paket veröffentlicht hat.",
    notTaken: "Nicht übernommen",
    warningsTitle: "Hinweise",
    others: (names, count) =>
      `${count} ${count === 1 ? "weiterer Server" : "weitere Server"} in diesem Block: ${names} – richte sie nacheinander ein`,
    position: (line, column) => `Zeile ${line}, Spalte ${column}.`,
    errors: {
      tooLong: "Das ist zu lang für einen Einrichtungsblock.",
      invalidJson:
        "Das ist kein gültiges JSON. Kopiere den ganzen Block samt geschweifter Klammern { }.",
      tooDeep: "Dieser Block ist zu tief verschachtelt für einen Einrichtungsblock.",
      noServer:
        "Kein Server gefunden. AgentPier versteht mcpServers-, servers-, mcp- und context_servers-Blöcke.",
      notJson:
        "Das ist kein JSON. Füge die JSON-Variante aus der Anleitung ein oder richte den Server von Hand ein.",
      invalidArgs:
        "Die Argumente dieses Servers sind nicht alle Text, deshalb kann er nicht übernommen werden.",
      noCommand: "Dieser Server hat weder einen Befehl noch eine Adresse.",
      nameInvalid:
        "Gib 1 bis 30 Buchstaben, Ziffern, Bindestriche oder Unterstriche ein, beginnend mit einem Buchstaben.",
      nameTaken:
        "Ein Server mit diesem Namen existiert bereits. Wähle einen anderen Namen.",
    },
    ignored: {
      extraPackage:
        "Ein weiteres Paket des Befehls; nur das erste wird installiert. Füge dieses bei Bedarf separat hinzu.",
      runner:
        "AgentPier installiert das Paket selbst, statt es bei jedem Start herunterzuladen.",
      yes: "Nur für npx nötig.",
      cmdWrapper: "Ein Windows-Befehlsaufruf; hier nicht nötig.",
      resolverFlag: "AgentPier löst Abhängigkeiten selbst auf.",
      unknownFlag:
        "Diese Option wird bei der Installation durch AgentPier nicht genutzt.",
      unmanaged: "AgentPier verwaltet diese Einstellung nicht.",
      consumed: "Wurde zur Wahl der Verbindungsart genutzt.",
      envFile: "AgentPier kann keine env-Dateien lesen; trag die Werte hier ein.",
      oauth: "Die Anmeldung wählst du beim Adressschritt.",
      unknown: "Unbekannte Einstellung; nicht übernommen.",
      invalidName: "Dieser Name ist für eine Einstellung nicht erlaubt.",
      notString: "Nur Textwerte werden übernommen.",
    },
    warnings: {
      pinned: "Wird bei der Installation auf eine exakte Version festgelegt.",
      extras: "Extras werden nicht installiert.",
      docker:
        "Docker wird als Paket nicht unterstützt; das läuft als eigener Befehl mit deinen Benutzerrechten.",
      reference: (name, ref) =>
        `${name} verweist auf eine andere Einstellung (${ref}). Trag den echten Wert unter Einstellungen ein.`,
      placeholder: (name) => `Die Anleitung zeigt einen Platzhalter für ${name}.`,
      tokenInArgs:
        "Leg Tokens besser in Einstellungen oder Header; Argumente und Adressen werden angezeigt.",
      tokenInQuery:
        "Leg Tokens besser in Einstellungen oder Header; Argumente und Adressen werden angezeigt.",
      stringified: (name) => `${name} wird als Text übernommen.`,
      cwdRelative:
        "Der Arbeitsordner muss ein absoluter Pfad sein; er wurde leer gelassen.",
      guessed: "Aus der Adresse geschlossen; ändere das bei Bedarf.",
      duplicateKey: (name) => `${name} kommt doppelt vor; der letzte Eintrag gilt.`,
      nameChanged: (name, _ref, to) => `Der Name ${name} wurde zu ${to} geändert.`,
      nameTaken: (name, _ref, to) =>
        `${name} ist schon vergeben; der neue Server heißt ${to}.`,
      tooMany: "Nur die ersten 100 Einträge werden übernommen.",
      controlChars: (name) => `${name} enthielt Steuerzeichen und wurde leer gelassen.`,
      tooLongValue: (name) => `${name} ist länger als 16 KiB und wurde leer gelassen.`,
      tooManyServers: "Nur die ersten 20 Server in diesem Block werden gelesen.",
    },
  },
};
