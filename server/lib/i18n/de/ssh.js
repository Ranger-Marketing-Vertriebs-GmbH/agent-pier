/** Existing German product copy, addressed through English semantic keys. */
export const ssh = Object.freeze({
  invalidBinding: "Ungültige SSH-Zuordnung.",
  invalidStoredBinding: "Ungültige gespeicherte SSH-Zuordnung.",
  accessNotBound: "Dieser SSH-Zugang ist der Session nicht zugeordnet.",
  helperNeedsAgent:
    "Diese Session hat keinen SSH-Agent, daher kann sich der SSH-Helfer nicht anmelden. Der Agent braucht OpenSSH 8.9 oder neuer; nutze danach „Neu laden & fortsetzen“.",
  loginSessionsUnsupported: "SSH-Zugänge sind für Login-Sessions nicht verfügbar.",
  invalidProjectReassignment: "Ungültige Neuzuordnung des SSH-Projekts.",
  projectCollision:
    "Das Zielprojekt enthält bereits einen passenden Schlüssel oder Host.",
  downloadRateLimited:
    "Zu viele Downloads privater Schlüssel. Bitte in einer Minute erneut versuchen.",
  downloadFailed: "Der Download des SSH-Schlüssels ist fehlgeschlagen.",
  keyInVault:
    "Dieser Schlüssel liegt im Key-Vault und kann nicht heruntergeladen werden. Um alle Schlüssel und Passwörter zurück in Dateien zu holen, führt ein Administrator den Befehl unter „Schlüssel und Passwörter zurück in Dateien exportieren“ in den SSH-Einstellungen aus.",
  managementRequired: "Der SSH-Katalog benötigt seinen Verwaltungsdienst.",
  keyNotFound: "SSH-Schlüssel nicht gefunden.",
  signRefused: "Diese Anmeldung mit dem SSH-Schlüssel des Zugangs wird nicht signiert.",
  vaultUnreachable: "Der Key-Vault läuft nicht. Starte den Dienst dev.agentpier.vault.",
  callAgentUnavailable:
    "Der Server konnte für diese SSH-Verbindung keinen SSH-Agenten öffnen. Bitte gleich noch einmal versuchen.",
  vaultAccessDenied:
    "Der Key-Vault hat den Zugangsschlüssel dieser Installation abgelehnt. Richte den Key-Vault neu ein.",
  vaultSocketUnusable:
    "Der Socket-Pfad des Key-Vaults ist nicht verwendbar. Richte den Key-Vault neu ein.",
  keySaveFailed: "Der SSH-Schlüssel konnte nicht gespeichert werden.",
  invalidKeyPreparation: "Ungültige Vorbereitung des SSH-Schlüssels.",
  keyNameTaken: (name) =>
    `Ein SSH-Schlüssel heißt bereits „${name}“. Wähle einen anderen Namen.`,
  keyInUse: "Der SSH-Schlüssel wird noch von einem Host verwendet.",
  invalidIdentity: "Ungültige SSH-Identität.",
  invalidAccessFields: "Ungültige Angaben für den SSH-Zugang.",
  invalidEndpoint: "Ungültiger SSH-Host oder -Port.",
  invalidUsername: "Ungültiger SSH-Benutzername.",
  invalidPublicKey: "Ungültiger öffentlicher SSH-Schlüssel.",
  keyPreparationFailed:
    "Der SSH-Schlüssel konnte nicht vorbereitet werden. Bitte einen unverschlüsselten privaten Schlüssel importieren oder einen neuen Schlüssel erzeugen.",
  migrationFailed:
    "Vorhandene SSH-Schlüssel konnten nicht übernommen werden. Bitte die lokalen SSH-Datendateien prüfen.",
  accessNotFound: "SSH-Zugang nicht gefunden.",
  chooseOneKey:
    "Bitte entweder einen gespeicherten SSH-Schlüssel oder einen privaten Schlüssel wählen.",
  keyInOtherProject: "Der SSH-Schlüssel gehört zu einem anderen Projekt.",
  accessSaveFailed: "Der SSH-Zugang konnte nicht gespeichert werden.",
  confirmChangedHostKey:
    "Bitte den SSH-Hostschlüssel für den geänderten Endpunkt bestätigen.",
  hostKeyScanFailed: "Die Abfrage des SSH-Hostschlüssels ist fehlgeschlagen.",
  connectionFailed:
    "Die SSH-Verbindung ist fehlgeschlagen. Bitte Endpunkt, installierten öffentlichen Schlüssel und bestätigten Hostschlüssel prüfen.",
  sftpTestFailed:
    "Die SFTP-Verbindung ist fehlgeschlagen. Bitte Endpunkt und Anmeldedaten prüfen.",
  sftpTestAuthFailed:
    "Der SFTP-Server hat die Anmeldung abgelehnt. Bitte Benutzernamen und Passwort bzw. den installierten öffentlichen Schlüssel prüfen.",
  sftpTestHostKeyMismatch:
    "Der Hostschlüssel des SFTP-Servers passt nicht zum bestätigten Hostschlüssel.",
  sftpTestUnreachable:
    "Der SFTP-Server ist nicht erreichbar. Bitte Hostnamen und Port prüfen.",
  sftpTestTimeout: "Der SFTP-Server hat nicht rechtzeitig geantwortet.",
  sftpTestBusy:
    "Die SFTP-Verbindung wurde vor der Anmeldung getrennt. Bitte gleich noch einmal versuchen.",
  sftpTestNoFolder:
    "Die Anmeldung hat geklappt, aber der freigegebene Ordner fehlt auf dem Server oder ist nicht lesbar.",
  catalogUnavailable: "Der SSH-Katalog ist nicht verfügbar.",
  catalogCapacity: "Die Kapazität des SSH-Katalogs ist erreicht.",
  managementBusy:
    "Die SSH-Verwaltung ist ausgelastet. Bitte mit derselben Anfrage-ID erneut versuchen.",
  requestInterrupted: "Die SSH-Anfrage wurde unterbrochen.",
  projectUnavailable: "Das SSH-Projekt ist nicht verfügbar.",
  projectChanged: "Die Identität des SSH-Projekts hat sich geändert.",
  projectChangedReload:
    "Das Projekt dieser Session hat sich geändert. Lade die Session neu, um SSH weiter zu nutzen.",
  projectDirectoryUnavailable: "Das SSH-Projektverzeichnis ist nicht verfügbar.",
  targetProjectRequired: "Ein Zielprojekt ist erforderlich.",
  sourceProjectUnavailable: "Das SSH-Quellprojekt ist nicht verfügbar.",
  unsupportedAccount: "Nicht unterstützter Account für SSH-Tools.",
  reservedMcpName: "Der reservierte SSH-MCP-Name ist bereits konfiguriert.",
  discoveryFailed: "Die SSH-Erkennungs-Hooks konnten nicht eingerichtet werden.",
  interactiveSessionsOnly:
    "SSH-Zugänge können nur laufenden interaktiven Sessions zugeordnet werden.",
  unknownManagementAction: "Unbekannte SSH-Verwaltungsaktion.",
  passwordRequired: "Für die Anmeldung per Passwort ist ein Passwort erforderlich.",
  passwordNotAllowed: "Dieser Zugang verwendet kein Passwort.",
  invalidPassword:
    "Das Passwort muss 1 bis 1024 Bytes lang sein und darf keine Zeilenumbrüche enthalten.",
  passwordUnavailable:
    "Das gespeicherte SFTP-Passwort ist nicht verfügbar. Gib das Passwort in den SSH-Einstellungen erneut ein.",
  vaultPasswordMissing:
    "Das SFTP-Passwort liegt nicht im Key-Vault. Gib das Passwort in den SSH-Einstellungen erneut ein.",
  passwordRebindRequired:
    "Das Passwort liegt im Key-Vault. Gib es erneut ein, um Host, Port, Benutzernamen oder Hostschlüssel zu ändern.",
  vaultNoRelay:
    "Der Key-Vault stellt kein SFTP-Relay bereit und kann sich deshalb nicht mit diesem Passwort anmelden. Die Ursache steht im Protokoll des Key-Vaults.",
  invalidRemoteRoot:
    "Der erlaubte Remote-Ordner muss ein absoluter Pfad ohne „..“ und ohne Steuerzeichen sein.",
  hostTypeFixed: "Der Typ eines Hosts kann nicht geändert werden.",
  sftpOnly: "Dieser Host ist nur für SFTP eingerichtet.",
  sshOnly: "Dieser Host ist für SSH eingerichtet, nicht für SFTP.",
  sftpRecordInvalid: "Ungültiger SFTP-Eintrag.",
  sftpNotAssigned: "Dieser SFTP-Host ist der Session nicht zugewiesen.",
  sftpRevoked: "Die SFTP-Zuweisung oder die Berechtigung der Session wurde widerrufen.",
  sftpClosing: "Die SSH-Verbindung der Session wird geschlossen.",
  sftpSyncLocalPath:
    "sftp_sync nach unten mit deleteExtra braucht einen ausdrücklichen localPath.",
  sftpInvalidArguments: "Ungültige SFTP-Argumente.",
  sftpUnknownTool: "Unbekanntes SFTP-Tool.",
  invalidAuth: "Für SFTP bitte Passwort oder Schlüssel als Anmeldung wählen.",
});
