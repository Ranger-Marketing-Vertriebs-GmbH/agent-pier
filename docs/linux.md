# AgentPier unter Linux

AgentPier läuft als normaler Benutzer mit Node.js, tmux und Git. Für den Webdienst ist kein Desktop erforderlich.

**Schnellster Weg:** Auf Debian, Ubuntu und davon abgeleiteten Systemen (x64 und arm64, Ubuntu 22.04 und Debian 12 oder neuer) installiert derselbe Befehl wie unter macOS AgentPier mit einem systemd-Benutzerdienst, der beim Booten ohne Anmeldung startet: [Installation mit einem Befehl unter Linux](installation.md#one-command-installation-on-linux). Die Anwendung liegt dann unter `~/.local/share/agentpier-app`, die privaten Daten unter `${XDG_DATA_HOME:-~/.local/share}/agentpier`. Dort gibt es kein `npm`: Befehle wie `npm run tailscale` heißen `agentpier tailscale`, `agentpier service install` usw. ([Befehle einer Ein-Befehl-Installation](installation.md#commands-of-a-one-command-installation)). Die folgenden Abschnitte beschreiben den Start aus einem Source-Checkout und die Handgriffe für andere Distributionen. Ein systemd-Benutzerdienst ist optional; auf Systemen ohne systemd funktioniert der manuelle Start mit `npm start`.

Beim ersten Öffnen das Besitzerkonto anlegen (**Besitzerkonto anlegen**); anschließend mit Benutzername und Passwort anmelden. Das funktioniert auch über den freigegebenen Fernzugriff: über Tailscale mit dem eigenen Tailscale-Konto, im Netzwerkmodus, solange noch keine Benutzer angelegt sind, mit dem Einrichtungscode, den der Dienst beim Start ausgibt und `npm run setup-code` auf dem AgentPier-Rechner zeigt ([Anmeldung](login.md#einrichtungscode-im-netzwerkmodus)). Details zu Sessions und Wiederherstellung stehen unter [Anmeldung](login.md). Familienmitglieder erreichen dieselbe Anmeldung als [Benutzer](users.md) über das Tailnet (mit jedem Tailscale-Konto darin) oder im Netzwerkmodus aus dem Heimnetz.

Der [Datei-Explorer](file-explorer.md) verwendet die Rechte dieses normalen Benutzers
auch auf eingebundenen Datenträgern. Er benötigt keinen privilegierten Webdienst. Mount-
Optionen, ACLs und ein schreibgeschütztes Dateisystem bleiben wirksam.

## Versioniertes Release installieren

Die folgenden Abschnitte beschreiben den Start aus einem Source-Checkout. Für eine versionierte Installation mit unveränderlichen Releases, eigenem Node-Runtime und getrenntem Datenverzeichnis nutze stattdessen den [Release-Installer mit den genauen Befehlen](operations.md#installer-and-exact-commands). Dafür wird ein zur Plattform passendes `.aprelease`-Artefakt benötigt; diese Anleitung behauptet keine bereits veröffentlichte oder auf dem Zielrechner geprüfte Version.

`sh scripts/install.sh` benötigt aus einem sauberen Checkout kein `npm ci`. Fehlende tmux-, Git- und OpenSSH-Client-Pakete (`openssh-client`) werden standardmäßig installiert; Node wird bei Bedarf vorübergehend geladen und ist im Release enthalten. Fehlende Download-Tools (`curl`, `tar`, SHA-256-Prüfung) werden ebenfalls bei Bedarf installiert. Auf macOS wird Homebrew verwendet und bei Bedarf über den [offiziellen Installer](https://brew.sh) eingerichtet; unter Linux wird apt verwendet. Bestätigungen und Admin-Passwort können im Terminal eingegeben werden. Ohne Terminal läuft der Homebrew-Installer nichtinteraktiv und benötigt passende Administratorrechte. Auf anderen Linux-Distributionen die fehlenden Pakete mit dem dortigen Paketmanager installieren.

Fehlt dem System die OpenMP-Laufzeit (`libgomp1`), installiert der Installer sie mit. Sie ist optional und lässt nie eine Installation scheitern: Nur die [semantische Gedächtnissuche](agents.md#semantic-memory-search) der Agenten braucht sie, für den llama.cpp-Server, der Notizen lokal einbettet (der gepinnte Build braucht außerdem glibc 2.34, auf arm64 2.38, und OpenSSL 3). Konnte sie nicht installiert werden (kein apt, kein sudo), nennt die Einstellung das beim Einschalten; dann das Paket installieren und erneut einschalten.

Ebenso installiert er die Atomics-Laufzeit (`libatomic1`) mit, wenn sie fehlt, etwa auf einem frischen Ubuntu-24.04-Server: Ohne sie startet die gepinnte Node.js-Toolchain nicht, die MCP-Pakete und die OpenClaw-Laufzeit der Assistenten nutzen. Auch sie ist optional; konnte sie nicht installiert werden, das Paket selbst installieren. Auf Fedora und anderen Distributionen ohne apt (`--skip-dependencies`) nennt der Installer fehlende Bibliotheken nur; auf Fedora `sudo dnf install libatomic libgomp`. Fehlt `libatomic`, meldet das Installer-Ergebnis bei der Node-Toolchain `MCP_PACKAGE_INSTALL_FAILED` mit `"missingLibrary": "libatomic.so.1"`.

Der Installer prüft außerdem `ssh -V` und bricht ab, wenn der OpenSSH-Client älter als 8.9 ist oder `ssh` kein OpenSSH ist: Coding-Sessions erreichen SSH-Hosts nur über ihren eigenen SSH-Agenten, der OpenSSH 8.9 braucht ([SSH-Zugänge](ssh-access.md#plain-ssh-from-coding-sessions)). Ein alter Client wird nie automatisch ersetzt; Ubuntu 20.04 (8.2) und Debian 11 (8.4) reichen nicht, Ubuntu 22.04 und Debian 12 oder neuer schon. Das Aktivieren eines neueren Releases unter **Einstellungen → Betrieb → Updates** bricht ebenso ab; ein Rollback nicht.

`--skip-dependencies` prüft Voraussetzungen, ohne Host-Pakete zu installieren. `--install-dependencies` bleibt als kompatible Option erhalten. `--service` richtet den Benutzer-Webdienst ein und wartet auf dessen Versions-Healthcheck; dabei werden auch die üblichen Homebrew- und Systempfade gespeichert. Das Datenverzeichnis darf nicht innerhalb eines Release-Ordners liegen.

Fehlende Voraussetzungen einer bestehenden Installation lassen sich aus dem aktuellen Checkout nachinstallieren, ohne Releases oder Session-Daten zu ändern:

```sh
sh scripts/install.sh --dependencies-only
```

Danach den AgentPier-Webdienst neu starten. Falls `tmux -V` funktioniert, aber der Dienst weiterhin `spawn tmux ENOENT` meldet, die Dienstkonfiguration mit dem aktualisierten `scripts/service.mjs install` und denselben Installations-/Datenpfaden erneut erstellen. Einzelheiten zu Updates, Schema-Grenzen und Rollback stehen in derselben Anleitung.

## Voraussetzungen und erster Start

Benötigt werden Node.js `^24.22.1 || >=26.12.1` (24.22.1+ oder 26.12.1+; Node 22, 23 und 25 werden nicht unterstützt) mit npm, tmux und Git sowie OpenSSH 8.9 oder neuer. Für das native Terminal-Modul können Python 3, make und ein C++-Compiler erforderlich sein, falls npm für das System kein passendes vorkompiliertes Modul findet. Installiere diese Voraussetzungen mit den üblichen Tools deiner Distribution. Die direkte Installation der drei Coding-CLIs in AgentPier unterstützt Linux auf x64 und ARM64.

```sh
node --version
npm --version
tmux -V
git --version
ssh -V

git clone https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier.git
cd agent-pier
npm ci
npm run build
npm start
```

Auf dem Server `http://127.0.0.1:4380` öffnen. Der Webdienst lauscht nur auf Loopback. Ein lokaler SSH-Tunnel ist zum ersten Test ebenfalls möglich:

```sh
ssh -L 4380:127.0.0.1:4380 dein-benutzer@dein-server
```

Dann dieselbe Adresse im Browser des eigenen Rechners öffnen. Für dauerhaften Fernzugriff beschreibt die [Fernzugriffsanleitung](remote-access.md) Tailscale Serve und den Netzwerkmodus ohne Tailscale, der sich headless mit `npm run remote` einschalten lässt. Über Tailscale Serve antworten die AgentPier-Seiten und die Vorschauen nur Geräten mit Tailscale-Anmeldung aus dem eigenen Tailnet; getaggte Geräte und Tailscale Funnel erhalten `403`. Die Maschinenzugänge, der [MCP-Endpunkt](mcp.md#prepare-the-connection) und [Agent-Hooks](assistant-workflows.md#agent-hooks), bedienen auch getaggte Geräte (etwa einen Build- oder Monitoring-Server), weil sie eigene Zugangsdaten mitbringen (MCP-Freigabe, Hook-Geheimnis); Funnel bleibt auch dort abgewiesen.

Wer den Netzwerkmodus einschaltet, bevor das Besitzerkonto existiert (etwa auf einem Server ohne Bildschirm), braucht für **Besitzerkonto anlegen** zusätzlich den einmaligen **Einrichtungscode**. `npm run remote -- enable --accept-plain-http` und `npm run service:install` geben ihn aus, solange kein Besitzer existiert und der Netzwerkmodus aktiv ist; der Dienst schreibt ihn in diesem Zustand bei jedem Start ins Protokoll (`journalctl --user -u dev.agentpier.server`, bei `npm start` ins Terminal). `npm run setup-code` zeigt ihn jederzeit erneut, ohne Neustart; er steht außerdem in `login/setup-code` im Datenverzeichnis (nur für den Dienstbenutzer lesbar). Über den SSH-Tunnel oben (`127.0.0.1`) und über das eigene Tailscale-Konto ist kein Code nötig. Details: [Anmeldung](login.md#einrichtungscode-im-netzwerkmodus).

Die GitHub CLI `gh` lässt sich ebenfalls unter **Deine Tools** installieren; sie verwendet die gespeicherten [GitHub-Zugänge je Host](github-agents.md) in neuen Agent-Sessions.

Codex, Claude Code und OpenCode können dort über **CLI aktualisieren** unabhängig von AgentPier-Releases aktualisiert werden. Details zur Umstellung älterer npm-Installationen und den manuellen Befehlen stehen unter [CLI-Updates](cli-updates.md).

Eine **Shell**-Session benötigt keine Coding-CLI. AgentPier verwendet eine ausführbare konfigurierte zsh, bash oder sh und fällt sonst in dieser Reihenfolge auf die vorhandenen Varianten unter `/bin` oder `/usr/bin` zurück. zsh muss deshalb nicht nachinstalliert werden. Shell-Sessions haben ausschließlich den Terminalmodus und verwenden weder AgentBus noch den Chat. AgentBus verbindet nur dafür aktivierte Coding-CLI-Sessions im selben Projekt.

## Private Daten

Standardmäßig liegen Sessions und Profile unter `.data/` im Projekt. Optional vor dem manuellen Start und vor der Dienstinstallation einen festen Speicherort wählen:

```sh
export AGENTPIER_DATA_DIR="$HOME/.local/share/agentpier"
```

Denselben Wert für alle Einrichtungsbefehle verwenden. Das Datenverzeichnis wird mit Modus 0700 angelegt; Dienstdatei und private Dateien erhalten 0600. Keine zwei Webdienste mit demselben Datenverzeichnis gleichzeitig starten. Zugangsdaten gehören in die AgentPier-Profile, nicht in die systemd-Unit.

## Optional: systemd-Benutzerdienst

Der Dienst benötigt einen erreichbaren systemd-User-Manager; für `Type=exec` wird systemd ab Version 240 vorausgesetzt. Die folgenden Befehle als derselbe normale Benutzer ausführen, dessen CLI-Profile verwendet werden sollen, ohne `sudo`:

```sh
# Einen zuvor manuell gestarteten Webdienst zuerst mit Ctrl+C beenden.
npm run service:install
npm run service:status
```

Die Installation schreibt `~/.config/systemd/user/dev.agentpier.server.service`, beziehungsweise den entsprechenden Pfad unter einem absoluten `XDG_CONFIG_HOME`. Sie lädt die Unit-Konfiguration neu, aktiviert den Autostart für diesen Benutzer und startet den Webdienst neu. Node-Pfad, Projektverzeichnis, Datenverzeichnis und PATH werden zum Installationszeitpunkt übernommen. Nach einem Umzug des Projekts oder einem Node-Upgrade erneut `npm run service:install` ausführen. Bei fehlendem User-Manager bleibt die Dienstdatei unverändert; `npm start` kann weiterhin verwendet werden.

Status und Protokoll lassen sich auch direkt anzeigen:

```sh
systemctl --user status --no-pager dev.agentpier.server.service
journalctl --user -u dev.agentpier.server.service -f
```

`KillMode=process` beendet beim Stoppen oder Neustarten der Unit nur den Webprozess. Das ist hier bewusst gewählt, damit der private tmux-Server und laufende Terminals weiterleben und wieder verbunden werden können. Die systemd-Dokumentation weist darauf hin, dass verbleibende Prozesse damit außerhalb des normalen Dienstlebenszyklus laufen. Sessions deshalb gezielt in AgentPier stoppen, wenn sie ebenfalls beendet werden sollen. Ein Rechnerneustart beendet weiterhin alle CLI-Prozesse. Nach dem nächsten Start setzt AgentPier unterbrochene Sessions (tmux-Server durch Neustart oder Absturz verloren) automatisch mit ihrer eigenen Unterhaltung fort, sofern „Unterbrochene Sessions automatisch fortsetzen“ in den Einstellungen aktiv ist (Standard: an). Laufende Antworten und Prozesse zum Zeitpunkt der Unterbrechung gehen verloren; vom Nutzer gestoppte Sessions bleiben gestoppt. [systemd.kill](https://github.com/systemd/systemd/blob/main/man/systemd.kill.xml)

Damit der Dienst nach einem Neustart ohne Anmeldung startet, braucht es _Lingering_: Es hält den User-Manager nach dem Abmelden am Leben und startet ihn beim Booten. Die [Installation mit einem Befehl](installation.md#one-command-installation-on-linux) schaltet es ein (`sudo loginctl enable-linger <benutzer>`), sofern es noch aus ist. Mit `sudo` führt der Installer genau drei Dinge aus: fehlende apt-Pakete installieren, Lingering einschalten und, nur auf Nachfrage nach einer Erstinstallation (Standard: nein), den [SSH-Key-Vault](#optional-ssh-key-vault) einrichten. Ohne sudo-Rechte oder bei abgelehntem Passwort schließt die Installation trotzdem ab und nennt den genauen Befehl für einen Administrator; bis dahin läuft AgentPier nur, solange der Benutzer angemeldet ist. Ein Benutzer ohne sudo-Rechte braucht dafür bereits installiertes `tmux` und `git` (einem frischen Debian fehlen beide); sonst bricht der Installer ab und nennt sie. Ob Lingering erlaubt ist, hängt von der Systemrichtlinie ab. Der Installer prüft Abhängigkeiten und Port, bevor er Lingering anfasst; scheitert die Installation daran, bleibt Lingering unverändert. Eine `su`- oder `sudo -u`-Shell des Benutzers funktioniert, sofern Lingering eingeschaltet werden kann, denn es startet den User-Manager, der einer solchen Shell fehlt. Nur ohne sudo-Rechte muss der Installer in einer direkten Anmeldung des Benutzers laufen (SSH oder Konsole). Ist Port 4380 belegt, etwa durch das AgentPier eines anderen Benutzers, wählt der Installer nicht selbst einen anderen Port: Im Terminal nennt er den Belegenden, bietet die nächsten freien Ports an und fragt nach dem gewünschten; ohne Terminal bricht er ab und schlägt einen freien Port für `--port` vor (etwa `--port 4381`). Der gewählte Port bleibt in `config.json` im Datenverzeichnis gespeichert. Bei einem Source-Checkout mit `npm run service:install` schaltet AgentPier es nicht ein; dann bei Bedarf bewusst für das eigene Benutzerkonto einrichten. Prüfen und wieder abschalten:

```sh
loginctl enable-linger "$USER"
loginctl show-user "$USER" -p Linger
loginctl disable-linger "$USER"
```

Das ersetzt keine funktionierende systemd-Benutzerumgebung beim Installieren; bei einer fehlenden Verbindung zum User-Manager in einer regulären SSH-/Benutzer-Session arbeiten. [loginctl](https://www.freedesktop.org/software/systemd/man/252/loginctl.html)

## Aktualisieren, stoppen und entfernen

Ein Checkout läuft mit dem Node des Hosts: Prüfe vor dem Aktualisieren `node --version` und aktualisiere ein Node außerhalb von `^24.22.1 || >=26.12.1` zuerst (Node 22 wird nicht mehr unterstützt). `npm run service:install` richtet den Dienst danach auf das Node aus, mit dem es läuft.

Sandbox-Sessions mit nono: Unter Linux legt Claude Code seine Anmeldung ohnehin als Datei im Profilordner des Accounts ab (`claude/.credentials.json`), und Codex prüft Zertifikate ohne Schlüsselbund. Die Umstellung für macOS in 2.18 ([Sandboxed sessions](sandbox.md#what-claude-code-and-codex-need-in-a-sandbox)) ändert hier nichts; neu ist nur, dass AgentPier für eine Claude-Code-Session in der Sandbox den Socket-Ordner anlegt und freigibt, über den AgentBus die Session weckt (`/tmp/cc-socks` oder `/tmp/cc-socks-<uid>`). Die mitgelieferten nono-Profile erlauben unter Linux, in `/tmp` zu schreiben, nicht zu lesen; Claude Code bekommt dort deshalb einen temporären Ordner im Ordner der Session ([Details](sandbox.md#what-claude-code-and-codex-need-in-a-sandbox)). Was eine Sandbox unter Linux offen lässt, steht unter [Known limitations](sandbox.md#known-limitations). nono selbst aktualisierst du unter **CLIs & Erweiterungen › Installation**; 0.80 und 0.81 enthalten Sicherheitskorrekturen.

Was sich mit 2.18 an der Anmeldung ändert, steht in der [Installationsanleitung](installation.md#sign-in-changes-in-218): Angemeldete Browser bleiben angemeldet; über HTTPS heißt der Session-Cookie künftig `__Host-agentpier_session`, im Netzwerkmodus gilt zusätzlich eine gemeinsame Grenze von sechzig Anmeldeversuchen pro Minute, und eine neue Installation fragt dort beim Anlegen des Besitzerkontos nach dem Einrichtungscode.

Nach dem Aktualisieren der Repository-Dateien:

```sh
npm ci
npm run build
npm test
npm run service:install
```

Nur den Webdienst stoppen:

```sh
npm run service:stop
```

Der Autostart bleibt dabei aktiviert. Für die vollständige Entfernung des Autostarts nach dem Stoppen:

```sh
systemctl --user disable dev.agentpier.server.service
rm "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/dev.agentpier.server.service"
systemctl --user daemon-reload
```

Den markierten AgentPier-Block dieses Datenordners oben in `~/.ssh/config` (er wirkt nur in AgentPier-Sessions, siehe [SSH-Zugänge](ssh-access.md#the-marked-block-in-your-ssh-config)) entfernt der folgende Befehl; die Sicherung `~/.ssh/config.agentpier-backup` bleibt. `AGENTPIER_DATA_DIR` muss dabei den Datenordner des Dienstes nennen, wenn er einen eigenen hat (siehe oben); sonst sucht der Befehl unter `.data/` im Projekt und meldet, dass kein AgentPier-Block vorhanden ist:

```sh
npm run ssh-config:remove
```

Die Daten und laufenden tmux-Sessions werden dadurch nicht gelöscht. Falls Lingering eigens für diesen Dienst aktiviert wurde, vor dem Abschalten prüfen, ob andere Benutzerdienste davon abhängen.

## Optional: SSH-Key-Vault

Sessions und Agenten laufen unter deinem Benutzer und können die verwalteten privaten SSH-Schlüssel, SFTP-Passwörter, die Passwörter der E-Mail-Konten, die API-Tokens von Plane-Verbindungen, Telegram-Kanälen und der Stimme des Sprechmodus, die Tokens der GitHub-Verbindungen und die API-Schlüssel der Provider-Zugänge lesen. Der optionale [SSH-Key-Vault](ssh-access.md#ssh-key-vault) (auf Englisch) verlegt sie in einen systemd-Systemdienst unter einem eigenen Systembenutzer (`agentpier-vault`), der mit den Schlüsseln nur signiert, sich selbst bei SFTP- und Mail-Servern anmeldet und Anfragen, die ein Token brauchen, selbst sendet. Er braucht einmal Administratorrechte und systemd als Dienstverwaltung. Eine Erstinstallation im Terminal fragt am Ende einmal, ob er jetzt eingerichtet werden soll (Standard: nein), und führt bei Ja den Einrichtungsbefehl unten aus; sudo fragt dort nach dem Passwort. Ein Nein, ein abgebrochenes sudo oder eine fehlgeschlagene Einrichtung lassen die Installation vollständig. Updates und Läufe ohne Terminal fragen nie; `AGENTPIER_NO_VAULT_PROMPT=1` schaltet die Frage ab. Auf einem System, das nicht mit systemd gestartet wurde (etwa WSL ohne systemd oder ein Container), bricht die Einrichtung ab, ohne etwas zu ändern.

Den Befehl unter **Zugänge › SSH/SFTP-Zugänge › Schlüssel › Vault einrichten** kopieren und in einem Terminal auf dem AgentPier-Rechner ausführen. Er hat diese Form:

```sh
sudo <node> <installation>/scripts/vault.mjs install --user <name> --data-dir <datenverzeichnis>
```

Läuft AgentPier in einer Installation mit einem Befehl als sein Benutzerdienst `dev.agentpier.server.service`, endet der Befehl zusätzlich mit `&& <installation>/bin/agentpier service restart`: Nach einer erfolgreichen Einrichtung startet er AgentPier ohne `sudo` als der eigene Benutzer neu, laufende Sessions laufen weiter. Die Zeile gehört deshalb in eine Shell dieses Benutzers (nur ihr erster Teil nutzt `sudo`), nicht in eine root-Shell; als root abgesetzt lehnt `agentpier service restart` ab und nennt den Benutzer, unter dem AgentPier läuft. In einem Source-Checkout gibt `npm run vault -- install --user "$USER" --data-dir <datenverzeichnis>` denselben Befehl mit vollständigen Pfaden aus, ohne den Neustart. Danach AgentPier neu starten (entfällt, wenn der Befehl es schon getan hat); es verschiebt die Schlüssel, SFTP-Passwörter, E-Mail-Passwörter und API-Tokens dann in den Vault. Der Dienst heißt `dev.agentpier.vault.service` (`/etc/systemd/system/`), Code und Node liegen in `/usr/local/libexec/agentpier-vault/`, Schlüssel, Passwörter, Tokens und Audit-Log in `/var/lib/agentpier-vault/`, das Protokoll zeigt `journalctl -u dev.agentpier.vault.service`. Der Dienst baut für SFTP mit Passwort selbst ausgehende Verbindungen zu den SFTP-Servern auf, für Tokens HTTPS-Verbindungen zu deren Zielen und für E-Mail-Passwörter Verbindungen zu den IMAP- und SMTP-Servern. Läuft der Dienst nicht, schlagen SSH mit Schlüsseln, SFTP mit einem Passwort, E-Mail mit einem Passwort und API-Tokens im Vault fehl; starten mit `sudo systemctl start dev.agentpier.vault.service`.

Updates von AgentPier lassen den Vault unverändert. Melden die SSH-Einstellungen, dass der Vault älter ist, als AgentPier braucht, den Einrichtungsbefehl erneut ausführen; Schlüssel, Passwörter und Tokens bleiben. Danach AgentPier neu starten, damit es SFTP-Passwortdateien, API-Tokens, Provider-Schlüssel und E-Mail-Passwortdateien verschiebt, die ein älterer Vault nicht übernehmen konnte (Provider-Schlüssel brauchen Vault-Protokoll 5, E-Mail-Passwörter Protokoll 9); Sessions, die vorher gestartet wurden, behalten den Provider-Schlüssel in ihrer Umgebung, bis sie neu geladen werden; bis zum Neustart zählen die SSH-Einstellungen diese Dateien als nicht im Key-Vault, markieren ihre Zugänge mit **Bitte prüfen** und zählen die Tokens als lesbare Dateien. Das Update auf Vault-Protokoll 10 braucht den Einrichtungsbefehl immer: Danach beantwortet der Vault nur noch Anfragen mit dem [Zugangsschlüssel](ssh-access.md#the-vault-access-key) dieser Installation; bis dahin arbeitet er wie zuvor, prüft aber noch nicht, wer ihn verwendet. Für diesen Schritt ist kein Neustart nötig: Nach dem Befehl die Seite mit den SSH-Einstellungen neu laden; AgentPier sendet den Schlüssel ab seiner nächsten Anfrage an den Vault. Ein Vault mit Protokoll 10 weist jede Anfrage einer älteren AgentPier-Version ab. Vor einem Wechsel zurück auf eine ältere AgentPier-Version den Vault exportieren und die aktuelle Version einmal starten, damit sie die Tokens und Schlüssel zurück in ihre Speicher schreibt; eine ältere Version kann Tokens aus dem Vault nicht lesen und sieht einen verschobenen Provider-Schlüssel als „kein Schlüssel“. Vor dem Umzug des Datenverzeichnisses in einen anderen Ordner oder auf einen anderen Rechner und vor dem Entfernen von AgentPier Schlüssel, Passwörter und Tokens mit dem Befehl unter **Schlüssel, Passwörter und API-Tokens zurück in Dateien exportieren** in den SSH-Einstellungen zurück in Dateien holen (`sudo <node> <installation>/scripts/vault.mjs export --data-dir <datenverzeichnis>`); `remove` entfernt den Vault danach vom Rechner. Einzelheiten: [Status, Update, Export und Entfernen](ssh-access.md#status-update-export-and-removal).

## Prüfung und Grenzen

Linux kann Attribute in privilegierten Namespaces vor einem normalen Benutzer verbergen.
Der aktuelle Linux-Adapter kann deshalb die vollständige Metadatenübernahme auf einen
neuen Inode nicht bestätigen. Vorhandene Dateien sind im Editor für Änderungen am selben
Pfad schreibgeschützt; strikte Überschreib- und geräteübergreifende Aktionen werden vor
der Änderung abgelehnt. **Speichern unter** kann eine unabhängige neue Datei anlegen oder
einen bereits vorhandenen Entwurf retten, macht die Linux-Quelldatei aber nicht
bearbeitbar. Umbenennen und Austauschen auf demselben Inode bleiben möglich.
ZIP-Extraktion wird nur für ein live geprüftes, unverschlüsseltes ext4-Ziel mit eindeutig
bestimmbarer Namensrichtlinie freigegeben; unbekannte Dateisysteme, fehlende Rechte und
verschlüsseltes ext4 werden vor der ersten Ausgabe abgelehnt. Einzelheiten und Grenzwerte
stehen in der [Datei-Explorer-Anleitung](file-explorer.md).

Die Service-Tests prüfen die Linux-Unit, Pfade mit Leerzeichen, Anführungszeichen, Backslashes, Dollar- und Prozentzeichen, private Dateirechte, Konfliktvermeidung sowie Installieren, Status und Stoppen mit einem simulierten Befehlsausführer. Der macOS-LaunchAgent wird weiter geprüft. Diese Änderung wurde auf macOS getestet; ein echter Linux-/systemd-Dienst wurde dabei nicht installiert oder gestartet.

Die Unit verwendet für `ExecStart` den dokumentierten `:`-Präfix gegen Variablenexpansion. In `Environment` sind Dollarzeichen bereits literal; Prozentzeichen werden als systemd-Specifier gesondert maskiert. [systemd.service](https://github.com/systemd/systemd/blob/main/man/systemd.service.xml), [systemd.exec](https://github.com/systemd/systemd/blob/main/man/systemd.exec.xml)

### Optional assistants

Managed assistants use a separate pinned Node runtime on Linux x64 and arm64.
Provisioning is shared with macOS and described in [installation](installation.md#managed-assistant-runtime).
There is no additional systemd service: AgentPier owns the foreground Gateway.
Unsupported platforms fail before downloading. Apple Reminders remains a macOS integration.

A visible agent browser (**Visible browser**, see
[Browser isolation](assistant-gateway.md#browser-isolation)) needs Brave or Chromium
and a display. AgentPier passes `DISPLAY`, `WAYLAND_DISPLAY` and `XDG_RUNTIME_DIR` to
the Gateway when its own environment has them; a systemd user service gets them only
when the desktop session imported them into the user manager
(`systemctl --user import-environment DISPLAY WAYLAND_DISPLAY`). Without a display the
browser runs headless and the agent settings say so. AgentPier does not install Xvfb.
**Install browser** installs a managed Chrome for Testing build (x64 and arm64); it
needs the usual Chromium system libraries (for example `libnss3`, `libgbm1`,
`libasound2`), and the installation names any that `ldd` cannot resolve.

On Ubuntu 23.10 and later, AppArmor restricts unprivileged user namespaces
(`kernel.apparmor_restrict_unprivileged_userns=1`), which Chrome's sandbox needs
outside a distribution package; the installation then reports a blocked sandbox.
AgentPier never switches the sandbox off. Either allow user namespaces for the
managed browser with an AppArmor profile (as root, `/etc/apparmor.d/agentpier-chrome`,
then `apparmor_parser -r /etc/apparmor.d/agentpier-chrome`):

```text
abi <abi/4.0>,
include <tunables/global>

profile agentpier-chrome "/home/*/.local/share/agentpier/clis/.packages/chromium-*/chrome-linux*/chrome" flags=(unconfined) {
  userns,
  include if exists <local/agentpier-chrome>
}
```

(adjust the path to the data directory), or lift the restriction for the whole system
with `sysctl kernel.apparmor_restrict_unprivileged_userns=0` (persisted in
`/etc/sysctl.d/`), which weakens a hardening for every program. Then install again.

The same limit stops other Chromium builds without a setuid sandbox helper, such as an
unpacked Chromium snapshot at `/usr/bin/chromium` (the GitHub Ubuntu 24.04 image ships
one): it aborts with "No usable sandbox!". Google Chrome's package brings the helper and
an AppArmor profile and starts. On Linux AgentPier therefore starts each browser app
once, headless and with the sandbox on, before the agents first need it (at the agent
service's start and when a Hermes agent's settings apply), and remembers the result
until the executable changes; an app that failed is checked again a minute later at
the earliest, so a new AppArmor profile counts after **Restart agent service**. An app
that does not start is passed over for the next one in the order (the managed Chrome for
Testing, Brave, Chromium, then Google Chrome, Edge), for OpenClaw's managed browser and
the Hermes agents' browsers alike. The agent's browser settings then name the app and
the cause: the sandbox is blocked, the executable is missing, or it quits at start
(often missing system libraries), with what to do. With the sandbox blocked: install
Google Chrome (then agents run headless with it, as it is not a separate agent app), or
allow user namespaces for that browser with an AppArmor profile like the one above
(with the browser's path). When no app starts, the agents keep the first one and their
browser tool answers only that the browser is not available.

The assistant runtime installer pins Linux arm64 and x64 packages. The deterministic
native contracts run on Ubuntu x64 in CI (`native-contracts` job), and nightly and
before a release on Ubuntu arm64 too, but Linux assistant
qualification on real hosts, including the systemd `KillMode=process` orphan reclaim,
remains outstanding. Behind a proxy, set the standard proxy variables when running the
installer; they are written into the unit (see [installation](installation.md#managed-assistant-runtime)).
Use the isolated source-checkout
probe in [Assistant Gateway](assistant-gateway.md#qualification-and-diagnostics)
before enabling it on a Linux host. AgentPier's existing Node requirement remains
unchanged; the optional Gateway uses its separately provisioned Node runtime.

### Optional REA

`--with-rea` downloads the pinned Ghidra (the official zip) and JDK on Linux x64 (see
[installation](installation.md) and [managed REA](mcp.md#managed-rea)); REA Core
follows at the next AgentPier start. Linux arm64 has no Ghidra build, so only Core is
installed there. Ghidra's native decompiler needs the usual system libraries;
the installation names any that `ldd` cannot resolve.

### Optional Craft Anything

`--with-craft-anything` requests [Craft Anything](mcp.md#managed-craft-anything) for the
next AgentPier start on Linux x64 and arm64. It shares the pinned Ghidra and JDK with REA
on x64; Linux arm64 has no Ghidra build, so only the Craft Anything CLI is installed
there. The GUI binary in the Linux archive is deleted after unpacking.

### Optional Hermes Agent

`--with-hermes` installs the pinned Hermes Agent runtime on Linux x64 and arm64 as on
macOS (see [installation](installation.md#hermes-agent-runtime)): uv's glibc build
installs its own Python 3.14, so the distribution's Python is not used. About 800 MB
under the data directory; no systemd unit of its own.

### Optional: Android-Geräte

`--with-android-devices` fordert Android-Geräte an (siehe
[Installation](installation.md)): Beim nächsten Start lädt AgentPier den gepinnten
Android Emulator, die Platform Tools und ein System-Image von `dl.google.com` sowie
den scrcpy-Server (734 KB) von `github.com` (leitet auf
`release-assets.githubusercontent.com` weiter). Die
Option gilt als Zustimmung zu Googles Bedingungen, die der Installer ausgibt. Es gibt den
Emulator nur für Linux x64; auf arm64 meldet der Installer `unavailable`. Den Fortschritt,
die Geräte und die Fehlersuche nach Fehlercode zeigt **Geräte** im Menü ([Android-Geräte](devices.md), auf Englisch).

- **KVM.** Der Emulator braucht `/dev/kvm`, les- und schreibbar für den Benutzer, unter
  dem AgentPier läuft. Fehlt die Datei, ist die Hardware-Virtualisierung in der Firmware
  aus oder der Rechner ist eine VM ohne verschachtelte Virtualisierung (auf dem Host
  einschalten, bei Proxmox etwa CPU-Typ `host`). Prüfen: `ls -l /dev/kvm`.
- **Gruppe `kvm`.** Darf der Benutzer `/dev/kvm` nicht öffnen, nimm ihn in die Gruppe auf
  und melde ihn neu an (ein laufender systemd-Benutzerdienst sieht die Gruppe erst nach
  einer neuen Anmeldung oder einem Neustart):

  ```sh
  sudo usermod -aG kvm "$USER"
  ```

- **Pakete.** Der Emulator braucht auch ohne Fenster zwei X11-Bibliotheken:
  `libx11-6` und `libx11-xcb1`. Der Installer installiert sie nur mit
  `--with-android-devices` oder wenn Android-Geräte schon angefordert oder installiert
  sind; ein Server, der sie nie wollte, bekommt keine X-Bibliotheken. Ohne apt oder sudo
  nennt der Installer die Pakete und läuft weiter; dann von Hand:
  `sudo apt-get install libx11-6 libx11-xcb1`. Fehlen sie, endet die Installation der
  Android-Geräte mit `DEVICES_SDK_UNUSABLE`.

### Toolchains für MCP-Pakete

Für MCP-Serverpakete aus npm und PyPI stellt AgentPier eigene, per SHA-256 geprüfte
Toolchains unter `toolchains/` im Datenverzeichnis bereit: Node für npm, uv mit CPython
für PyPI. Quellcode-Builds von PyPI-Paketen (nur mit ausdrücklicher Freigabe) nutzen
den Systemcompiler `cc`/`c++`; unter Linux muss dafür ein C-Compiler installiert
sein. Ältere Toolchain-Versionen, die kein MCP-Paket mehr nutzt, entfernt AgentPier
selbst. Unter Linux wird glibc vorausgesetzt; auf musl-Systemen (z. B. Alpine) meldet
AgentPier `MCP_PACKAGE_TOOLCHAIN_UNAVAILABLE`. Details:
[installation](installation.md#toolchains-for-mcp-server-packages).
