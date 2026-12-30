# AgentBus in AgentPier

AgentPier enthält den lokalen AgentBus von David Kaulig unter `vendor/agentbus/`. Grundlage ist das vom Autor bereitgestellte Archiv `agentbus-main.zip` mit SHA-256 `6bae6fc69f886c9260d8b4a03efe21680815e6026c636c2a4121602e1178f69e`. Die MIT-Lizenz bleibt im Vendor-Verzeichnis erhalten. Enthalten sind die benötigten Laufzeitmodule; die separaten Installationsskripte und privaten Marketplace-Einrichtungen des Archivs werden nicht ausgeführt.

## Verhalten

Neue Claude-Code-, Codex- und OpenCode-Sessions verwenden AgentBus standardmäßig. Der Startdialog erlaubt das Abwählen. Login und reine Shell-Sessions sind ausgeschlossen. Bereits laufende Sessions werden nicht verändert.

Der kanonische Projektpfad bestimmt die Gruppe: Verschiedene CLI-Profile im selben realen Verzeichnis können sich austauschen; andere Projektordner bekommen eine getrennte Registry und Inbox. Daten liegen in `agentbus/projects/<Projekt-Hash>/` im AgentPier-Datenverzeichnis. Es ist kein weiterer Webdienst, Netzwerkport oder global installierter AgentBus erforderlich.

Claude erhält ein temporäres Plugin mit MCP und Lifecycle-Hooks. Codex erhält zusätzliche MCP- und Hook-Startoptionen; vorhandene Hook-Vertrauensentscheidungen bleiben wirksam. Falls Codex neue Hooks zur Prüfung meldet, zeigt AgentPier einen Hinweis auf `/hooks`. OpenCode erhält den MCP-Server in der Inline-Konfiguration des Starts und kein Plugin: AgentPier meldet die Session selbst am Bus an und weckt sie mit einer eingereihten Nachricht an ihren eigenen Server, die einen laufenden Turn nicht unterbricht. Ohne Verbindung zu diesem Server gilt die Session als nicht erreichbar. Die globalen Benutzerkonfigurationen bleiben erhalten.

Codex führt seinen SessionStart-Hook erst mit dem ersten Prompt aus. Eine gestartete oder wiederaufgenommene Codex-Session, die noch auf Eingabe wartet, meldet AgentPier deshalb selbst am Bus an, sobald eine andere Session `peers_list` oder `peer_send` aufruft; Thread und Prozess liest der Server dafür aus der Session selbst. Lässt sich eine laufende Session so nicht anmelden (neue Codex-Session ohne Thread, Hooks warten auf Prüfung), nennt `peers_list` sie als „läuft, aber noch nicht beigetreten“; sie tritt mit ihrem nächsten Prompt bei. Einzelheiten stehen in [docs/agentbus.md](agentbus.md).

In Claude-Code- und OpenCode-Sessions mit AgentBus laufen die beiden nur lesenden Werkzeuge `peers_list` und `inbox_read` ohne Freigabekarte: AgentPier beantwortet ihre Berechtigungsanfrage selbst mit „einmal erlauben“ (im Audit `allow-default`). `peer_send` fragt bei Claude Code weiterhin mit einer Karte. OpenCode fragt im Modus **Standard · Tool-Voreinstellungen** nur, wo die eigenen Regeln es verlangen; im vorausgewählten Modus **Auto · Anfragen automatisch bestätigen** wird ohne Rückfrage bestätigt. Einzelheiten stehen in [docs/inbox.md](inbox.md#remembered-and-default-approvals).

Die Statusseite zeigt nur zugeordnete AgentPier-Sessions. Unter **Nachrichten** lassen sich Projekt und Seite auswählen; die URL erhält diese Auswahl. Je Seite erscheinen 20 Nachrichten mit Absender, Empfänger, Zeitpunkt und Status; Absender und Empfänger tragen den Namen ihrer AgentPier-Session. Eine Seite hinter der letzten zeigt die letzte Seite. Ein Projekt ohne AgentBus-Verlauf zeigt unter **Nachrichten**, dass noch keine Nachrichten vorhanden sind. `In Inbox` bedeutet wartend, `Abgerufen` bedeutet durch die CLI abgerufen, nicht zwingend inhaltlich bearbeitet. Status und Nachrichten werden nicht abgefragt, sondern über den Live-Kanal aktualisiert: AgentPier beobachtet den Projektordner (Queue-Datenbank, Write-Ahead-Log, `peers/`) und meldet jede Nachricht, Abholung und Registrierung; ein Ordner, der sich nicht beobachten lässt, meldet sich stattdessen alle 10 s, und sichtbare Seiten lesen zur Sicherheit alle 60 s neu. Browser-Abfragen verschieben keine Dateien, quittieren keine Nachrichten und wecken keine Agenten. Das native Senden kann hingegen Empfänger wecken und Modellarbeit auslösen. Ein Sendebudget begrenzt solche Ketten; Details stehen unter [Send budget](agentbus.md#send-budget).

## Überprüfung und Korrekturen gegenüber dem Archiv

- Die Claude-Registrierung und das Aufwecken verwenden denselben Socket-Pfad; die abweichenden Feldnamen verhinderten zuvor die Zustellung des Wecksignals.
- Eine dauerhafte, validierte Identitätszuordnung hält Nachrichten nach dem Abmelden beider Teilnehmer sichtbar, solange die zugehörigen AgentPier-Sessions bestehen.
- Codex-Weckaufrufe verwenden ausführbare Datei und Profil des Empfängers. Zugangsdaten des Senders werden nicht in dessen Prozessumgebung übernommen.
- Ein fehlgeschlagenes Wecksignal macht eine bereits dauerhaft gespeicherte Nachricht nicht nachträglich zu einem scheinbar fehlgeschlagenen Versand.
- OpenCode nennt in jedem MCP-Aufruf die aufrufende Unterhaltung; Aufrufe von Subagents werden abgelehnt, und eine ältere Unterhaltung derselben Session wird nicht geweckt.

`tests/agentbus.test.js` prüft dies mit temporären Profilen, Nachrichten, Prozess-Fixtures und lokalen Test-Sockets. Browser-Tests prüfen Anzeige, URLs, Projektwechsel und Pagination ohne schreibende Bus-Aufrufe. Es wurden keine echten Modellaufträge oder Nachrichten an vorhandene Benutzer-Sessions ausgelöst.

## Grenzen und Aufbewahrung

Die Verlaufsansicht prüft maximal 5.000 Dateien pro Anfrage und zeigt beim Erreichen dieser Grenze einen Hinweis. Unbekannte, beschädigte oder nicht zu den eigenen registrierten Teilnehmern gehörende Datensätze werden nicht angezeigt. Entfernte AgentPier-Sessions werden nicht mehr als Teilnehmer angeboten; die Anzeige ist kein unabhängiges Langzeitarchiv.

AgentBus-Dateien und die CLI-Prozesse überstehen einen Neustart des Webdienstes. Die CLIs erreichen `agentpier_agentbus` über die [Session-Tools-Tür](mcp.md#session-tools-door) per URL; sie lauscht nach dem Neustart wieder am selben Port. Ein Neustart des Rechners beendet die Prozesse. AgentPier startet gestoppte Modellläufe nicht automatisch neu. Die Trennung dient der korrekten Projekt-/Profilzuordnung und ersetzt keine Betriebssystem-Isolation zwischen Programmen desselben Benutzers.
