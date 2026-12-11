export const sshCopy = {
  accessesTab: "Zugänge",
  keysTab: "Schlüssel",
  search: "SSH-Einträge durchsuchen",
  searchAccesses: "Name, Host oder Benutzer suchen …",
  searchKeys: "Schlüssel oder Projekt suchen …",
  nameConnection: "Name / Verbindung",
  connection: "Verbindung",
  viewKey: "Schlüssel ansehen",
  closeDetails: "Details schließen",
  noMatches: "Keine passenden Einträge.",
  resetFilters: "Filter zurücksetzen",
  securityNotes: "Hinweise zu Sicherheit und Backups",
  usageUnavailable: "Nutzung noch nicht geladen",
  accessCount: (count) => (count === 1 ? "1 Zugang" : `${count} Zugänge`),

  // Marks a host the session reaches through the sftp_* file tools only.
  sftpBadge: "SFTP",
  type: "Typ",
  typeSsh: "SSH",
  typeSftp: "SFTP",
  signIn: "Anmeldung",
  signInPassword: "Passwort",
  signInKey: "Schlüssel",
  password: "Passwort",
  passwordSaved: "Gespeichert. Gib ein neues Passwort ein, um es zu ersetzen.",
  passwordHint:
    "Das Passwort wird nur auf diesem Rechner gespeichert und nie wieder angezeigt.",
  passwordRebindHint:
    "Der Key-Vault bindet das Passwort an diesen Server. Gib es erneut ein, wenn du Host, Port, Benutzername oder Hostschlüssel änderst.",
  passwordMissing: "Passwort fehlt",
  passwordMissingHint:
    "Das gespeicherte Passwort ist nicht verfügbar, etwa nach dem Wiederherstellen eines Backups auf einem anderen Rechner. Gib es erneut ein.",
  passwordNotInVaultHint:
    "Dieses Passwort liegt nicht im Key-Vault. Liegt es noch als Datei vor, verschiebt ein Neustart von AgentPier es dorthin; sonst gib es erneut ein.",
  remoteRoot: "Erlaubter Remote-Ordner",
  remoteRootHint:
    "Optionaler absoluter Pfad, zum Beispiel /srv/files. Agenten können diesen Ordner nicht verlassen.",
  remoteFolder: "Remote-Ordner",
  noRemoteRoot: "Gesamtes Konto",
  legacyAlgorithms: "Alte Algorithmen (ssh-rsa)",
  legacyAlgorithmsHint:
    "Erlaubt RSA-Signaturen mit SHA-1 nur für diesen Host. SHA-1 ist veraltet; nur für alte Geräte einschalten, die nichts anderes akzeptieren.",
  legacyAlgorithmsWarning:
    "Dieser Host akzeptiert veraltete RSA-Signaturen mit SHA-1 (ssh-rsa). Nur für alte Geräte beibehalten, die nichts anderes akzeptieren.",
  interactiveShell: "Interaktive Shell (Netzwerkgeräte)",
  interactiveShellHint:
    "Für Switches und Router, deren CLI die Verbindung bei einem Remote-Befehl schließt. AgentPier öffnet die Konsole, tippt jede Zeile eines Befehls nach der Eingabeaufforderung ein, beantwortet Aufforderungen zum Weiterblättern mit einem Leerzeichen und meldet sich ab. Die Ausgabe hat keinen Exit-Code.",
  legacyOn: "Ein",
  legacyOff: "Aus",
  keyMissing: "Der Schlüssel dieses Hosts wurde gelöscht. Wähle einen anderen Schlüssel.",
  keyDeleted: "Schlüssel gelöscht",
  sftpTestHint:
    "Ein ausdrücklicher Test meldet sich an und öffnet den Remote-Ordner. Auf dem Server wird nichts verändert.",
  sftpDeleteHint:
    "Diesen Host löschen? Ein gespeichertes Passwort wird ebenfalls gelöscht; SSH-Schlüssel bleiben erhalten.",
  toolsReady: "SSH-Tools sind für diese Session bereit.",
  toolsStarting: "Warte auf die Verbindung der CLI mit den SSH-Tools …",
  toolsReload: "Lade diese Unterhaltung neu, um SSH-Tools zu aktivieren.",
  toolsReloadSandbox:
    "Diese Session läuft in einer Sandbox und erhält SSH-Tools nur, wenn sie beim Start einen SSH-Zugang erreichen kann. Lade diese Unterhaltung neu, um SSH-Tools für die jetzt zugewiesenen Zugänge zu aktivieren.",
  toolsUnavailable: "SSH-Tools sind für diese Session nicht verfügbar.",
  agentReady:
    "Direktes ssh funktioniert in dieser Session. Nutze den Alias eines Hosts für ssh, scp, sftp, rsync, git und Tunnel.",
  agentTooOld:
    "Diese Session erreicht keine SSH-Hosts: AgentPier braucht OpenSSH 8.9 oder neuer auf diesem Computer. Aktualisiere OpenSSH und starte AgentPier neu.",
  agentNoOpenSsh:
    "Diese Session erreicht keine SSH-Hosts: AgentPier findet kein ssh auf diesem Computer oder im PATH der Session. Installiere OpenSSH 8.9 oder neuer und starte AgentPier neu.",
  agentFailed:
    "Der SSH-Agent dieser Session konnte nicht starten, direktes ssh funktioniert hier nicht. Nutze „Neu laden & fortsetzen“; hilft das nicht, prüfe das AgentPier-Protokoll.",
  agentNotEligible: "Direktes ssh ist in dieser Session nicht verfügbar.",
  agentNotEligibleSandbox:
    "Direktes ssh ist in dieser Session nicht verfügbar: Eine Session in einer Sandbox erhält es mit ihren SSH-Tools, nur wenn sie beim Start einen SSH-Zugang erreichen kann. Neu zugewiesene SSH-Zugänge gelten nach einem Neuladen.",
  agentAliasLabel: (alias) => `ssh ${alias}`,
  agentSftpAliasLabel: (alias) => `sftp ${alias}`,
  agentSshConfig: (reason) =>
    `AgentPier hat ~/.ssh/config nicht geändert: ${reason}. Meldet ssh <alias> einen unbekannten Host, nutze ssh -F "$AGENTPIER_SSH_CONFIG" <alias>.`,
  agentSshConfigSession:
    'Ein direktes ssh <alias> außerhalb des ssh dieser Session kennt ihre Aliase nicht: ssh meldete mit ihnen einen Fehler. Nutze dort ssh -F "$AGENTPIER_SSH_CONFIG" <alias>.',
  agentSshConfigReasons: {
    link: "die Datei ist ein Link",
    notFile: "sie ist keine normale Datei",
    unreadable: "sie ist nicht lesbar",
    damaged: "ihr AgentPier-Block ist unvollständig",
    path: "der Pfad des Datenordners lässt sich darin nicht angeben",
    write: "sie konnte nicht geschrieben werden",
    changed: "sie wurde während des Schreibens geändert",
    check: "ssh meldete mit dem AgentPier-Block einen Fehler",
    other: "ein unbekanntes Problem",
  },
  agentOpenConnections:
    "Eine entfernte Zuweisung sperrt neue Verbindungen sofort. Bereits offene Verbindungen und Tunnel bleiben offen, bis sie enden.",
  reload: "Neu laden & fortsetzen",
  unsaved: "Speichere deine Host-Auswahl vor dem Neuladen.",
  advanced: "Erweitert · manuelle Verbindungsbefehle",

  keys: "SSH-Schlüssel",
  hosts: "Hosts",
  addKey: "SSH-Schlüssel hinzufügen",
  emptyKeys:
    "Noch keine SSH-Schlüssel vorhanden. Füge vor dem ersten SSH-Zugang einen Schlüssel hinzu.",
  selectKey: "Gespeicherten SSH-Schlüssel auswählen",
  keyFingerprint: "Schlüssel-Fingerabdruck",
  keyDeleteHint:
    "Der private Schlüssel wird von diesem Computer gelöscht. Server, die seinem öffentlichen Schlüssel vertrauen, behalten ihn, bis du ihn dort entfernst.",
  keyDeleteTitle: (name) => `SSH-Schlüssel ${name} löschen?`,
  keyDeleteBlocked: (count) =>
    count === 1
      ? "Löschen ist aus, solange ein Zugang diesen Schlüssel nutzt. Gib dem Zugang einen anderen Schlüssel oder lösche ihn zuerst."
      : `Löschen ist aus, solange ${count} Zugänge diesen Schlüssel nutzen. Gib ihnen einen anderen Schlüssel oder lösche sie zuerst.`,
  keyFirstForAccess:
    "Ein SSH-Zugang meldet sich mit einem Schlüssel an, und es gibt noch keinen. Lege hier einen Schlüssel an; danach öffnet sich das Formular für den Zugang.",
  keyInUse: "Verwendet von",
  keyUnused: "Keinem Host zugewiesen.",
  renameKeyHint:
    "Der Name kann geändert werden. Füge für anderes Schlüsselmaterial einen weiteren Schlüssel hinzu.",

  title: "SSH-Zugänge",
  // One SSH access, as the type of the add field in the session SSH dialog.
  grantType: "SSH-Zugang",
  description: "Verbindungen und Schlüssel für deine Projekte.",
  scope:
    "Zuweisungen helfen beim gezielten Zugriff unter einem Betriebssystembenutzer. Sie isolieren keine Prozesse und schützen Schlüssel nicht vor anderen Prozessen dieses Benutzers.",
  revokeHint:
    "Das Entfernen einer Zuweisung blockiert neue Verbindungen über den Hilfsbefehl. Bestehende SSH-Verbindungen bleiben offen.",
  backupHint: "SSH-Zugänge und Schlüssel sind nicht in Backups enthalten.",
  add: "Zugang hinzufügen",
  edit: "Bearbeiten",
  confirmDelete: "Jetzt löschen",
  deleteHint:
    "Diesen Zugang löschen? Sein SSH-Schlüssel bleibt verfügbar. Bestehende Verbindungen bleiben offen.",
  loading: "SSH-Zugänge werden geladen …",
  empty: "Noch keine SSH-Zugänge vorhanden.",
  name: "Name",
  host: "Host",
  port: "Port",
  username: "Benutzername",
  keyMode: "SSH-Schlüssel",
  generate: "Ed25519-Schlüssel erzeugen",
  import: "Privaten Schlüssel importieren",
  privateKey: "Unverschlüsselter privater SSH-Schlüssel",
  keyHint:
    "Nur unverschlüsselte Schlüssel werden unterstützt. Schlüssel werden lokal mit Dateirechten nur für den Besitzer gespeichert; Passphrasen werden nicht gespeichert.",
  scan: "Hostschlüssel abrufen",
  fingerprint: "Host-Fingerabdruck",
  verifyHint:
    "Vergleiche diesen Fingerabdruck vor der Bestätigung mit einer vertrauenswürdigen, unabhängigen Angabe deines Serverbetreibers.",
  confirmed: "Ich habe den Fingerabdruck unabhängig beim Serverbetreiber geprüft.",
  publicKey: "Öffentlicher Schlüssel",
  publicKeyHint:
    "Trage diesen öffentlichen Schlüssel auf dem Server unter ~/.ssh/authorized_keys des Zielbenutzers ein.",
  copyKey: "Öffentlichen Schlüssel kopieren",
  copyCommand: "Befehl kopieren",
  copied: "Kopiert",
  copyFailed: "Kopieren fehlgeschlagen. Markiere und kopiere den Text manuell.",
  test: "Verbindung testen",
  testHint:
    "Ein ausdrücklicher Test meldet sich an und führt true aus, bei einem Host mit interaktiver Shell wartet er auf die Eingabeaufforderung und meldet sich ab. Nur ein SSH-Fehler lässt ihn scheitern, nicht ein Gerät, das true nicht kennt.",
  testOk: "Verbindung erfolgreich",
  testRejected: "Anmeldung erfolgreich; das Gerät hat den Testbefehl true abgelehnt.",
  busy: "Bitte warten …",
  saved: "Gespeichert",
  sessionSummary: "Wähle die Hosts, die dein Agent in dieser Session nutzen darf.",
  sessionHint:
    "Wähle Zugänge aus und speichere sie. Bereite SSH-Tools ermöglichen deinem Agenten die Nutzung zugewiesener Hosts. Speichern führt keinen Remote-Befehl aus.",
  commandHint:
    "Hänge einen Remote-Befehl an den kopierten Verbindungsbefehl an, zum Beispiel:",
  command: "Verbindungsbefehl",
  launchHint:
    "Weise bei Bedarf SSH-Zugänge zu. Prüfe nach dem Start unter SSH-Zugänge, ob die SSH-Tools bereit sind.",
  manage: "SSH-Zugänge verwalten",
  // Der SSH-Key-Vault (SshVaultNotice.jsx, SshKeyCard.jsx) und der Schalter für den eigenen Agenten.
  vault: {
    title: "SSH-Key-Vault",
    summary: (logins, passwords, keys) =>
      `Key-Vault aktiv · ${logins === 1 ? "1 Zugang" : `${logins} Zugänge`}, ${passwords === 1 ? "1 Passwort" : `${passwords} Passwörter`}, ${keys} Schlüssel`,
    details: "Details",
    fileSummary:
      "Key-Vault nicht eingerichtet: Sessions und Agenten können Schlüssel, Passwörter und API-Tokens lesen.",
    passwordFile: {
      attention:
        "Das Passwort ließ sich nicht in den Key-Vault verschieben. Starte AgentPier neu; bleibt es eine Datei, gib es erneut ein.",
      retry: "Starte AgentPier neu, um das Passwort in den Key-Vault zu verschieben.",
      noRelay:
        "Der installierte Key-Vault verwahrt noch keine SFTP-Passwörter: Führe den Einrichtungsbefehl erneut aus.",
    },
    fileNotice:
      "Sessions und Agenten laufen unter deinem Benutzer und können diese Schlüsseldateien, gespeicherte SFTP-Passwörter, E-Mail-Passwörter und API-Tokens lesen. Der Key-Vault verwahrt Schlüssel, SFTP-Passwörter, E-Mail-Passwörter und API-Tokens bei einem eigenen Systembenutzer: Sie lassen sich nutzen, aber nicht lesen.",
    setUp: "Vault einrichten",
    setupTitle: "SSH-Key-Vault einrichten",
    setupIntro:
      "Führe diesen Befehl in einem Terminal auf dem Rechner aus, auf dem AgentPier läuft. Er braucht Administratorrechte (sudo).",
    setupCommand: "Einrichtungsbefehl",
    setupRestart:
      "Starte AgentPier danach neu. AgentPier verschiebt die Schlüssel, SFTP-Passwörter, E-Mail-Passwörter und API-Tokens dann in den Vault.",
    setupRestarts:
      "Der Befehl startet AgentPier danach neu; laufende Sessions laufen weiter. Nach dem Neustart verschiebt AgentPier die Schlüssel, SFTP-Passwörter, E-Mail-Passwörter und API-Tokens in den Vault.",
    setupPreVault:
      "Schlüssel, die es vorher schon gab, bleiben markiert, weil sie bis dahin lesbar waren.",
    active:
      "Deine SSH-Schlüssel und SFTP-Passwörter liegen im Key-Vault. Sessions und Agenten können sie nutzen, aber nicht lesen.",
    activeKeysOnly:
      "Deine SSH-Schlüssel liegen im Key-Vault. Sessions und Agenten können sie nutzen, aber nicht lesen.",
    ownAgentAdvice:
      "Sessions dürfen noch deinen eigenen SSH-Agent mit allen seinen Schlüsseln nutzen. Damit sie nur die Schlüssel im Vault nutzen, schalte das unten aus.",
    unreachable:
      "Der Dienst dev.agentpier.vault des Key-Vaults antwortet nicht. SSH-Schlüssel, SFTP-Passwörter, E-Mail-Passwörter und API-Tokens aus dem Vault lassen sich nicht verwenden, bis er wieder läuft; AgentPier weicht nicht auf Dateien aus.",
    updateNeeded:
      "Der installierte Key-Vault ist älter, als diese AgentPier-Version braucht. Bis er aktualisiert ist, liegen E-Mail-Passwörter und bei einem noch älteren Vault auch SFTP-Passwörter oder API-Tokens weiter in Dateien, die Sessions und Agenten lesen können.",
    updateAgain:
      "Führe den Einrichtungsbefehl erneut aus und starte AgentPier danach neu:",
    updateAgainRestarts:
      "Führe den Einrichtungsbefehl erneut aus. Er startet AgentPier auch neu, was die übrigen Dateien verschiebt; laufende Sessions laufen weiter:",
    updateUnchecked:
      "Der installierte Key-Vault ist älter als diese AgentPier-Version und prüft noch nicht, wer ihn verwendet. Bis er aktualisiert ist, können Sessions in einer Sandbox die SSH-Schlüssel, Passwörter und API-Tokens darin weiter verwenden, aber nicht lesen: unter Linux immer, unter macOS, wenn die Session das Netzwerk nutzen darf. Führe den Einrichtungsbefehl erneut aus:",
    reloadAfterSetup: "Lade diese Seite neu, sobald der Befehl fertig ist.",
    accessKeyUnknown:
      "Der Key-Vault kennt den Zugangsschlüssel dieser Installation nicht und lehnt deshalb jede Anfrage ab. Führe den Einrichtungsbefehl erneut aus:",
    accessKeyRefused:
      "Der Key-Vault lehnt den Zugangsschlüssel dieser Installation und damit jede Anfrage ab. Das passiert, wenn die Schlüsseldatei ersetzt wurde: Sie wurde gelöscht und neu angelegt, oder ein wiederhergestelltes Datenverzeichnis oder das einer anderen Installation wurde an die Stelle dieses Verzeichnisses gesetzt. Führe den Einrichtungsbefehl erneut aus:",
    accessKeyUnusable: (folder, reason) =>
      `Die Zugangsschlüssel-Datei in ${folder} ist nicht verwendbar (${reason}). Ein Key-Vault, der den Zugangsschlüssel verlangt, lehnt die Anfragen von AgentPier ohne sie ab. Der Ordner muss dem Benutzer gehören, unter dem AgentPier läuft, und Modus 700 haben, die Datei key darin Modus 600. Ist die Datei selbst beschädigt (falsche Länge, falsche Zeichen oder falscher Dateityp), lösche sie: AgentPier legt bei der nächsten Prüfung des Vaults eine neue an, und der Einrichtungsbefehl trägt sie dann ein. Solange die Datei nicht verwendbar ist, hilft der Einrichtungsbefehl nicht.`,
    passwordlessSudo:
      "Dein Benutzer kann sudo ohne Passwort ausführen, also könnte ein Agent root werden und den Vault lesen. Auf diesem Rechner schützt der Vault die Schlüssel und Passwörter nicht wie vorgesehen.",
    keysNeedingAttention: (count) =>
      count === 1
        ? "1 Schlüssel konnte nicht in den Vault verschoben werden und liegt noch als Datei vor. Er ist mit „Bitte prüfen“ markiert."
        : `${count} Schlüssel konnten nicht in den Vault verschoben werden und liegen noch als Dateien vor. Sie sind mit „Bitte prüfen“ markiert.`,
    passwordsNeedingAttention: (count) =>
      count === 1
        ? "1 SFTP-Passwort liegt nicht im Key-Vault. Starte AgentPier neu, um es dorthin zu verschieben; bleibt es mit „Bitte prüfen“ markiert, gib es im SFTP-Zugang erneut ein."
        : `${count} SFTP-Passwörter liegen nicht im Key-Vault. Starte AgentPier neu, um sie dorthin zu verschieben; bleiben sie mit „Bitte prüfen“ markiert, gib sie in ihren SFTP-Zugängen erneut ein.`,
    tokensActive: (count) =>
      count === 1
        ? "1 API-Token (GitHub, Plane, Telegram-Bot, eigener Telegram-Bot eines Agenten, Sprachausgabe, Websuche, Provider-Schlüssel, MCP-Server-Header oder MCP-OAuth-Anmeldung) liegt im Key-Vault. AgentPier kann es verwenden, aber nicht lesen."
        : `${count} API-Tokens (GitHub, Plane, Telegram-Bots, eigene Telegram-Bots von Agenten, Sprachausgabe, Websuche, Provider-Schlüssel, MCP-Server-Header, MCP-OAuth-Anmeldungen) liegen im Key-Vault. AgentPier kann sie verwenden, aber nicht lesen.`,
    mailActive: (count) =>
      count === 1
        ? "1 E-Mail-Passwort liegt im Key-Vault. AgentPier kann es verwenden, aber nicht lesen."
        : `${count} E-Mail-Passwörter liegen im Key-Vault. AgentPier kann sie verwenden, aber nicht lesen.`,
    tokensNeedingAttention: (count) =>
      count === 1
        ? "1 API-Token ist nicht mehr im Key-Vault. Gib es dort neu ein, wo es verwendet wird (GitHub-Zugang, Ticket-Verbindung, Telegram-Kanal, eigener Telegram-Bot eines Agenten, Spracheinstellungen, Websuche-Einstellungen, Provider-Zugang, Konto oder MCP-Server)."
        : `${count} API-Tokens sind nicht mehr im Key-Vault. Gib sie dort neu ein, wo sie verwendet werden (GitHub-Zugang, Ticket-Verbindung, Telegram-Kanal, eigener Telegram-Bot eines Agenten, Spracheinstellungen, Websuche-Einstellungen, Provider-Zugang, Konto oder MCP-Server).`,
    tokensLeftAsFiles: (count) =>
      count === 1
        ? "1 API-Token ist noch eine lesbare Datei."
        : `${count} API-Tokens sind noch lesbare Dateien.`,
    tokensReason: {
      updateNeeded:
        "Der installierte Key-Vault ist für API-Tokens zu alt. Führe den Einrichtungsbefehl erneut aus und starte AgentPier danach neu.",
      noForwarder:
        "Der Key-Vault stellt seine Verbindung für API-Tokens nicht bereit (siehe sein Protokoll). Starte AgentPier neu, sobald das behoben ist.",
      proxyOrCa:
        "AgentPier läuft mit einem Proxy oder einer eigenen Zertifizierungsstelle; beides unterstützt der Key-Vault noch nicht. API-Tokens bleiben Dateien; Tokens, die schon im Vault liegen, können fehlschlagen, bis die Einstellung entfernt oder der Vault exportiert ist.",
      outsideLimits:
        "Manche API-Tokens sind zu kurz oder zu lang oder enthalten Zeichen, die der Key-Vault nicht annimmt; sie bleiben Dateien.",
      updateRecovery:
        "Telegram-Bot-Tokens bleiben Dateien, bis die Wiederherstellung des unfertigen Updates der Agenten-Laufzeit abgeschlossen ist.",
      loginRenewal:
        "MCP-OAuth-Anmeldungen, die vor dieser Version entstanden sind, ziehen bei ihrer nächsten Erneuerung in den Key-Vault um, also sobald sie wieder verwendet werden. Um eine sofort umzuziehen, melde dich unter Zugänge › MCP-Server ab und wieder an.",
      loginOwnReason:
        "Eine MCP-OAuth-Anmeldung bleibt eine Datei; ihr Server unter Zugänge › MCP-Server nennt den Grund.",
      retry: "Starte AgentPier neu, um API-Tokens in den Key-Vault zu verschieben.",
    },
    noDownload:
      "Aus dem Vault lässt sich der private Schlüssel nicht herunterladen. Um alle Schlüssel, Passwörter und API-Tokens zurück in Dateien zu exportieren, führt ein Administrator den Befehl unter „Schlüssel, Passwörter und API-Tokens zurück in Dateien exportieren“ in den Details der Key-Vault-Zeile über den Tabs aus.",
    noDownloadNoCommand:
      "Aus dem Vault lässt sich der private Schlüssel nicht herunterladen. Ein Administrator kann alle Schlüssel, Passwörter und API-Tokens zurück in Dateien exportieren.",
    exportTitle: "Schlüssel, Passwörter und API-Tokens zurück in Dateien exportieren",
    exportIntro:
      "Holt alle Schlüssel, SFTP-Passwörter, E-Mail-Passwörter und API-Tokens dieses AgentPier aus dem Vault zurück in Dateien, die dein Benutzer lesen kann. Damit endet der Schutz durch den Vault: Danach sind sie wieder lesbare Dateien, Sessions und Agenten können sie lesen, und dieses AgentPier nutzt den Vault nicht mehr. Führe den Befehl in einem Terminal auf dem Rechner aus, auf dem AgentPier läuft; er braucht Administratorrechte (sudo).",
    exportCommand: "Exportbefehl",
    preVault: "Vor dem Vault erstellt",
    preVaultHint:
      "Dieser Schlüssel war als Datei lesbar, bevor der Vault ihn übernahm, und kann noch in Backups oder Snapshots stecken. Ersetze ihn durch einen neuen Schlüssel.",
    needsAttention: "Bitte prüfen",
    needsAttentionHint:
      "Dieser Schlüssel konnte nicht in den Vault verschoben werden und liegt noch als Datei vor.",
    ownAgentGroup: "SSH-Agent",
    ownAgentLabel: "Sessions dürfen meinen eigenen SSH-Agent nutzen",
    ownAgentSub:
      "Sessions und der Craft-Builder können dann jeden Schlüssel deines eigenen ssh-agent nutzen, aber nicht lesen, für jeden Host; nötig zum Beispiel für Git über SSH mit deinem persönlichen Schlüssel. Ausschalten gilt für Sessions, die danach starten.",
  },
};
