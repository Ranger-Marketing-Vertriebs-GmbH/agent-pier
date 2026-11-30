export const devicesCopy = {
  title: "Android-Geräte",
  // Der Menüeintrag und die Seite, auf der alles zu Android-Geräten liegt.
  area: "Geräte",
  intro:
    "Telefone, auf denen Agenten und Sessions Apps und Websites testen: emulierte Android-Telefone, die auf diesem Rechner in Googles Android Emulator laufen (ein laufendes braucht etwa 3 bis 6 GB Arbeitsspeicher), echte Android-Telefone an einem Computer, den du unter Computer koppelst, und die iOS-Simulatoren eines gekoppelten Macs mit Xcode.",
  loading: "Android-Geräte werden geladen …",
  installation: {
    group: "Installation",
    label: "Android Emulator, Platform Tools, System-Image und scrcpy-Server",
    description: (download, disk) =>
      `Wird von Google und GitHub in das Datenverzeichnis von AgentPier geladen: ${download} Download, ${disk} auf der Festplatte. Außerhalb davon wird nichts installiert, und deine eigene Android-Einrichtung bleibt unberührt.`,
    states: {
      absent: "Nicht installiert",
      downloading: "Lädt herunter",
      unpacking: "Entpackt",
      checking: "Prüft",
      removing: "Wird deinstalliert",
      installed: "Installiert",
      failed: "Fehlgeschlagen",
      unavailable: "Nicht verfügbar",
    },
    components: {
      platformTools: "Platform Tools",
      emulator: "Emulator",
      image: "System-Image",
      scrcpy: "scrcpy-Server",
    },
    downloading: (component, received, total) =>
      `${component} wird heruntergeladen: ${received} von ${total}`,
    unpacking: (component) => `${component} wird entpackt`,
    checking: (component) => `${component} wird geprüft`,
    starting: "Download wird gestartet",
    removing: "Die Geräte und die Android-Komponenten werden gelöscht",
    updating:
      "Eine neuere Version wird installiert. Bis sie fertig ist, können keine Geräte starten.",
    versions: (emulator, platformTools, image, scrcpy) =>
      `Emulator ${emulator}, Platform Tools ${platformTools}, System-Image ${image}, scrcpy-Server ${scrcpy}`,
    versionUnknown: "nicht installiert",
    updateFailed: (reason) =>
      `Die Aktualisierung auf die aktuellen Versionen ist fehlgeschlagen, die installierten Versionen bleiben in Gebrauch. ${reason}`,
    updatePending:
      "Diese AgentPier-Version nutzt neuere Komponenten. Aktualisiere sie hier, sonst werden sie beim nächsten Start von AgentPier aktualisiert, solange kein Gerät läuft.",
    helperPending:
      "Der scrcpy-Server ist noch nicht installiert. Bis dahin zeigt die Ansicht eines Geräts Bilder statt Video, und auf einem Gerät lässt sich nur einfacher ASCII-Text tippen. Aktualisiere hier, um ihn zu installieren; der Dialog nennt seine Lizenz. Von selbst installiert AgentPier ihn nicht.",
    requested:
      "Die Installation wurde vom Installer angefordert und beginnt mit dem nächsten Start von AgentPier. Du kannst sie auch hier starten.",
    install: "Installieren …",
    installHint: (download) =>
      `Lädt nach deiner Bestätigung ${download} von Google und GitHub.`,
    retry: "Erneut versuchen …",
    retryHint: "Setzt den Download dort fort, wo er stehen geblieben ist.",
    update: "Aktualisieren …",
    updateHint: "Installiert die Versionen, die diese AgentPier-Version nutzt.",
    cancel: "Installation abbrechen",
    cancelHint: "Was schon geladen ist, bleibt für den nächsten Versuch erhalten.",
    remove: "Deinstallieren …",
    removeHint: "Löscht die Android-Komponenten und alle Geräte.",
    removeBusyHint: "Stoppe zuerst alle Geräte.",
    waitHint: "Läuft gerade",
  },
  installDialog: {
    title: "Android-Geräte installieren?",
    body: (download, disk, host) =>
      `AgentPier lädt vier Komponenten von ${host} in sein Datenverzeichnis: ${download} Download, ${disk} auf der Festplatte. Ein begonnener Download wird nach einer Unterbrechung fortgesetzt.`,
    componentsLabel: "Was geladen wird",
    emulator: (version) => `Android Emulator ${version}`,
    platformTools: (version) => `Android SDK Platform-Tools ${version} (adb)`,
    image: (api, abi) =>
      `Google-APIs-System-Image für Android API ${api} (${abi}), ohne Play Store`,
    scrcpy: (version) =>
      `scrcpy-Server ${version} (Genymobile, von GitHub): läuft auf einem Gerät, für die Videoansicht und zum Tippen beliebiger Texte`,
    terms:
      "Google stellt die Android-Komponenten unter eigenen Bedingungen bereit, Genymobile den scrcpy-Server unter der Apache License 2.0. Mit der Installation akzeptierst du sie:",
    notRedistributed:
      "AgentPier gibt keine dieser Dateien weiter. Jedes weitere Gerät braucht etwa 4 GB auf der Festplatte.",
    confirm: "Akzeptieren und installieren",
  },
  removeDialog: {
    title: "Android-Geräte deinstallieren?",
    body: (count) =>
      count === 1
        ? "Das löscht die Android-Komponenten und dein 1 Gerät mit allem darauf: Apps, Anmeldungen und Dateien. Das lässt sich nicht rückgängig machen."
        : `Das löscht die Android-Komponenten und deine ${count} Geräte mit allem darauf: Apps, Anmeldungen und Dateien. Das lässt sich nicht rückgängig machen.`,
    bodyEmpty:
      "Das löscht die Android-Komponenten aus dem Datenverzeichnis. Es gibt keine Geräte.",
    confirm: "Deinstallieren",
  },
  list: {
    group: "Geräte",
    add: "+ Neues Gerät",
    summary: (total, maxDevices, running, maxRunning) =>
      `${total} von ${maxDevices} Geräten, ${running} von ${maxRunning} laufen`,
    empty: "Noch keine Geräte. Lege eines mit „Neues Gerät“ an.",
    emptyNotInstalled:
      "Installiere die Android-Komponenten unter Geräte, um Geräte anzulegen.",
    emptyUnavailable: "Auf diesem Rechner können keine Android-Geräte laufen.",
    states: {
      stopped: "Gestoppt",
      starting: "Startet",
      running: "Läuft",
      stopping: "Stoppt",
      failed: "Fehlgeschlagen",
      resetting: "Wird zurückgesetzt",
      deleting: "Wird gelöscht",
    },
    creatorOwner: "Von dir angelegt",
    creatorAgent: (name) => `Von Agent ${name} angelegt`,
    creatorSession: (name) => `Von Session ${name} angelegt`,
    creatorGone: "Ersteller existiert nicht mehr",
    creatorAgentGone: "Von einem Agenten angelegt, den es nicht mehr gibt",
    creatorSessionGone: "Von einer Session angelegt, die es nicht mehr gibt",
    assigned: (names) => `Zugewiesen an ${names}`,
    assignedAgent: (name) => `Agent ${name}`,
    assignedSession: (name) => `Session ${name}`,
    assignedPassed: (name, lead) =>
      `${name} (von ${lead} für eine Aufgabe weitergegeben)`,
    assignedPassedUnnamed: (name) =>
      `${name} (vom leitenden Agenten für eine Aufgabe weitergegeben)`,
    assignedMore: (names, more) => `Zugewiesen an ${names} und ${more} weitere`,
    assignedManage: (name) => `${name} (darf zurücksetzen und löschen)`,
    assignedNone: "Nicht zugewiesen",
    size: (size) => `${size} auf der Festplatte`,
    held: "Du hältst dieses Gerät",
    heldUntil: (time) => `Du steuerst dieses Gerät bis ${time}`,
    recentUsers: (names) => `Zuletzt genutzt von ${names}`,
    viewers: (count) => (count === 1 ? "1 offene Ansicht" : `${count} offene Ansichten`),
    imageOutdated:
      "Dieses Gerät nutzt ein früheres System-Image. Es startet weiterhin; beim Zurücksetzen wechselt es auf das aktuelle Image.",
    imageOutdatedBlocked:
      "Dieses Gerät nutzt ein früheres System-Image. Es startet weiterhin, lässt sich aber erst zurücksetzen, wenn die Installation unten aktuell ist.",
    start: "Starten",
    stop: "Stoppen",
    reset: "Zurücksetzen …",
    delete: "Löschen …",
    startNamed: (name) => `${name} starten`,
    stopNamed: (name) => `${name} stoppen`,
    resetNamed: (name) => `${name} zurücksetzen …`,
    deleteNamed: (name) => `${name} löschen …`,
    actionsLabel: (name) => `Aktionen für ${name}`,
    createBlocked: (maxDevices) =>
      `Das Limit von ${maxDevices} Geräten ist erreicht. Lösche ein Gerät oder erhöhe unten das Limit.`,
    // Ein echtes Telefon eines gekoppelten Computers (einer Gerätebrücke).
    phoneOn: (computer) => `Telefon an ${computer}`,
    phoneOnUnknown: "Telefon an einem Computer, der nicht mehr gekoppelt ist",
    // Ein echtes iPhone eines gekoppelten Macs (die Gerätequelle `iphone`).
    iphoneOn: (computer) => `iPhone an ${computer}`,
    iphoneOnUnknown: "iPhone an einem Mac, der nicht mehr gekoppelt ist",
    phoneStates: { online: "Verbunden", offline: "Nicht verbunden" },
    phoneUseOnly:
      "Agenten und Sessions dürfen dieses Telefon benutzen; es wird hier nie zurückgesetzt oder gelöscht.",
    remove: "Entfernen …",
    removeNamed: (name) => `${name} entfernen …`,
    // Ein iOS-Simulator eines gekoppelten Macs (einer Gerätebrücke mit Xcode).
    simulatorOn: (computer) => `iOS-Simulator auf ${computer}`,
    simulatorOnUnknown: "iOS-Simulator auf einem Mac, der nicht mehr gekoppelt ist",
    simulatorFound: "Auf dem Mac gefunden, nur zur Nutzung",
    simulatorAway: "Nicht verfügbar",
    simulatorUseOnly:
      "AgentPier hat diesen Simulator nicht angelegt: Agenten und Sessions dürfen ihn benutzen, und er wird hier nie zurückgesetzt oder gelöscht.",
  },
  removePhoneDialog: {
    title: (name) => `Telefon „${name}“ entfernen?`,
    body: "Das Telefon ist hier kein Gerät mehr: Agenten und Sessions verlieren es, und seine Freigaben werden gelöscht. Auf dem Telefon selbst ändert sich nichts. Es bleibt unter seinem Computer, wo du es wieder hinzufügen kannst.",
    confirm: "Jetzt entfernen",
  },
  removeIphoneDialog: {
    title: (name) => `iPhone „${name}“ entfernen?`,
    body: "Das iPhone ist hier kein Gerät mehr: Agenten und Sessions verlieren es, und seine Freigaben werden gelöscht. Ist es jetzt mit seinem Mac verbunden, entfernt der Mac AgentPiers eigene UI-Treiber-App (WebDriverAgent) davon; sonst bleibt diese App auf dem iPhone, bis du sie dort löschst. Sonst ändert sich auf dem iPhone nichts: Deine Apps, Dateien und Einstellungen bleiben. Es bleibt unter seinem Mac, wo du es wieder hinzufügen kannst.",
    confirm: "Jetzt entfernen",
  },
  removeSimulatorDialog: {
    title: (name) => `Simulator „${name}“ entfernen?`,
    body: "Der Simulator ist hier kein Gerät mehr: Agenten und Sessions verlieren ihn, und seine Freigaben werden gelöscht. Er bleibt auf dem Mac, wie er ist, mit seinen Apps und Dateien, und du kannst ihn unter seinem Computer wieder hinzufügen.",
    confirm: "Jetzt entfernen",
  },
  resetSimulatorDialog: {
    title: (name) => `Simulator „${name}“ zurücksetzen?`,
    body: "Der Simulator geht auf seinem Mac in den Werkszustand zurück: Alle Apps, Anmeldungen und Dateien darauf werden gelöscht. Sein Name bleibt, ebenso, wer ihn nutzen darf. Ein gestarteter Simulator wird vorher heruntergefahren.",
    confirm: "Jetzt zurücksetzen",
  },
  deleteSimulatorDialog: {
    title: (name) => `Simulator „${name}“ löschen?`,
    body: "Der Simulator wird auf seinem Mac mit allem darauf gelöscht: Apps, Anmeldungen und Dateien. Ein gestarteter Simulator wird vorher heruntergefahren. Das lässt sich nicht rückgängig machen.",
    confirm: "Jetzt löschen",
  },
  createDialog: {
    title: "Neues Gerät",
    name: "Name",
    nameHint:
      "1 bis 40 Zeichen. Das Gerät ist ein Telefon mit Android 16 und 720 × 1600 Pixeln und braucht nach dem ersten Start etwa 4 GB auf der Festplatte.",
    placeholder: "Testtelefon",
    submit: "Gerät anlegen",
  },
  resetDialog: {
    title: (name) => `Gerät „${name}“ zurücksetzen?`,
    body: "Das Gerät geht in den Werkszustand zurück: Alle Apps, Anmeldungen und Dateien darauf werden gelöscht. Sein Name bleibt, ebenso, wer es nutzen darf. Ein laufendes Gerät wird vorher gestoppt.",
    confirm: "Jetzt zurücksetzen",
  },
  deleteDialog: {
    title: (name) => `Gerät „${name}“ löschen?`,
    body: "Das Gerät und alles darauf werden gelöscht: Apps, Anmeldungen und Dateien. Ein laufendes Gerät wird vorher gestoppt. Das lässt sich nicht rückgängig machen.",
    confirm: "Jetzt löschen",
  },
  limits: {
    group: "Limits",
    maxDevices: "Geräte insgesamt",
    maxDevicesSub: "1 bis 20. Jedes Gerät belegt etwa 4 GB auf der Festplatte.",
    maxRunning: "Gleichzeitig laufende Geräte",
    maxRunningSub:
      "1 bis 5. Jedes laufende Gerät braucht etwa 3 bis 6 GB Arbeitsspeicher. Ist das Limit erreicht, stoppt der Start eines weiteren Geräts das am längsten ungenutzte.",
    idle: "Ein laufendes Gerät stoppt nach 15 Minuten ohne Nutzung von selbst, und alle Geräte stoppen, wenn AgentPier stoppt.",
    invalid: "Gib 1 bis 20 Geräte insgesamt und 1 bis 5 gleichzeitig laufende Geräte an.",
    save: "Limits speichern",
  },
  // Why a device bridge cannot serve phones (its hello's `capabilities.android.problem`,
  // client/adb-tools.js); `version` is the pinned platform-tools version.
  adbProblems: {
    ADB_TERMS_NOT_ACCEPTED: (version) =>
      `Dieser Computer hat kein adb in der Version, die AgentPier nutzt, und Googles Bedingungen für die Platform-Tools wurden beim Koppeln nicht akzeptiert. Kopple erneut mit --accept-android-terms oder installiere die Platform-Tools ${version}.`,
    ADB_PLATFORM_UNSUPPORTED: (version) =>
      `Google bietet für diesen Computer keine festgelegten Platform-Tools an. Installiere dort die Platform-Tools ${version}, sodass adb im PATH liegt.`,
    ADB_VERSION_MISMATCH: (version) =>
      `Das adb auf diesem Computer hat nicht die Version, die AgentPier nutzt, und für ihn lässt sich keines herunterladen. Installiere dort die Platform-Tools ${version}.`,
    ADB_PORT_IN_USE:
      "Den adb-Port der Brücke nutzt ein anderes Programm, zum Beispiel eine zweite Brücke auf diesem Computer. Gib dieser Brücke mit AGENTPIER_DEVICE_BRIDGE_ADB_PORT einen anderen Port oder beende die andere.",
    ADB_DOWNLOADING:
      "Die Brücke lädt gerade Googles Platform-Tools herunter. Telefone werden angeboten, sobald sie bereitstehen.",
    ADB_SETUP_FAILED:
      "Die Brücke konnte ihre Ordner für adb nicht anlegen (volle Festplatte oder fehlende Rechte). Sieh in ihr Protokoll und starte sie neu.",
    ADB_DOWNLOAD_FAILED:
      "Die Brücke konnte Googles Platform-Tools nicht herunterladen. Sie versucht es bei ihrem nächsten Start wieder.",
    ADB_SERVER_FAILED:
      "Der eigene adb-Server der Brücke ist nicht gestartet. Vielleicht nutzt ein anderes Programm seinen Port (47680); starte die Brücke neu.",
    LOCAL_NETWORK_BLOCKED:
      "Die Brücke erreicht AgentPier im lokalen Netzwerk nicht, vermutlich blockiert durch den macOS-Datenschutz für das lokale Netzwerk. Erlaube auf diesem Mac die Abfrage, ob „node“ Geräte im lokalen Netzwerk finden darf; hast du sie verpasst, schalte „node“ unter Systemeinstellungen › Datenschutz & Sicherheit › Lokales Netzwerk ein. Die Brücke verbindet sich dann innerhalb von Sekunden von selbst.",
  },
  // Die Computer, die ihre Telefone anbieten (Gerätebrücken, Geräte › Computer).
  bridges: {
    group: "Computer",
    hint: "Ein Computer mit angeschlossenen Android-Telefonen (USB oder kabelloses Debugging) führt AgentPiers Gerätebrücke aus und bietet seine Telefone hier an, ein Mac mit Xcode auch seine iOS-Simulatoren und die daran angeschlossenen iPhones. Du wählst, welche Telefone, Simulatoren und iPhones Geräte für Agenten und Sessions werden. macOS und Linux; adb lädt die Brücke selbst herunter, sobald du Googles Bedingungen akzeptierst.",
    pair: "+ Computer koppeln",
    nothingToAdd:
      "Gerade lässt sich kein Telefon hinzufügen. Schließe eines mit eingeschaltetem USB-Debugging an und bestätige seine Abfrage, oder kopple zuerst einen Computer.",
    empty:
      "Noch kein Computer ist gekoppelt. Kopple einen mit „Computer koppeln“, um die Android-Telefone daran zu nutzen.",
    states: {
      online: "Verbunden",
      offline: "Offline",
      "needs-update": "Braucht Aktualisierung",
    },
    os: { darwin: "macOS", linux: "Linux" },
    system: (os, arch) => `${os} (${arch})`,
    lastSeen: (time) => `Zuletzt gesehen ${time}`,
    neverSeen: "Noch nicht verbunden",
    update: {
      current: "Brücke aktuell",
      updating: "Die Brücke wird aktualisiert …",
      outdated:
        "Eine neue Version der Brücke wartet, bis kein Telefon dieses Computers benutzt wird.",
      manual:
        "Eine neue Version der Brücke ist verfügbar. Automatische Aktualisierungen sind auf diesem Computer aus.",
      failed:
        "Die letzte Aktualisierung der Brücke ist auf diesem Computer gescheitert und wurde auf die vorige Version zurückgenommen.",
      nodeFailed: (version, previous) =>
        previous
          ? `Node.js ${version} ist auf diesem Computer gescheitert und wurde auf Node.js ${previous} zurückgenommen.`
          : `Node.js ${version} ist auf diesem Computer gescheitert und wurde zurückgenommen.`,
      nodeRefused: (version, reason) =>
        `Node.js ${version} ließ sich auf diesem Computer nicht installieren. ${reason}`,
    },
    node: (version) => `Node.js ${version}`,
    updateNow: "Jetzt aktualisieren",
    updateNamed: (name) => `${name} jetzt aktualisieren`,
    updateAgain: "Erneut versuchen …",
    updateAgainNamed: (name) => `Aktualisierung von ${name} erneut versuchen …`,
    retryDialog: {
      title: (name) => `Aktualisierung von „${name}“ erneut versuchen?`,
      body: "Diese Aktualisierung ist auf diesem Computer schon einmal gescheitert: Sie wurde zurückgenommen, oder ihr Node.js ließ sich nicht installieren. Scheitert sie wieder, behält der Computer die Version, die er jetzt hat.",
      confirm: "Jetzt erneut versuchen",
    },
    rename: "Umbenennen …",
    renameNamed: (name) => `${name} umbenennen …`,
    renameDialog: {
      title: "Computer umbenennen",
      name: "Name",
      hint: "1 bis 64 Zeichen. Die Telefone behalten ihre eigenen Namen.",
      submit: "Namen speichern",
    },
    unpair: "Entkoppeln …",
    unpairNamed: (name) => `${name} entkoppeln …`,
    unpairDialog: {
      title: (name) => `„${name}“ entkoppeln?`,
      body: "Der Computer kann sich nicht mehr verbinden: Seine Brücke beendet sich und schaltet ihren Autostart aus. Kopple ihn erneut, um ihn zu nutzen.",
      phones: (names) =>
        `Diese Telefone werden als Geräte vergessen, und Agenten und Sessions verlieren sie: ${names}.`,
      simulators: (names) =>
        `Diese Simulatoren werden als Geräte vergessen, und Agenten und Sessions verlieren sie: ${names}.`,
      iphones: (names) =>
        `Diese iPhones werden als Geräte vergessen, und Agenten und Sessions verlieren sie: ${names}. Der Mac entfernt zuerst die UI-Treiber-App von AgentPier von denen, die jetzt mit ihm verbunden sind; auf den anderen bleibt sie, bis du sie auf dem iPhone löschst. Sonst ändert sich darauf nichts.`,
      iphonesOffline: (names) =>
        `Diese iPhones werden als Geräte vergessen, und Agenten und Sessions verlieren sie: ${names}. Der Mac ist offline, deshalb bleibt die UI-Treiber-App von AgentPier auf ihnen, bis du sie auf dem iPhone löschst. Sonst ändert sich darauf nichts.`,
      created: (names) =>
        `Die Simulatoren, die AgentPier auf diesem Mac angelegt hat, bleiben mit allem darauf erhalten: ${names}. Lösche sie in Xcode, wenn du sie nicht mehr brauchst; nach erneutem Koppeln gehören sie wieder AgentPier, sobald du sie hinzufügst.`,
      confirm: "Entkoppeln",
    },
    // Der UI-Treiber eines Macs für echte iPhones (`ios-device`-Fähigkeit, `wda`).
    iphoneWda: {
      absent:
        "WebDriverAgent, das die Bildschirme der iPhones liest und bedient, wird bei der ersten Nutzung auf diesem Mac mit deinem Apple-Team gebaut.",
      downloading: "Der Quellcode von WebDriverAgent wird von GitHub geladen …",
      building: "WebDriverAgent wird mit deinem Apple-Team für die iPhones gebaut …",
      ready: (version) => `WebDriverAgent ${version} für die iPhones gebaut`,
      WDA_DOWNLOAD_FAILED:
        "Der Quellcode von WebDriverAgent ließ sich nicht von GitHub laden, deshalb lassen sich die Bildschirme der iPhones nicht lesen und nicht bedienen. Prüfe die Internetverbindung des Macs und versuche es dann erneut.",
      WDA_BUILD_FAILED:
        "Xcode konnte WebDriverAgent für die iPhones nicht bauen. Das Protokoll der Brücke auf diesem Mac nennt das Build-Protokoll; versuche es erneut, sobald die Ursache behoben ist.",
      WDA_SIGNING_FAILED:
        "Xcode konnte WebDriverAgent nicht mit deinem Team signieren. Vermutlich fehlt diesem Mac ein Apple-Development-Zertifikat mit seinem privaten Schlüssel: Lege es unter Xcode › Settings › Accounts › Manage Certificates an oder repariere es. Prüfe auch, ob dein Team das iPhone registrieren kann, dann versuche es erneut.",
      WDA_KEYCHAIN_LOCKED:
        "Das Signieren braucht den Schlüsselbund „Anmeldung“ des Macs. Starte die Brücke von deinem angemeldeten Desktop aus (über ihren Autostart), nicht per SSH, und erlaube codesign, deinen Signierschlüssel zu nutzen: Führe diesen Befehl einmal im Terminal auf diesem Mac aus (er fragt nach deinem Anmeldepasswort), dann versuche es erneut.",
      WDA_FAILED:
        "WebDriverAgent ließ sich nicht für die iPhones bauen. Das Protokoll der Brücke auf diesem Mac nennt die Ursache; versuche es erneut, sobald sie behoben ist.",
      keychainCommand: "Der Befehl für das Terminal auf dem Mac",
      XCODE_NO_ACCOUNT:
        "Xcode hat kein Konto zum Signieren gefunden. Melde dich unter Xcode › Settings › Accounts bei deinem bezahlten Apple-Entwicklerteam an, dann versuche es erneut.",
      retry: "Erneut versuchen",
      retryNamed: (name) => `WebDriverAgent für iPhones auf ${name} erneut bauen`,
    },
    // Die echten iPhones eines Macs (`ios-device`-Fähigkeit und `iphones`).
    iphones: {
      ready: (team) => `iPhones: bereit (Team ${team})`,
      building: "iPhones: Der UI-Treiber wird gebaut …",
      driverFailed: "iPhones: Der UI-Treiber ließ sich nicht bauen",
      unavailable: "iPhones: nicht bereit",
      offline: "iPhones: Der Mac ist offline",
      problems: {
        XCODE_MISSING:
          "Installiere Xcode aus dem App Store, um iPhones zu nutzen. Die Command Line Tools reichen nicht.",
        XCODE_LICENSE: "Öffne Xcode einmal und akzeptiere seine Lizenz.",
        XCODE_FIRST_LAUNCH:
          "Öffne Xcode einmal, damit es die Installation seiner Komponenten abschließen kann.",
        DEVICECTL_FAILED:
          "Die Geräte-Tools von Xcode antworten nicht. Starte die Brücke neu.",
        XCODE_NO_ACCOUNT:
          "Melde dich in Xcode mit deinem Apple-Entwicklerkonto an (Xcode › Settings › Accounts).",
        TEAM_NOT_SET: "Wähle dein Apple-Entwicklerteam.",
        TEAM_FREE:
          "Mit einer kostenlosen Apple-ID lässt sich der UI-Treiber nicht signieren. Melde dich in Xcode mit einem bezahlten Apple-Entwicklerkonto an und wähle sein Team.",
        TEAM_UNKNOWN: (id) =>
          `Xcode auf diesem Computer führt das Team ${id} nicht mehr. Melde dich unter Xcode › Settings › Accounts dafür an, oder wähle ein anderes Team.`,
      },
      team: "Apple-Team",
      teamHint:
        "Signiert AgentPiers UI-Treiber (WebDriverAgent) für die iPhones an diesem Mac. Angeboten werden nur die bezahlten Teams, die Xcode hier führt.",
      teamNone: "Keins",
      teamOption: (name, id) => `${name} (${id})`,
      teamUnlisted: (id) => `${id} (von Xcode nicht geführt)`,
      label: (name) => `iPhones an ${name}`,
      empty:
        "Kein iPhone gefunden. Schließe eines per Kabel an diesen Mac an und entsperre es.",
      nothingToAdd:
        "Gerade lässt sich kein iPhone hinzufügen. Schließe eines per Kabel an einen gekoppelten Mac an, vertraue dem Mac darauf, schalte den Entwicklermodus ein und wähle im Eintrag des Macs dein Apple-Team.",
      add: "iPhone hinzufügen …",
      addNamed: (name) => `${name} hinzufügen …`,
      added: (name) => `Hinzugefügt als ${name}`,
      ios: (version) => `iOS ${version}`,
      transports: { usb: "USB", network: "Netzwerk" },
      states: {
        ready: "Bereit",
        unpaired: "Nicht vertraut",
        "developer-mode-off": "Entwicklermodus aus",
        preparing: "Wird vorbereitet",
        "os-too-old": "iOS zu alt",
        disconnected: "Nicht verbunden",
      },
      steps: {
        unpaired: "Entsperre das iPhone und tippe auf dem iPhone auf „Vertrauen“.",
        "developer-mode-off":
          "Schalte auf dem iPhone Einstellungen › Datenschutz & Sicherheit › Entwicklermodus ein und starte es dann neu.",
        preparing: "Das iPhone wird für die Entwicklung vorbereitet …",
        "os-too-old": "Braucht iOS 17 oder neuer.",
        disconnected:
          "Nicht verbunden. Schließe es per Kabel an diesen Mac an und entsperre es.",
      },
      noTeamSelect:
        "Gerade bietet kein Mac ein Apple-Team an. Kopple einen Mac mit Xcode, melde dich dort bei deinem bezahlten Apple-Entwicklerkonto an (Xcode › Settings › Accounts) und lass ihn online.",
      noFound:
        "Gerade bietet kein gekoppelter Mac iPhones an. Kopple einen Mac mit Xcode, lass ihn online und schließe das iPhone per Kabel an.",
      retryWaits:
        "Es wurde nichts gebaut: Der Mac baut den UI-Treiber nur für ein iPhone, das bereit und per Kabel mit ihm verbunden ist. Schließe eines an, entsperre es und versuche es dann erneut.",
      needsSigning:
        "Dieser Mac kann noch nicht für iPhones signieren. Seine iPhone-Zeile oben sagt, was zu tun ist.",
    },
    // Die iOS-Simulatoren eines Macs (die Fähigkeit `ios-simulator` seines Hellos).
    ios: {
      ready: (xcode, runtimes) => `iOS-Simulatoren: bereit (Xcode ${xcode}, ${runtimes})`,
      unavailable: "iOS-Simulatoren: nicht verfügbar",
      offline: "iOS-Simulatoren: Der Mac ist offline",
      problems: {
        XCODE_MISSING:
          "Installiere Xcode aus dem App Store. Die Command Line Tools reichen nicht.",
        XCODE_LICENSE: "Öffne Xcode einmal und akzeptiere seine Lizenz.",
        XCODE_FIRST_LAUNCH:
          "Öffne Xcode einmal, damit es seine Komponenten fertig installieren kann.",
        NO_RUNTIME:
          "Installiere eine iOS-Simulator-Laufzeit unter Xcode › Settings › Components.",
        SIMCTL_FAILED:
          "Die Simulator-Tools von Xcode haben nicht geantwortet. Starte die Brücke neu.",
        IOS_SETUP_FAILED:
          "Die Simulator-Tools von Xcode haben nicht geantwortet. Starte die Brücke neu.",
      },
      wda: {
        absent:
          "WebDriverAgent, das die Bildschirme der Simulatoren liest und bedient, wird bei der ersten Nutzung von GitHub geladen.",
        downloading: "WebDriverAgent wird von GitHub geladen …",
        ready: (version) => `WebDriverAgent ${version} bereit`,
        WDA_DOWNLOAD_FAILED:
          "WebDriverAgent ließ sich nicht von GitHub laden, deshalb zeigen die Bildschirme der Simulatoren nur Screenshots und nehmen keine Berührungen und keine Eingaben an. Prüfe die Internetverbindung des Macs und versuche es dann erneut.",
        WDA_FAILED:
          "WebDriverAgent ist auf einem Simulator nicht gestartet. Es wird bei der nächsten Nutzung erneut versucht; scheitert es weiter, sieh dir das Protokoll der Brücke auf diesem Mac an.",
        retry: "Erneut versuchen",
        retryNamed: (name) => `WebDriverAgent auf ${name} erneut laden`,
      },
      apps: "Simulator-Apps",
      appsNamed: (name) => `Simulator-Apps auf ${name}`,
      appsHint:
        "Erlaubt Agenten und Sessions, Apps zu installieren und Dateien auf diese Simulatoren zu kopieren. Eine App auf einem Simulator läuft unter deinem Benutzer auf diesem Mac.",
      limits: (created, maxCreated, running, maxRunning) =>
        `${created} von ${maxCreated} Simulatoren von AgentPier angelegt, ${running} von ${maxRunning} laufen auf diesem Mac`,
      create: "Neuer Simulator …",
      createNamed: (name) => `Neuer Simulator auf ${name} …`,
    },
    simulators: {
      label: (name) => `iOS-Simulatoren auf ${name}`,
      empty:
        "Kein Simulator gefunden. Lege einen mit „Neuer Simulator“ an, oder in Xcode.",
      emptyXcode: "Kein Simulator gefunden. Lege einen in Xcode auf diesem Mac an.",
      nothingToAdd:
        "Gerade lässt sich kein Simulator hinzufügen. Kopple einen Mac mit Xcode, oder lege einen Simulator mit „Neuer Simulator“ an.",
      add: "Simulator hinzufügen …",
      addNamed: (name) => `${name} hinzufügen …`,
      added: (name) => `Hinzugefügt als ${name}`,
      created: "Von AgentPier angelegt",
      states: {
        booted: "Gestartet",
        shutdown: "Heruntergefahren",
        booting: "Startet",
        "shutting-down": "Fährt herunter",
      },
      unavailable:
        "Seine iOS-Laufzeit ist auf dem Mac nicht mehr installiert, deshalb lässt er sich nicht hinzufügen. Installiere sie erneut unter Xcode › Settings › Components.",
    },
    kit: {
      downloading:
        "AgentPier lädt den scrcpy-Server für Telefone von GitHub herunter (Apache License 2.0).",
    },
    found: {
      label: (name) => `Telefone an ${name}`,
      empty:
        "Kein Telefon gefunden. Schließe eines mit eingeschaltetem USB-Debugging an oder verbinde eines über kabelloses Debugging (agentpier-device-bridge adb connect).",
      offlineEmpty: "Die Telefone erscheinen, sobald der Computer verbunden ist.",
      add: "Telefon hinzufügen …",
      addNamed: (name) => `${name} hinzufügen …`,
      added: (name) => `Hinzugefügt als ${name}`,
      android: (version) => `Android ${version}`,
      transports: { usb: "USB", wifi: "WLAN" },
      reasons: {
        unauthorized:
          "Erlaube USB-Debugging auf dem Telefon: Entsperre es und bestätige die Abfrage für diesen Computer.",
        offline:
          "adb meldet das Telefon als offline. Stecke es aus und wieder ein, oder schalte USB-Debugging aus und wieder ein.",
        unidentified:
          "Das Telefon meldet keine brauchbare Seriennummer und kann deshalb nicht hinzugefügt werden.",
        ambiguous:
          "Ein anderes Telefon an diesem Computer meldet dieselbe Seriennummer, deshalb kann AgentPier die beiden nicht unterscheiden. Schließe nur eines davon an.",
      },
    },
  },
  pairDialog: {
    title: "Computer koppeln",
    intro:
      "Kopple den Computer, an dem dein Android-Telefon angeschlossen ist (macOS oder Linux). Die Brücke läuft dort unter deinem Benutzer und braucht keine Administratorrechte.",
    step1: "1. Führe auf diesem Computer im Terminal diesen Befehl aus:",
    step2:
      "2. Er installiert die Brücke, koppelt sie mit diesem Code und startet sie von selbst, auch nach jeder Anmeldung.",
    address: "Adresse, die der Computer nutzt",
    via: {
      tailscale: "Tailscale",
      network: "LAN (unverschlüsseltes HTTP)",
      local: "Dieser Computer",
    },
    plainHttp:
      "Diese Adresse ist nicht verschlüsselt: Das Token der Brücke geht unverschlüsselt durch dein lokales Netzwerk. Nutze sie nur in einem Netzwerk, dem du vertraust, oder erreiche AgentPier über Tailscale.",
    terms: (version) =>
      `Die Brücke darf Googles Android SDK Platform-Tools ${version} (adb) auf diesem Computer herunterladen. Ich akzeptiere Googles Bedingungen:`,
    termsOff: (version) =>
      `Ohne das nutzt die Brücke ein adb ${version}, das schon auf diesem Computer liegt, oder bietet keine Telefone an.`,
    commandLabel: "Befehl zum Koppeln",
    copied: "Befehl kopieren",
    steps: "Schritt für Schritt",
    stepsHint:
      "Um das Skript vor dem Ausführen zu lesen: Lade es herunter, führe es aus (es installiert nur) und kopple dann.",
    expires: (clock) => `Der Code gilt noch ${clock}.`,
    states: {
      waiting: "Wartet auf den Computer …",
      paired: (name) => `Gekoppelt: ${name}. Wartet, bis er sich verbindet …`,
      connected: (name) =>
        `Verbunden: ${name}. Seine Telefone erscheinen unter Computer.`,
      expired: "Dieser Code ist abgelaufen. Erzeuge einen neuen.",
    },
    making: "Code zum Koppeln wird erzeugt …",
    again: "Neuen Code erzeugen",
    done: "Fertig",
  },
  addPhoneDialog: {
    title: (name) => `Telefon „${name}“ hinzufügen?`,
    warning:
      "Agenten und Sessions, denen du dieses Telefon gibst, erreichen alles darauf: alle Apps, alle Dateien und eine Shell. Füge nur ein Telefon hinzu, das du mit ihnen teilen willst.",
    name: "Name",
    hint: "1 bis 40 Zeichen. Gib das Telefon danach unter seinem Zugriff an Agenten oder in den Android-Geräten einer Session.",
    useOnly:
      "Ein Telefon wird von AgentPier nie zurückgesetzt oder gelöscht: Agenten und Sessions dürfen es nur benutzen.",
    submit: "Agenten und Sessions anbieten",
  },
  addIphoneDialog: {
    title: (name) => `iPhone „${name}“ hinzufügen?`,
    warning:
      "Agenten und Sessions, denen du dieses iPhone gibst, können jede App darauf öffnen und bedienen, die Dateien von Apps lesen und schreiben, die du für die Entwicklung gebaut hast, und Apps installieren, die dafür signiert sind. AgentPier löscht dieses iPhone nie und entfernt keine deiner Apps. Lass es entsperrt, solange Agenten arbeiten: Ein gesperrtes iPhone kannst nur du entsperren.",
    name: "Name",
    hint: "1 bis 40 Zeichen. Gib das iPhone danach unter seinem Zugriff an Agenten und einer Session in deren Geräten.",
    useOnly:
      "Ein iPhone ist nur zur Nutzung da: Agenten und Sessions dürfen es benutzen, und es wird von AgentPier nie zurückgesetzt oder gelöscht.",
    submit: "Agenten und Sessions anbieten",
  },
  addSimulatorDialog: {
    title: (name) => `Simulator „${name}“ hinzufügen?`,
    warning:
      "Agenten und Sessions, denen du diesen Simulator gibst, erreichen alle seine Apps und Dateien. AgentPier setzt einen Simulator, den es nicht angelegt hat, nie zurück und löscht ihn nie.",
    created:
      "AgentPier hat diesen Simulator früher auf diesem Mac angelegt, deshalb gehört er wieder AgentPier: Er lässt sich hier zurücksetzen und löschen.",
    name: "Name",
    hint: "1 bis 40 Zeichen. Gib den Simulator danach unter seinem Zugriff an Agenten und einer Session in deren Geräten.",
    submit: "Agenten und Sessions anbieten",
  },
  createSimulatorDialog: {
    title: "Neuer Simulator",
    computer: "Mac",
    on: (name) => `Auf ${name}`,
    gone: (name) =>
      `${name} kann keinen neuen Simulator mehr anlegen: Er ist offline gegangen, hat sein Limit erreicht, oder seine iOS-Simulatoren funktionieren nicht mehr. Schließe diesen Dialog und wähle einen anderen Mac.`,
    name: "Name",
    placeholder: "Test-iPhone",
    nameHint:
      "1 bis 40 Zeichen. Der Simulator wird in der eigenen Simulatorliste des Macs angelegt und erscheint dort deshalb auch in Simulator.app und Xcode.",
    deviceType: "Gerätetyp",
    runtime: "iOS-Version",
    nothing:
      "Gerade kann kein gekoppelter Mac einen Simulator anlegen. Kopple einen Mac mit Xcode, oder lösche einen Simulator, den AgentPier auf einem Mac an seinem Limit angelegt hat.",
    submit: "Simulator anlegen",
  },
  // Ein Limit der Simulatoren eines Macs (DEVICE_LIMIT_* mit `place`).
  simulatorLimits: {
    DEVICE_LIMIT_TOTAL: (max) =>
      `Dieser Mac hat schon ${max} Simulatoren, die AgentPier angelegt hat, mehr nimmt er nicht. Lösche zuerst einen davon.`,
    DEVICE_LIMIT_RUNNING: (max) =>
      `Auf diesem Mac laufen schon ${max} Simulatoren, mehr gleichzeitig gehen nicht. Fahre zuerst einen davon herunter.`,
  },
  codes: {
    DEVICE_NOT_FOUND: "Dieses Gerät gibt es nicht mehr.",
    DEVICE_NAME_INVALID: "Gib einen Namen mit 1 bis 40 Zeichen ein.",
    DEVICE_NAME_TAKEN: "Ein anderes Gerät hat diesen Namen schon. Wähle einen anderen.",
    DEVICE_BRIDGE_OFFLINE: "Der Computer ist gerade nicht mit AgentPier verbunden.",
    DEVICE_BRIDGE_UP_TO_DATE: "Dieser Computer hat schon die aktuelle Version.",
    DEVICE_BRIDGE_UPDATE_FAILED:
      "Diese Version ist auf diesem Computer gescheitert und wurde zurückgenommen. Versuche sie nur erneut, wenn du weißt, warum sie scheiterte.",
    DEVICE_BRIDGE_UPDATE_REFUSED:
      "Der Computer hat die Aktualisierung abgelehnt und behält seine Version.",
    DEVICE_BRIDGE_UPDATE_IN_USE:
      "Ein Telefon dieses Computers wird gerade benutzt. Er aktualisiert sich, sobald es frei ist.",
    DEVICE_BRIDGE_UPDATE_PROBATION:
      "Der Computer erprobt noch seine letzte Aktualisierung. Er aktualisiert sich in einer Minute erneut.",
    DEVICE_BRIDGE_NOT_BUILT:
      "Dieses AgentPier hat keinen Build der Gerätebrücke zum Anbieten. Baue AgentPier neu und versuche es dann noch einmal.",
    DEVICE_BRIDGE_UPDATE_UNSUPPORTED:
      "Auf diesem Computer läuft ein Entwicklungs-Build der Brücke, der sich nicht selbst aktualisiert.",
    DEVICE_BRIDGE_NOT_FOUND: "Dieser Computer ist nicht mehr gekoppelt.",
    DEVICE_BRIDGE_NAME_INVALID: "Gib einen Namen mit 1 bis 64 Zeichen ein.",
    DEVICE_BRIDGE_SIMULATOR_APPS_INVALID: "Gib an, ob Simulator-Apps an oder aus sind.",
    DEVICE_BRIDGE_CONFIG_FAILED:
      "Die Brücke auf diesem Mac konnte ihre Einstellungen nicht lesen. Starte sie dort mit agentpier-device-bridge start neu.",
    DEVICE_BRIDGE_FAILED:
      "Die Brücke auf diesem Mac konnte diese Einstellung nicht übernehmen. Versuche es noch einmal oder starte sie dort mit agentpier-device-bridge start neu.",
    DEVICE_BRIDGE_TEAM_UNKNOWN:
      "Xcode auf diesem Mac führt dieses Team nicht als bezahltes Apple-Entwicklerteam. Melde dich in Xcode › Settings › Accounts beim Team an und wähle es erneut.",
    DEVICE_BRIDGE_UPDATE_OFF:
      "Automatische Aktualisierungen sind auf diesem Computer aus. Aktualisiere ihn mit „Jetzt aktualisieren“.",
    DEVICE_BRIDGE_UPDATE_FAILED_BEFORE:
      "Diese Version ist auf diesem Computer schon einmal gescheitert und wurde deshalb nicht erneut versucht.",
    DEVICE_BRIDGE_UPDATE_BUSY:
      "Der Computer aktualisiert sich bereits. Warte einen Moment.",
    DEVICE_BRIDGE_UPDATE_CURRENT: "Dieser Computer hat schon die aktuelle Version.",
    DEVICE_BRIDGE_UPDATE_DEVELOPMENT:
      "Dieser Computer führt eine Entwicklungsversion der Brücke aus, die sich nicht selbst aktualisiert.",
    DEVICE_BRIDGE_UPDATE_DOWNLOAD:
      "Der Computer konnte die neue Version nicht von AgentPier herunterladen. Er versucht es später wieder; prüfe seine Verbindung.",
    DEVICE_BRIDGE_UPDATE_HASH_INVALID:
      "Die Anfrage zur Aktualisierung war fehlerhaft, deshalb behält der Computer seine Version.",
    DEVICE_BRIDGE_UPDATE_HASH_MISMATCH:
      "Die heruntergeladene Version passte nicht zu ihrer Prüfsumme und wurde verworfen. Sie wird später erneut versucht.",
    DEVICE_BRIDGE_UPDATE_INVALID:
      "Die Anfrage zur Aktualisierung war fehlerhaft, deshalb behält der Computer seine Version.",
    DEVICE_BRIDGE_UPDATE_URL:
      "Die Anfrage zur Aktualisierung nannte eine Adresse, die der Computer nicht annimmt, deshalb behält er seine Version.",
    DEVICE_BRIDGE_UPDATE_SWAP:
      "Der Computer konnte die neue Version nicht einsetzen (volle Festplatte oder fehlende Rechte) und behält seine Version.",
    DEVICE_BRIDGE_UPDATE_TOO_LARGE:
      "Die neue Version war größer, als die Brücke annimmt, deshalb behält der Computer seine Version.",
    DEVICE_BRIDGE_TIMEOUT:
      "Der Computer hat nicht rechtzeitig geantwortet. Versuche es gleich noch einmal.",
    DEVICE_BRIDGE_UPDATE_NODE_INVALID:
      "AgentPier hat eine Node.js-Version genannt, die die Brücke nicht annimmt, deshalb behält der Computer sein Node.js.",
    DEVICE_BRIDGE_UPDATE_NODE_DOWNLOAD:
      "Der Computer konnte Node.js nicht von nodejs.org herunterladen. Prüfe seine Verbindung (oder seinen Proxy); er behält sein Node.js bis zur nächsten Version.",
    DEVICE_BRIDGE_UPDATE_NODE_TOO_LARGE:
      "Der Node.js-Download war größer, als die Brücke annimmt, deshalb behält der Computer sein Node.js.",
    DEVICE_BRIDGE_UPDATE_NODE_HASH_MISMATCH:
      "Das heruntergeladene Node.js passte nicht zu seiner Prüfsumme und wurde verworfen. Der Computer behält sein Node.js.",
    DEVICE_BRIDGE_UPDATE_NODE_UNPACK:
      "Der Computer konnte Node.js nicht entpacken (volle Festplatte oder fehlende Rechte) und behält sein Node.js.",
    DEVICE_BRIDGE_UPDATE_NODE_BROKEN:
      "Das neue Node.js läuft auf diesem Computer nicht (sein System ist vielleicht zu alt dafür), deshalb behält der Computer sein Node.js.",
    DEVICE_BRIDGE_OUTDATED:
      "Auf dem Computer läuft eine alte Version der Gerätebrücke, mit der dieses AgentPier nicht mehr arbeitet. Aktualisiere die Brücke auf diesem Computer.",
    DEVICE_BRIDGE_ADB_UNAVAILABLE:
      "Auf dem Computer, an dem dieses Telefon hängt, kann adb nicht laufen. Der Eintrag dieses Computers nennt den Grund.",
    DEVICE_PHONE_UNAUTHORIZED:
      "Das Telefon hat USB-Debugging für diesen Computer noch nicht erlaubt. Entsperre das Telefon und bestätige die Abfrage.",
    DEVICE_PHONE_DISCONNECTED:
      "Der Computer sieht dieses Telefon gerade nicht. Prüfe das Kabel oder das kabellose Debugging des Telefons.",
    DEVICE_BRIDGE_PHONE_NOT_FOUND:
      "Der Computer sieht dieses Telefon gerade nicht, oder das Telefon hat USB-Debugging noch nicht erlaubt. Schließe es an, bestätige die Abfrage auf dem Telefon und versuche es dann noch einmal.",
    DEVICE_BRIDGE_KIT_FAILED:
      "AgentPier konnte den scrcpy-Server für Telefone nicht herunterladen. Telefone zeigen deshalb Bilder statt Video und nehmen nur einfache Buchstaben an. AgentPier versucht es beim nächsten Koppeln oder Neustart wieder.",
    DEVICE_LOCKED:
      "Das Telefon ist gesperrt, deshalb wurde nichts getippt, gewischt oder eingegeben. Entsperre es und versuche es dann noch einmal.",
    DEVICE_SIMULATOR_FAILED:
      "Das Simulator-Tool des Macs (simctl) hat einen Fehler gemeldet. Versuche es noch einmal; wenn es weiter fehlschlägt, sieh dir den Simulator in Xcode auf diesem Mac an.",
    DEVICE_BRIDGE_SIMULATOR_APPS_OFF:
      "Apps zu installieren und Dateien auf die Simulatoren dieses Macs zu kopieren ist ausgeschaltet. Schalte unter Geräte › Computer die Simulator-Apps für diesen Mac ein.",
    DEVICE_SIMULATOR_NOT_OWNED:
      "AgentPier hat diesen Simulator nicht angelegt, deshalb löscht oder leert AgentPier ihn nie.",
    DEVICE_SIMULATOR_MISSING:
      "Diesen Simulator gibt es auf seinem Mac nicht mehr. Er wurde wahrscheinlich in Xcode gelöscht.",
    DEVICE_SIMULATOR_RUNTIME_MISSING:
      "Die iOS-Version, auf der dieser Simulator läuft, ist auf seinem Mac nicht mehr installiert. Installiere sie in Xcode › Settings › Components erneut.",
    DEVICE_APP_INVALID:
      "Das ist keine App, die der Simulator installieren kann. Nimm einen .app-Ordner, eine .zip mit genau einer .app darin oder eine für den Simulator gebaute .ipa.",
    DEVICE_APP_WRONG_PLATFORM:
      "Diese App wurde für iPhones gebaut, nicht für den Simulator. Baue sie für den iOS-Simulator und installiere diesen Build.",
    DEVICE_APP_NOT_INSTALLED: "Diese App ist auf dem Gerät nicht installiert.",
    DEVICE_CONTAINER_PATH_INVALID:
      "Dieser Pfad liegt nicht im Datencontainer der App, führt über einen Link oder nennt dort keine Datei.",
    DEVICE_FOLDER_TOO_MANY_FILES:
      "Dieser Ordner hat mehr Dateien, als eine Übertragung aufnimmt.",
    DEVICE_KEY_NOT_SUPPORTED:
      "Ein iOS-Simulator hat diese Taste nicht. Er hat Home, Ein/Aus, Eingabe, Tab und Löschen; für Zurück vom linken Rand wischen.",
    DEVICE_COMPUTER_REQUIRED:
      "Wähle den Mac, auf dem der Simulator angelegt wird: Mehrere gekoppelte Macs können iOS-Simulatoren ausführen, oder der genannte ist nicht gekoppelt.",
    DEVICE_SIMULATOR_DRIVER_NOT_READY:
      "Der Mac richtet WebDriverAgent noch ein, das den Bildschirm des Simulators liest und bedient. Versuche es gleich noch einmal; sein Eintrag unter Computer sagt, ob es fehlgeschlagen ist.",
    DEVICE_SIMULATOR_DRIVER_IN_USE:
      "Auf diesem Simulator läuft schon ein anderer WebDriverAgent, zum Beispiel dein Appium. Beende ihn oder nimm einen anderen Simulator.",
    DEVICE_SIMULATOR_DRIVER_FAILED:
      "WebDriverAgent auf dem Mac konnte das auf dem Bildschirm des Simulators nicht ausführen. Sieh dir den Bildschirm an und versuche es erneut.",
    DEVICE_BRIDGE_IOS_UNAVAILABLE:
      "Dieser Mac kann gerade keine iOS-Simulatoren ausführen. Sein Eintrag unter Computer sagt, warum.",
    DEVICE_BRIDGE_VERB_REFUSED:
      "Der Computer hat diese Anfrage abgelehnt, weil ein Wert darin nicht erlaubt ist. Prüfe Name, Pfad oder Adresse und versuche es erneut.",
    DEVICE_BRIDGE_BUSY:
      "Der Computer ist mit einer anderen Installation oder zu vielen offenen Anfragen beschäftigt. Versuche es gleich noch einmal.",
    DEVICE_BRIDGE_BLOB_MISSING:
      "Die Datei zum Installieren oder Kopieren ist nicht vollständig beim Computer angekommen. Versuche es erneut.",
    DEVICE_BRIDGE_DISK_FULL:
      "Auf dem Computer ist zu wenig Speicherplatz für diese App frei. Schaffe dort Platz und versuche es erneut.",
    DEVICE_PHONE_AMBIGUOUS:
      "Ein anderes Telefon an diesem Computer meldet dieselbe Seriennummer, deshalb kann AgentPier die beiden nicht unterscheiden. Schließe nur eines davon an.",
    DEVICE_BRIDGE_PHONE_UNIDENTIFIED:
      "Dieses Telefon meldet keine brauchbare Seriennummer, oder ein anderes Telefon am Computer meldet dieselbe. Es lässt sich deshalb nicht hinzufügen. Schließe nur eines dieser Telefone an oder nimm ein anderes.",
    DEVICE_BRIDGE_PHONE_ADDED: "Dieses Telefon ist schon als Gerät hinzugefügt.",
    DEVICE_BRIDGE_SIMULATOR_ADDED: "Dieser Simulator ist schon als Gerät hinzugefügt.",
    DEVICE_BRIDGE_SIMULATOR_NOT_FOUND:
      "Der Mac führt diesen Simulator gerade nicht. Vielleicht wurde er dort gelöscht; lade die Liste neu und versuche es noch einmal.",
    DEVICE_BRIDGE_IPHONE_NOT_FOUND:
      "Der Mac sieht dieses iPhone gerade nicht. Schließe es an, entsperre es und versuche es noch einmal.",
    DEVICE_BRIDGE_IPHONE_ADDED: "Dieses iPhone ist bereits als Gerät hinzugefügt.",
    DEVICE_BRIDGE_IPHONE_NOT_READY:
      "Dieses iPhone ist noch nicht bereit. Sein Eintrag unter Computer nennt den fehlenden Schritt.",
    DEVICE_BRIDGE_IPHONE_UNAVAILABLE:
      "Dieser Mac kann gerade keine iPhones bedienen. Sein Eintrag unter Computer sagt, warum.",
    DEVICE_IPHONE_DISCONNECTED:
      "Der Mac sieht dieses iPhone gerade nicht. Prüfe das Kabel oder ob das iPhone im Netzwerk des Macs ist.",
    DEVICE_IPHONE_UNPAIRED:
      "Dieses iPhone vertraut dem Mac nicht mehr. Entsperre das iPhone, schließe es an und tippe auf dem iPhone auf „Vertrauen“.",
    DEVICE_IPHONE_DEVELOPER_MODE_OFF:
      "Der Entwicklermodus ist auf diesem iPhone aus. Schalte ihn unter Einstellungen › Datenschutz & Sicherheit › Entwicklermodus ein und starte das iPhone neu.",
    DEVICE_IPHONE_NEEDS_SIGNING:
      "Der Mac hat kein bezahltes Apple-Entwicklerteam, um für dieses iPhone zu signieren. Wähle dein Team im Eintrag des Macs unter Computer.",
    DEVICE_IPHONE_PREPARING:
      "Der Mac bereitet dieses iPhone für die Entwicklung vor. Warte einen Moment und lass es entsperrt.",
    DEVICE_IPHONE_OS_TOO_OLD: "Dieses iPhone braucht iOS 17 oder neuer.",
    DEVICE_APP_NOT_SIGNED_FOR_DEVICE:
      "Diese App ist nicht für dieses iPhone signiert. Baue sie für iPhone (iphoneos) und signiere sie mit einem Development- oder Ad-hoc-Profil, das dieses iPhone enthält; AgentPier signiert keine Apps.",
    DEVICE_APP_CONTAINER_UNAVAILABLE:
      "Das iPhone öffnet nur die Dateien von Apps, die für die Entwicklung signiert sind, nicht die von App-Store-Apps.",
    DEVICE_IPHONE_DRIVER_NOT_READY:
      "Der Mac baut oder startet noch WebDriverAgent, das den Bildschirm des iPhones liest und bedient. Lass das iPhone entsperrt: Beim ersten Start fragt es eventuell, ob du dem Entwickler vertraust (Einstellungen › Allgemein › VPN und Geräteverwaltung), oder du musst Einstellungen › Entwickler › UI-Automatisierung aktivieren einschalten. Versuche es gleich noch einmal. Links zu Websites öffnen trotzdem in Safari.",
    DEVICE_IPHONE_DRIVER_IN_USE:
      "Auf diesem iPhone läuft ein anderer WebDriverAgent, zum Beispiel dein Appium oder Xcode-Tests. Beende ihn und versuche es dann erneut.",
    DEVICE_IPHONE_DRIVER_FAILED:
      "WebDriverAgent konnte das auf dem Bildschirm des iPhones nicht ausführen. Sieh dir den Bildschirm an und versuche es erneut.",
    DEVICE_IPHONE_SCREEN_NEEDS_USB:
      "Den Bildschirm des iPhones kann AgentPier nur lesen und bedienen, solange es per Kabel mit dem Mac verbunden ist. Apps, Dateien und Protokolle funktionieren auch über das Netzwerk.",
    DEVICE_IPHONE_FAILED:
      "Das Geräte-Tool von Xcode (devicectl) hat für dieses iPhone einen Fehler gemeldet. Versuche es noch einmal; wenn es weiter fehlschlägt, sieh dir das iPhone auf diesem Mac in Xcode › Window › Devices and Simulators an.",
    DEVICE_BRIDGE_UNPAIRED:
      "Der Computer, an dem dieses Telefon hing, wurde entkoppelt. Das Telefon ist hier deshalb kein Gerät mehr.",
    DEVICE_NOT_SUPPORTED:
      "Ein Telefon oder ein Simulator, den AgentPier nicht erstellt hat, kann hier nicht erstellt, zurückgesetzt oder gelöscht werden. Entferne das Gerät, um es zu vergessen; das Telefon oder der Simulator selbst bleibt, wie es ist.",
    DEVICE_LIMIT_TOTAL:
      "Das Limit der Geräte insgesamt ist erreicht. Lösche ein Gerät oder erhöhe das Limit.",
    DEVICE_LIMIT_RUNNING:
      "Das Limit gleichzeitig laufender Geräte ist erreicht, und jedes laufende Gerät wird gerade genutzt. Stoppe ein Gerät oder erhöhe das Limit.",
    DEVICE_UNAVAILABLE:
      "Android-Geräte sind gerade nicht verfügbar. Prüfe die Installation unter Geräte.",
    DEVICE_IMAGE_MISSING:
      "Das dafür nötige System-Image ist nicht installiert. Aktualisiere die Installation unter Geräte und versuche es dann erneut.",
    DEVICE_DISK_SPACE:
      "Für ein weiteres Gerät ist zu wenig Speicherplatz frei. Gib Speicherplatz frei oder lösche ein Gerät.",
    DEVICE_BUSY:
      "Das Gerät ist mit einem anderen Vorgang beschäftigt. Versuche es gleich noch einmal.",
    DEVICE_STOP_FAILED:
      "Das Gerät hat nicht gestoppt. Stoppe es erneut; bleibt es dabei, starte AgentPier neu, das beendet, was davon übrig ist.",
    DEVICE_ADB_FAILED:
      "AgentPier hat das Gerät über adb nicht erreicht. Stoppe das Gerät und starte es neu.",
    DEVICE_ADB_PORT_IN_USE:
      "Den adb-Port von AgentPier (47600 auf diesem Rechner) belegt ein anderes Programm, zum Beispiel ein zweites AgentPier. Beende es und starte das Gerät dann erneut.",
    DEVICE_ADB_TIMEOUT:
      "Das Gerät hat nicht rechtzeitig geantwortet. Stoppe das Gerät und starte es neu.",
    DEVICE_ADB_CANCELLED: "Der Aufruf an das Gerät wurde abgebrochen.",
    DEVICE_BOOT_TIMEOUT:
      "Das Gerät ist nicht innerhalb von 3 Minuten hochgefahren. Starte es erneut; schlägt es weiter fehl, setze es zurück.",
    DEVICE_EXITED:
      "Der Emulator wurde unerwartet beendet. Starte das Gerät erneut; schlägt es weiter fehl, setze es zurück.",
    DEVICE_PORTS_BUSY:
      "Die Ports von AgentPier für Geräte (47600 bis 47621 auf diesem Rechner) belegt ein anderes Programm. Beende es und starte das Gerät dann erneut.",
    DEVICE_START_FAILED:
      "Das Gerät ließ sich nicht starten. Starte es erneut; schlägt es weiter fehl, starte AgentPier neu.",
    DEVICE_START_CANCELLED: "Der Start wurde abgebrochen.",
    DEVICE_FORBIDDEN:
      "Dieses Gerät darf von hier aus nicht genutzt oder geändert werden.",
    DEVICE_HELD: "Du hältst dieses Gerät, deshalb kann es gerade nichts anderes nutzen.",
    DEVICE_NOT_RUNNING: "Das Gerät läuft nicht. Starte es zuerst.",
    DEVICE_NOT_HOLDER:
      "Du steuerst dieses Gerät gerade nicht. Übernimm es zuerst, um es zu bedienen.",
    DEVICE_LEASE_HELD:
      "Du steuerst dieses Gerät bereits in einem anderen Browser oder auf einem anderen deiner Geräte.",
    DEVICE_INPUT_DROPPED:
      "Das Gerät kam nicht hinterher, deshalb wurde diese Eingabe nicht gesendet. Versuche es gleich noch einmal.",
    DEVICE_CREATE_FORBIDDEN:
      "Diese Session darf keine Geräte anlegen. Erlaube es bei den Geräten der Session.",
    DEVICE_SESSION_INELIGIBLE:
      "Geräte bekommen nur deine eigenen laufenden Coding-Sessions, keine Anmelde-, Pipeline- oder importierten Sessions und keine Sessions des Agenten eines eingeschränkten Nutzers.",
    DEVICE_AGENT_INELIGIBLE:
      "Geräte bekommen nur deine eigenen Agenten, kein archivierter Agent, kein Agent eingeschränkter Nutzer und kein Agent mit eigenem Telegram-Bot für andere Personen.",
    DEVICE_RUN_FORBIDDEN:
      "Der Agent bekommt in diesem Lauf kein Gerät, weil er Inhalte verarbeitet, die nicht von dir stammen, oder weil die Herkunft des Laufs unbekannt ist.",
    DEVICE_OWNER_TURN_REQUIRED:
      "Ein Agent legt Geräte nur in einem Turn an, setzt sie nur dort zurück und löscht sie nur dort, den du mit einer eigenen Nachricht gestartet hast.",
    DEVICE_PULL_READONLY:
      "Dieser Lauf darf im Workspace des Agenten keine Dateien ändern, deshalb wurde keine Datei vom Gerät kopiert.",
    DEVICE_PASS_INVALID:
      "Ein Agent kann an ein Teammitglied nur Geräte weitergeben, die er selbst hat.",
    DEVICE_ASSIGNMENT_INVALID:
      "Diese Zuweisung ist nicht gültig. Vielleicht gibt es ein Gerät darin nicht mehr; lade neu und versuche es erneut.",
    DEVICE_INPUT_INVALID:
      "Beim Aufruf des Geräts fehlte eine Angabe oder sie hatte die falsche Form.",
    DEVICE_TEXT_UNSUPPORTED:
      "Dieser Text lässt sich nicht tippen: Er enthält Steuerzeichen außer Zeilenumbruch und Tabulator.",
    DEVICE_TEXT_COMPONENT_MISSING:
      "Text über einfaches ASCII hinaus (Umlaute, Akzente, Emoji, Zeilenumbrüche) braucht den scrcpy-Server, der noch nicht installiert ist. Aktualisiere die Android-Komponenten unter Geräte. Einfaches ASCII lässt sich solange tippen.",
    DEVICE_TEXT_TOO_LONG:
      "Dieser Text ist zu lang, um ihn auf einmal zu tippen. Sende ihn in Teilen. Auf einem Android-Gerät ohne den scrcpy-Server werden höchstens 2.000 Zeichen einfaches ASCII auf einmal getippt; aktualisiere die Android-Komponenten unter Geräte.",
    DEVICE_TEXT_UNCERTAIN:
      "Das Gerät hat den Text nicht bestätigt. Er kann ganz, teilweise oder gar nicht angekommen sein: Sieh auf den Bildschirm, bevor du ihn noch einmal sendest.",
    DEVICE_HELPER_FAILED:
      "Der Helfer auf dem Gerät (der scrcpy-Server) ist nicht gestartet oder hat sich beendet. Versuche es noch einmal; wenn es weiter fehlschlägt, stoppe das Gerät und starte es neu.",
    DEVICE_HELPER_TIMEOUT:
      "Der Helfer auf dem Gerät (der scrcpy-Server) hat nicht rechtzeitig geantwortet. Versuche es noch einmal.",
    DEVICE_ELEMENT_STALE:
      "Die Elementnummer stammt aus einer Übersicht des Bildschirms, die nicht mehr aktuell ist.",
    DEVICE_PATH_OUTSIDE:
      "Die Datei liegt außerhalb des Arbeitsordners der Session und wurde deshalb weder gelesen noch geschrieben.",
    DEVICE_PULL_SANDBOXED:
      "Eine Session in der Sandbox kann keine Dateien von einem Gerät in ihren Arbeitsordner kopieren, weil ihre Sandbox ihr dort vielleicht nur das Lesen erlaubt.",
    DEVICE_FILE_NOT_FOUND: "Unter diesem Pfad gibt es keine reguläre Datei.",
    DEVICE_FILE_TOO_LARGE:
      "Die Datei ist zu groß: Bis zu 200 MB gehen auf ein Gerät und bis zu 50 MB kommen von ihm.",
    DEVICE_TRANSFER_UNAVAILABLE:
      "AgentPier konnte die Dateiübertragung nicht vorbereiten, weil es in seinen Geräteordner nicht schreiben kann. Prüfe Besitzer und Rechte des Datenordners.",
    DEVICE_COMMAND_FAILED: "Das Gerät hat die Aktion abgelehnt.",
    DEVICE_SCREEN_UNAVAILABLE:
      "Das Gerät hat seinen Bildschirm nicht geliefert. Versuche es gleich noch einmal.",
    DEVICE_CALL_TIMEOUT:
      "Der Aufruf des Geräts hat zu lange gedauert und wurde beendet. Ein Gerät, das noch startete, fährt weiter hoch.",
    DEVICE_SOURCE:
      "Dieses Gerät wurde mit einer neueren AgentPier-Version angelegt und kann hier nicht laufen.",
    DEVICES_SETTINGS_INVALID:
      "Gib 1 bis 20 Geräte insgesamt und 1 bis 5 gleichzeitig laufende Geräte an.",
    DEVICES_TERMS_REQUIRED:
      "Akzeptiere Googles Bedingungen, um die Komponenten zu installieren.",
    DEVICES_PLATFORM_UNSUPPORTED:
      "Googles Android Emulator läuft nur auf macOS mit Apple Silicon und auf Linux x64, deshalb können auf diesem Rechner keine Android-Geräte laufen.",
    DEVICES_KVM_MISSING:
      "Dieser Rechner hat kein /dev/kvm. Der Emulator braucht Hardware-Virtualisierung: Schalte sie in der Firmware ein, oder die verschachtelte Virtualisierung, falls dies eine virtuelle Maschine ist.",
    DEVICES_KVM_DENIED:
      "AgentPier darf /dev/kvm nicht öffnen. Nimm das Linux-Konto, unter dem AgentPier läuft, in die Gruppe kvm auf (sudo usermod -aG kvm <Name>), melde dieses Konto neu an und starte AgentPier neu.",
    DEVICES_NOT_INSTALLED: "Die Android-Komponenten sind nicht installiert.",
    DEVICES_OPERATION_RUNNING:
      "Die Android-Komponenten werden gerade installiert, aktualisiert oder entfernt. Warte, bis das fertig ist.",
    DEVICES_IN_USE:
      "Ein Gerät startet, läuft oder stoppt gerade. Stoppe zuerst alle Geräte.",
    DEVICES_SHUTTING_DOWN:
      "AgentPier wird gerade beendet. Versuche es nach dem Start erneut.",
    DEVICES_DOWNLOAD_FAILED:
      "Der Download von Google ist fehlgeschlagen. Prüfe die Internetverbindung und versuche es erneut; der Download wird dort fortgesetzt, wo er stehen geblieben ist.",
    DEVICES_DOWNLOAD_STALLED:
      "Der Download von Google kam nicht mehr voran. Versuche es erneut; er wird dort fortgesetzt, wo er stehen geblieben ist.",
    DEVICES_DOWNLOAD_CANCELLED: "Die Installation wurde abgebrochen.",
    DEVICES_CHECKSUM_MISMATCH:
      "Eine geladene Datei passte nicht zu ihrer erwarteten Prüfsumme und wurde verworfen. Versuche es erneut.",
    DEVICES_ARCHIVE_INVALID:
      "Ein geladenes Archiv ließ sich nicht wie erwartet entpacken. Versuche es erneut.",
    DEVICES_DISK_SPACE:
      "Für die Android-Komponenten ist zu wenig Speicherplatz frei. Gib Speicherplatz frei und versuche es dann erneut.",
    DEVICES_SDK_UNUSABLE:
      "Der geladene Emulator startet auf diesem Rechner nicht. Unter Linux braucht er die Bibliotheken libX11 und libX11-xcb (Debian und Ubuntu: sudo apt-get install libx11-6 libx11-xcb1). Versuche es danach erneut.",
    DEVICES_INSTALL_FAILED:
      "Die Installation oder das Entfernen ist fehlgeschlagen. Versuche es erneut; schlägt es weiter fehl, prüfe den freien Speicherplatz und das Server-Protokoll.",
    DEVICES_INTERRUPTED:
      "AgentPier wurde während der Installation beendet. Versuche es erneut; der Download wird dort fortgesetzt, wo er stehen geblieben ist.",
  },
  sdkMissingLibraries: (libraries) =>
    `Der geladene Emulator startet auf diesem Rechner nicht, weil diese Systembibliotheken fehlen: ${libraries}. Installiere die Pakete, die sie enthalten (unter Debian und Ubuntu enthält libx11-6 die libX11.so.6 und libx11-xcb1 die libX11-xcb.so.1), und versuche es dann erneut.`,
  unknownCode: (code) => `Etwas ist schiefgegangen (${code}).`,
  iphoneDriverStarting:
    "Der Mac startet WebDriverAgent, das den Bildschirm des iPhones liest und bedient. Beim ersten Start (und nach einer Neuinstallation) fragt das iPhone eventuell nach seinem Code, um die UI-Automatisierung zu erlauben: Gib ihn auf dem iPhone ein. Versuche es dann gleich noch einmal.",
  // Die Android-Geräte einer Coding-Session: der Dialog der Session und die Auswahl
  // im Dialog für eine neue Session.
  access: {
    title: "Android-Geräte",
    summary: "Wähle die Android-Geräte, die diese Session nutzen darf.",
    hint: "Die Session bedient ein zugewiesenes Gerät mit ihren Geräte-Tools: Sie startet und stoppt es, sieht und tippt auf seinen Bildschirm, installiert Apps und führt Befehle darauf aus. Ein Gerät erreicht das Netzwerk und die lokalen Dienste dieses Rechners; ein Gerät zuzuweisen ist deshalb ein Vertrauensschritt wie eine Shell zuzuweisen.",
    scope:
      "Zuweisungen bleiben, solange es die Session gibt, auch über einen Stopp und ein Neuladen. Ein Gerät, das die Session angelegt hat, gehört ihr: Sie darf es immer nutzen, zurücksetzen und löschen.",
    grantType: "Android-Gerät",
    listLabel: "Android-Geräte",
    empty: "Noch keine Geräte. Lege eines unter Geräte an.",
    busy: "Wird gespeichert …",
    saved: "Gespeichert.",
    own: "von dieser Session angelegt",
    phone: "echtes Telefon, nur zur Nutzung",
    simulator: "von AgentPier gefundener Simulator, nur zur Nutzung",
    permissions: "Berechtigungen",
    manage: (name) => `„${name}“ zurücksetzen und löschen`,
    create: "Geräte anlegen",
    createSub:
      "Geräte, die die Session anlegt, gehören ihr und zählen zum Limit der Geräte insgesamt.",
    tools: {
      ready: "Hat die Geräte-Tools",
      missing:
        "Diese Session läuft ohne AgentPier-Tools. Die Zuweisung ist gespeichert, aber die Session bekommt die Geräte-Tools erst nach einem Neuladen mit AgentPier-Tools; eine ohne sie gestartete Session braucht eine neue Session.",
    },
    launch: {
      hint: "Die Session darf die hinzugefügten Geräte mit ihren Geräte-Tools bedienen. Später änderst du das in der Session unter Android-Geräte.",
      summary: (count) => `${count} ${count === 1 ? "Android-Gerät" : "Android-Geräte"}`,
      summaryCreate: "darf Geräte anlegen",
      toolsOff:
        "Ohne AgentPier-Tools bekommt die Session keine Geräte-Tools. Schalte oben die AgentPier-Tools ein.",
    },
  },
  // Die Android-Geräte eines Agenten: die Gruppe im Tab Zugriffe des Agenten.
  agent: {
    hint: "Der Agent bedient ein zugewiesenes Gerät mit seinem Tool agentpier_device: Er startet und stoppt es, sieht und tippt auf seinen Bildschirm, installiert Apps und führt Befehle darauf aus. Ein Gerät erreicht das Netzwerk und die lokalen Dienste dieses Rechners; ein Gerät zuzuweisen ist deshalb ein Vertrauensschritt wie eine Shell zuzuweisen.",
    allowed: (count) => `Für diesen Agenten erlaubt · ${count}`,
    own: "von diesem Agenten angelegt",
    createSub:
      "Geräte, die der Agent anlegt, gehören ihm und zählen zum Limit der Geräte insgesamt.",
    runs: "Der Agent nutzt seine Geräte in jedem Lauf, auch in Routinen und Hooks. Geräte anlegen, zurücksetzen und löschen kann er nur in einem Turn, den du mit einer eigenen Nachricht gestartet hast. Ein Lauf mit Inhalten anderer Personen, etwa einer weitergeleiteten Nachricht, bekommt kein Gerät.",
    member:
      "Sein leitender Agent kann diesem Mitglied außerdem ein Gerät für eine Aufgabe weitergeben. Das Mitglied nutzt dieses Gerät, solange es an der Aufgabe arbeitet, und setzt es nie zurück und löscht es nie.",
    passed: "Für eine Aufgabe weitergegeben",
    passedSub:
      "Vom leitenden Agenten für eine Aufgabe weitergegeben, die gerade offen ist. Nur nutzen.",
    kept: "Deine Zuweisung bleibt gespeichert und zählt wieder, sobald das nicht mehr zutrifft.",
    manage: "Android-Geräte verwalten",
    saveLabel: "Geräte speichern",
  },
  // Die Freigaben der Agenten auf der Seite Geräte: der Zugriff jedes Geräts und
  // „Agenten dürfen Geräte anlegen“. Dieselben Freigaben wie im Tab Zugriffe eines
  // Agenten.
  grants: {
    createGroup: "Agenten dürfen Geräte anlegen",
    createHint:
      "Ein Agent, den du hier hinzufügst, darf mit seinem Tool agentpier_device eigene Android-Geräte anlegen. Derselbe Schalter ist Geräte anlegen im Tab Zugriffe des Agenten.",
    createSub:
      "Ein Gerät, das ein Agent anlegt, gehört ihm: Er darf es nutzen, zurücksetzen und löschen. Es zählt zum Limit der Geräte insgesamt. Geräte anlegen kann ein Agent nur in einem Turn, den du mit einer eigenen Nachricht gestartet hast.",
    agentCount: (count) => `${count} ${count === 1 ? "Agent" : "Agenten"}`,
    agentType: "Agent",
    agentList: "Agenten",
    noAgents:
      "Noch kann kein Agent Geräte bekommen. Hier stehen deine eigenen Agenten; Agenten eingeschränkter Benutzer, archivierte Agenten und Agenten mit eigenem Telegram-Bot für andere Personen stehen hier nicht.",
    access: "Zugriff",
    allowed: (count) => `Agenten mit Zugriff · ${count}`,
    own: "hat dieses Gerät angelegt",
    manage: (name) => `${name} darf zurücksetzen und löschen`,
    save: "Zugriff speichern",
    step: "Zugriff der Agenten",
  },
  viewer: {
    open: "Öffnen",
    openNamed: (name) => `Live-Ansicht von ${name} öffnen`,
    subtitle: "Live-Ansicht",
    searchEntry: (name) => `Live-Ansicht von ${name}`,
    statuses: {
      connecting: "Verbindet …",
      live: "Live",
      starting: "Startet",
      stopping: "Stoppt",
      stopped: "Läuft nicht",
      failed: "Fehlgeschlagen",
      busy: "Wird zurückgesetzt oder gelöscht",
      gone: "Gelöscht",
    },
    links: {
      waiting:
        "Die Verbindung zur Ansicht des Geräts ist abgebrochen. Verbindet erneut …",
      full: "Dieses Gerät zeigen bereits acht Ansichten, mehr sind nicht möglich. Schließe eine davon; diese Ansicht versucht es alle zehn Sekunden erneut.",
      ENDED:
        "Deine Anmeldung ist beendet. Melde dich erneut an, um dieses Gerät zu sehen.",
      PROTOCOL:
        "AgentPier hat nicht verstanden, was diese Ansicht gesendet hat, und die Verbindung geschlossen. Lade die Seite neu; nach einem Update kann die Seite älter sein als AgentPier.",
      NOT_CONNECTED:
        "Gerade besteht keine Verbindung zur Ansicht des Geräts, deshalb wurde nichts gesendet. Versuche es gleich noch einmal.",
    },
    stopped: "Das Gerät läuft nicht. Starte es, um seinen Bildschirm zu sehen.",
    starting: "Das Gerät startet. Sein Bildschirm erscheint, sobald es läuft.",
    stopping: "Das Gerät stoppt.",
    busy: "Das Gerät wird zurückgesetzt oder gelöscht. Sein Bildschirm erscheint danach wieder.",
    gone: "Dieses Gerät wurde gelöscht.",
    phoneOffline: "Der Computer dieses Telefons ist nicht verbunden.",
    phoneLocked:
      "Solange das Telefon gesperrt ist, können Agenten darauf weder tippen noch wischen noch Text eingeben. Entsperre es hier oder am Telefon.",
    takeoverOffline: "Übernahme beendet: Der Computer hat die Verbindung verloren.",
    simulator: {
      stopped:
        "Der Simulator ist heruntergefahren. Starte ihn, um seinen Bildschirm zu sehen.",
      starting: "Der Simulator startet. Sein Bildschirm erscheint, sobald er läuft.",
      stopping: "Der Simulator fährt herunter.",
      offline: "Der Mac dieses Simulators ist nicht verbunden.",
      takeoverOffline: "Übernahme beendet: Der Mac hat die Verbindung verloren.",
      start: "Simulator starten",
      driverPreparing:
        "Der Mac richtet noch WebDriverAgent ein, das den Bildschirm des Simulators überträgt und deine Eingaben ausführt. Bis dahin zeigt diese Ansicht Bildschirmfotos, einige pro Sekunde, und lehnt Tippen, Tasten und Texteingabe ab.",
      driverFailed:
        "WebDriverAgent konnte den Bildschirm des Simulators nicht übertragen, deshalb zeigt diese Ansicht Bildschirmfotos, einige pro Sekunde. Sie versucht es selbst erneut; der Eintrag des Macs unter Computer zeigt, ob etwas nicht stimmt.",
      driverInUse:
        "Auf diesem Simulator läuft ein anderer WebDriverAgent, zum Beispiel dein Appium. Deshalb zeigt diese Ansicht Bildschirmfotos, einige pro Sekunde, und lehnt Tippen, Tasten und Texteingabe ab. Beende ihn dort; die Ansicht versucht es selbst erneut.",
      lock: "Sperren",
      textHint:
        "Geht an das Feld, das auf dem Simulator den Fokus hat, und wird so getippt, wie es ist, mit Umlauten und Emoji.",
    },
    iphone: {
      macOffline: "Der Mac dieses iPhones ist nicht verbunden.",
      unavailable: "Das iPhone lässt sich gerade nicht nutzen.",
      takeoverOffline: "Übernahme beendet: Das iPhone oder sein Mac ist weg.",
      textHint:
        "Geht an das Feld, das auf dem iPhone den Fokus hat, und wird so getippt, wie es ist, mit Umlauten und Emoji.",
      driverStarting:
        "Der Mac baut oder startet WebDriverAgent, das den Bildschirm des iPhones überträgt und deine Eingaben ausführt. Sein Bildschirm erscheint, sobald es läuft; der erste Start kann einige Minuten dauern. Bei diesem ersten Start (und nach einer Neuinstallation) fragt das iPhone nach seinem Code, um die UI-Automatisierung zu erlauben: Gib ihn auf dem iPhone ein.",
      driverLocked:
        "Das iPhone ist gesperrt. Entsperre es am Telefon: AgentPier kann seinen Code nicht eingeben. Hat es beim ersten Start des UI-Treibers nach seinem Code gefragt, gib ihn dort ein. Sein Bildschirm erscheint, sobald es entsperrt ist.",
      driverTrust:
        "Vertraue dem Entwickler auf dem iPhone: Einstellungen › Allgemein › VPN und Geräteverwaltung. Die Ansicht versucht es selbst erneut.",
      driverAutomation:
        "Entsperre das iPhone, gib den Code ein, falls es danach fragt, und prüfe, dass Einstellungen › Entwickler › UI-Automatisierung aktivieren eingeschaltet ist. Die Ansicht versucht es selbst erneut.",
      driverNeedsUsb:
        "Der Bildschirm des iPhones lässt sich nur zeigen, solange es per Kabel mit dem Mac verbunden ist. Schließe es an; Apps, Dateien und Logs gehen auch über das Netzwerk.",
      driverInUse:
        "Auf diesem iPhone läuft ein anderer WebDriverAgent, zum Beispiel dein Appium oder Xcode-Tests, deshalb lässt sich sein Bildschirm nicht zeigen. Beende ihn; die Ansicht versucht es selbst erneut.",
      driverFailed:
        "WebDriverAgent konnte den Bildschirm des iPhones nicht übertragen. Die Ansicht versucht es selbst erneut; der Eintrag des Macs unter Computer zeigt, ob etwas nicht stimmt.",
    },
    backToList: "Zurück zur Geräteliste",
    noPicture: "Wartet auf das erste Bild des Bildschirms …",
    start: "Gerät starten",
    startPending: "Startet …",
    screenAlt: (name) => `Bildschirm von ${name}`,
    takeOver: "Übernehmen",
    takeOverNamed: (name) => `${name} übernehmen`,
    takeOverHere: "Hier übernehmen",
    handBack: "Zurückgeben",
    extend: "Verlängern",
    watching:
      "Du siehst zu. Übernimm das Gerät, um es selbst zu bedienen; Agenten und Sessions warten so lange.",
    takeoverWaits: "Starte zuerst das Gerät. Sobald es läuft, kannst du es übernehmen.",
    controlMine: (clock) =>
      `Du steuerst dieses Gerät; Agenten und Sessions warten. Ohne Eingabe geht es in ${clock} an sie zurück.`,
    controlWarning: (clock) =>
      `Deine Steuerung endet in ${clock}. Verlängere sie oder bediene das Gerät, um sie zu behalten.`,
    controlOther:
      "Eine andere deiner Anmeldungen steuert dieses Gerät. Übernimm es hier, um die Steuerung in diese Ansicht zu holen.",
    recentUsers: (names) => `Zuletzt genutzt von ${names}.`,
    gestures:
      "Tippe auf das Bild, halte gedrückt für einen langen Druck oder ziehe zum Wischen. Jede Geste wird gesendet, sobald du loslässt.",
    gesturesLive:
      "Tippe, halte gedrückt oder ziehe auf dem Bildschirm: Das Gerät folgt deinem Zeiger, während du ihn bewegst.",
    keysLabel: "Gerätetasten",
    keys: {
      back: "Zurück",
      home: "Home",
      app_switch: "App-Wechsel",
      enter: "Enter",
      delete: "Löschen",
      power: "Ein/Aus",
      volume_up: "Lauter",
      volume_down: "Leiser",
    },
    textLabel: "Text, der auf dem Gerät getippt wird",
    textPlaceholder: "Text eingeben, dann Enter drücken",
    textSend: "Senden",
    textHint:
      "Geht an das Feld, das auf dem Gerät den Fokus hat. Längerer Text und Text über einfaches ASCII hinaus (Umlaute, Emoji) wird über die Zwischenablage des Geräts eingefügt; ein Feld, das Einfügen sperrt, bleibt leer.",
    requests: {
      label: "Übernahme-Anfragen",
      agent: (name) => `Agent ${name} bittet dich, dieses Gerät zu übernehmen.`,
      session: (name) => `Session ${name} bittet dich, dieses Gerät zu übernehmen.`,
      reason: (reason) => `Grund: ${reason}`,
      dismiss: "Verwerfen",
      dismissNamed: (name) => `Übernahme-Anfragen für ${name} verwerfen`,
    },
    strip: {
      label: "Android-Geräte in Benutzung",
      inUse: "Hier in Benutzung",
      asks: "Bittet dich zu übernehmen",
      held: "Du steuerst es",
    },
  },
  search: {
    pairComputer: "Computer koppeln",
    addPhone: "Telefon hinzufügen",
    newDevice: "Neues Gerät",
    sessionDevices: "Android-Geräte",
    addSimulator: "Simulator hinzufügen",
    newSimulator: "Neuer Simulator",
    simulatorApps: "Simulator-Apps",
    addIphone: "iPhone hinzufügen",
    appleTeam: "Apple-Team",
    foundIphones: "Gefundene iPhones",
  },
};
