# AgentPier

**Deine Coding-CLIs und persönlichen Agenten, auf deinem eigenen Rechner.**

Selbst gehosteter Arbeitsbereich für Coding-CLIs (Codex, Claude Code, OpenCode) und
dauerhafte persönliche Agenten. Native Terminals und Chat auf Desktop und Handy,
Pipelines mit Review und Agenten, die als Team arbeiten.

[English](README.md) · [Dokumentationsübersicht](docs/README.md) ·
[Mitwirken](CONTRIBUTING.md) · [Sicherheit](SECURITY.md) · [Lizenz](LICENSE)

Die Anleitungen unter `docs/` sind überwiegend auf Englisch.

![Eine geteilte Ansicht mit einem Claude-Code-Terminal, einem Codex-Session-Chat und einem Agenten-Chat nebeneinander](docs/screenshots/split-view-desktop.png)

<img src="docs/screenshots/agentpier-agent-chat-phone.png" alt="Ein Agenten-Chat auf einem Handy" width="260">

## Was du bekommst

- **Startseite:** auf einen Blick, was läuft und was dich braucht: Fragen, Freigaben und
  Probleme des Rechners zuerst, Sessions mit Zustand, CPU und RAM, Agenten, die
  letzten Pipeline-Läufe, ein Live-Systemstatus und deine Tools, mit Filtern und Suche
  für lange Listen ([Startseite](docs/system-status.md#start-page), auf Englisch).
- **Plan-Limits:** wie viel jeder Claude-Code- und Codex-Account von seinem Plan
  verbraucht hat, wann das Limit zurückgesetzt wird und ob es bis dahin reicht
  ([Plan-Limits](docs/system-status.md#plan-limits), auf Englisch).
- **Native CLI-Sessions:** echte tmux-Terminals mit Anmeldung, Modellen und
  Rückfragen der jeweiligen CLI, dazu eine Chat-Ansicht, die Antworten schon beim
  Schreiben zeigt, sie auf Klick
  [stoppt](docs/chat-observability.md#stopping-the-answer-itself), die eigenen Slash-Befehle, Skills und Plugin-Befehle der CLI
  ergänzt, sich auf dem Handy wiederherstellt und Diktat annimmt, dazu ein Tab
  „Änderungen“ zum Prüfen des Arbeitsverzeichnisses mit Kommentaren an den Agenten
  ([Anleitung](docs/diff-review.md), auf Englisch;
  [Slash-Befehle](docs/native-chat-delivery.md#slash-command-completion),
  [Live-Aktualisierung](docs/native-chat-delivery.md#live-chat-updates),
  [Neu laden und fortsetzen](docs/session-reload.md),
  [Nachrichten auf dem Handy](docs/mobile-delivery.md),
  [Diktat](docs/assistant-gateway.md#live-dictation-in-the-chats)).
- **Control Room** steht unter Eingang und zeigt Autopilot-Aufträge aus allen Projekten. Ein neuer Auftrag öffnet eine reguläre Coding-Session für die Auftragsklärung. Startest du Composer ausdrücklich für einen Auftrag in einer bestehenden Git-Projektsession, erscheint er hier und du arbeitest im selben Chat weiter. Verfolge den Batch-Plan, beantworte Rückfragen in der Session und öffne verknüpfte Pipeline-Läufe. Die Freigaben für Umsetzung und Merge gelten pro Auftrag und sind anfangs ausgeschaltet. Siehe [Autopilot-Aufträge](docs/autopilot-orders.md) (auf Englisch).
- **Eingang:** alle Fragen und Freigaben der CLIs, Pipeline-Gates und Anfragen deiner
  Agenten, die auf dich warten, mit Live-Zähler an einer Stelle beantwortet;
  Claude-Code-Freigaben bieten „Dauerhaft erlauben“ pro Account und zeigen Pläne vor
  der Freigabe ([Eingang](docs/inbox.md#claude-code-approvals-and-plans)). Freigaben der
  CLIs lassen sich für eine Session oder ein Projekt merken, und nur lesende Befehle wie
  `git status` fragen nie ([gemerkte Freigaben](docs/inbox.md#remembered-and-default-approvals)).
- **Schnellsuche:** ⌘K (macOS) oder Strg+K, am Handy die Such-Schaltfläche, findet
  Sessions nach Name, Projekt, CLI oder Account, Projekte, Agenten und ihre Chats,
  Pipeline-Läufe und -Definitionen, Einträge im Eingang, jede Seite und Einstellung
  und Aktionen wie **Neue Session**, **Lauf starten** und **Eingang öffnen**; auch
  Tippfehler treffen, zuletzt Geöffnetes steht oben, und ein eingeschränkter Benutzer
  findet nur die eigenen Agenten
  ([UI-Leitfaden](docs/ui-guide.md#sidebar-menu-and-search), auf Englisch;
  [Screenshot](docs/screenshots/search-desktop.png)).
- **Geteilte Ansichten:** zeigen bis zu sechs Sessions und Agenten-Chats nebeneinander,
  in einem Fenster breiter als 1150 px; eine Ansicht entsteht mit **+** in der
  Seitenleistengruppe **Ansichten** oder durch Ziehen eines zweiten Eintrags auf eine
  Session oder einen Agenten-Chat. Bereiche teilen, ersetzen, verschieben und in der
  Größe ändern geht per Drag and Drop; die Ansichten bleiben auf dem Host gespeichert
  ([Ansichten](docs/views.md), auf Englisch;
  [Screenshot](docs/screenshots/split-view-desktop.png)).
- **Pipelines mit Review:** wiederverwendbare Profile, isolierte Git-Worktrees,
  parallele Reviewer mit zusammengeführtem Ergebnis, begrenzte Review-Schleifen, Prüfungen, ein Risiko-Gate für heikle Pfade, ein Token-Budget je Lauf, eine Warteschlange je Projekt mit Limit für gleichzeitige Läufe, Zeitpläne, die eine Pipeline zu einer Uhrzeit starten, und
  menschliche Freigabe, Zeilenkommentare zu den Änderungen eines Laufs, die mit der Rückmeldung am Gate zurückgehen,
  ein abgeschlossener Lauf, der mit ihnen an eine gewählte Stufe zurückgeht,
  dazu eine eingebaute Software-Fabrik von der Spezifikation bis zum Pull Request
  ([Pipelines](docs/pipelines.md#software-factory)). Unter **Aktive Pipelines** in der Seitenleiste stehen Läufe, die auf deine Entscheidung warten, ganz oben.
- **Projekt löschen:** Der Owner löscht ein Projekt samt Ordner von der Festplatte, nach einer Prüfung, die bei laufenden Sessions, Läufen und Prozessen blockiert und vor ungesicherter Git-Arbeit warnt, oder entfernt ein Projekt, dessen Ordner fehlt, aus AgentPier ([Projektseite](docs/memory.md#deleting-a-project)).
- **Tickets:** der Tab **Tickets** eines Projekts listet offene GitHub-Issues und
  Plane-Work-Items, startet eines als Session oder Pipeline-Lauf, setzt es auf „In
  Arbeit“ und zeigt es an der Session oder am Lauf, oder startet mehrere als Folge, die
  AgentPier nacheinander abarbeitet: Es beobachtet jeden Pull Request bis zum Merge,
  fordert Korrekturen an und merged ihn, wenn erlaubt. Label-Regeln stellen jedes
  Ticket mit einem Label von selbst in diese Folge
  ([Ticketquellen](docs/ticket-sources.md), auf Englisch).
- **Agenten und Teams:** dauerhafte Agenten in [festen Gruppen](docs/agents.md#agent-groups) (auf Englisch), deren Teammitglieder bei ihrem Lead bleiben; Leads fragen ihre Mitglieder und
  ihnen Aufgaben übergeben, auf Anfrage, als Vorschlag oder selbstständig, und ihre
  Projektordner, Coding-Projekte und MCP-Server mit ihnen teilen oder bei ihnen
  Routinen anlegen, die an sie zurückberichten, benannte Gruppen dauerhafter
  Mitglieder, die eine Aufgabe parallel bearbeiten und deren Ergebnisse der Lead einmal
  zusammenfasst, Mitglieder, die sich untereinander
  abstimmen und ihrem Lead berichten, Agency-Agenten
  als Vorlagen für Agenten und Mitglieder, Arbeitsziele, mit denen ein Agent weiterarbeitet, bis die Aufgabe erledigt ist, Denkstufe, Schnellmodus und Ersatzmodelle je Agent ([Modellverhalten](docs/agents.md#model-behaviour), auf Englisch), nächtliches Träumen (Dreaming) auf Wunsch, das das Gedächtnis jedes Hermes-Agenten ordnet, auf Wunsch ein Memory-Wiki, das ein OpenClaw-Agent aus seinen Notizen führt und du liest ([Memory-Wiki](docs/agents.md#capabilities), auf Englisch), auf Wunsch eine semantische Gedächtnissuche, mit der OpenClaw-Agenten Notizen über ein lokales Embedding-Modell nach ihrer Bedeutung finden, ohne dass etwas den Computer verlässt ([semantische Gedächtnissuche](docs/agents.md#semantic-memory-search), auf Englisch), die Tokens und, wo das Modell einen Preis hat, die Kosten jedes OpenClaw-Agenten und Chats ([Verbrauch](docs/agents.md#usage), auf Englisch), Hooks, mit denen Monitoring und andere Systeme einen Agenten wecken, mit @-Erwähnungen, Telegram, Skills (mitgelieferte und ein Skill-Katalog des Eigentümers, jeder Skill wird vor der Installation geprüft; dazu Skills, die ein Agent selbst lernt, wo du das einschaltest), Routinen, Check-ins,
  Dateien in beide Richtungen, eine Pinnwand, auf der der Agent Dateilisten zum Lesen, Ansehen und Prüfen für dich führt ([Pinnwand](docs/agents.md#pinboard)), interaktive Karten wie ein Essensplan zum Abhaken oder eine Statusübersicht ([Agent-Karten](docs/agents.md#agent-cards)), über ChatGPT erstellte Bilder, ein freihändiger Sprechmodus, der Gesprochenes sendet und die Antwort vorliest ([Sprechmodus](docs/assistant-gateway.md#talk-mode), auf Englisch), PDFs gelesen mit dem eigenen Modell des Agenten (oder einem optionalen Ersatzmodell), Lese- oder Schreibzugriff auf Projektordner und GitHub
  über deine Tokenprofile, Projekte, die sie für neue Arbeit selbst anlegen, sowie Coding-Sessions, die sie selbst in eigenen Worktrees starten und steuern und deren Rückfragen sie an dich eskalieren; beendete eigene Sessions können sie löschen ([Agenten](docs/agents.md), [Coding-Sessions](docs/assistant-workflows.md#coding-sessions), auf Englisch).
- **Benutzer:** Familienmitglieder melden sich mit eigenem Passwort an und chatten
  privat mit eigenen oder geteilten Agenten, gesperrt für Shell, Coding und den Rest
  deines Arbeitsbereichs; ihre Chats liest du nur, wenn du es einschaltest
  ([Benutzer](docs/users.md), auf Englisch).
- **Zentrale MCP-Server:** einen Server einmal anlegen und an Agenten und deine
  Coding-CLIs binden, mit OAuth-Anmeldung aus AgentPier und eigenen Ordnern je Agent
  für lokale Server; den Reverse-Engineering-Server REA installiert AgentPier mit einem
  Klick samt Ghidra, JDK und Frida ([MCP](docs/mcp.md),
  [verwaltetes REA](docs/mcp.md#managed-rea)); Craft Anything, ein zweites
  Analysewerkzeug im eingeschränkten Modus, wird genauso installiert, siehe
  [verwaltetes Craft Anything](docs/mcp.md#managed-craft-anything); eine Session erhält
  beide nur, wenn du sie unter **Neue Session › Erweiterungen** einschaltest
  ([je Session gewährt](docs/mcp.md#rea-and-craft-anything-per-session)); die Seite
  **Craft Anything** lässt danach eine App oder Website, auch aus
  Screenshots, als neues Projekt nachbauen, mit Fragen in deinem Posteingang, auch
  von deinen Sessions und Agenten gestartet ([Craft Anything](docs/craft.md), auf
  Englisch).
- **SSH und SFTP:** SSH- und SFTP-Hosts mit fixiertem Host-Schlüssel (SFTP mit
  Passwort oder Schlüssel), die Coding-CLIs und Agenten nutzen, mit Freigaben für
  Änderungen und Löschungen, Ordnerübertragungen, Synchronisieren und
  Live-Aktivitätszeilen; Coding-Sessions erreichen ihre Hosts nur mit einfachem
  `ssh <alias>`, `scp`, `sftp`, `rsync`, `git` und Tunneln über einen eigenen
  SSH-Agenten, der den Schlüssel in AgentPier behält, ebenso Agenten mit Shell-Zugriff
  für ihre vertrauten Hosts;
  Agenten können einen neuen SSH-Zugang vorschlagen,
  den du nach Prüfung seines Hostschlüssels bestätigst ([SSH](docs/ssh-access.md),
  [einfaches SSH](docs/ssh-access.md#plain-ssh-from-coding-sessions),
  [einfaches SSH für Agenten](docs/ssh-access.md#plain-ssh-from-agents),
  [SFTP](docs/sftp-access.md)).
- **Vorschauen:** Coding-Sessions und Agenten öffnen ihren Dev-Server oder SSH-Tunnel
  als Link in deinem Browser über AgentPier, mit eigenem Port aus einem einstellbaren
  Bereich, lokal, über Tailscale und im Netzwerkmodus erreichbar, nur für den
  angemeldeten Besitzer ([Vorschauen](docs/previews.md), auf Englisch).
- **Android-Geräte:** emulierte Android-Telefone auf dem Host (Googles Android
  Emulator, macOS mit Apple Silicon und Linux x64 mit KVM), mit einem Klick installiert
  und unter **Geräte** im Menü angelegt, gestartet,
  zurückgesetzt und gelöscht, innerhalb der Limits, die du setzt. Coding-Sessions,
  denen du ein Gerät zuweist (in **Neue Session** oder in der Session unter
  **Android-Geräte**), und Agenten, denen du eines zuweist (auf der Seite **Geräte**
  oder in den Einstellungen des Agenten unter **Zugriffe › Android-Geräte**), sehen es an, bedienen es, installieren
  und starten Apps, öffnen URLs und lesen Logs über ihre AgentPier-Werkzeuge; ein
  leitender Agent kann ein Gerät für eine Aufgabe an ein Teammitglied weitergeben. Du
  siehst einem Gerät live zu, einen Klick vom Chat des Agenten oder von der Session
  entfernt, und übernimmst es, um selbst zu tippen, zu wischen und Text einzugeben,
  auch wenn ein Agent oder eine Session dich darum bittet. Echte Android-Telefone funktionieren
  genauso: Schließe eines an einen Mac oder Linux-Computer an, kopple diesen Computer
  unter **Geräte › Computer** mit einem Befehl und füge das Telefon für Agenten und
  Sessions hinzu. Ein gekoppelter Mac mit Xcode bietet auch seine iOS-Simulatoren an:
  Füge die vorhandenen hinzu, oder lass AgentPier dort eigene anlegen. Mit deinem
  bezahlten Apple-Entwicklerkonto in Xcode bietet er auch die per Kabel
  angeschlossenen iPhones an, nur zur Nutzung
  ([Android-Geräte](docs/devices.md),
  [Telefone an anderen Computern](docs/devices.md#phones-on-other-computers),
  [iOS-Simulatoren auf einem Mac](docs/devices.md#ios-simulators-on-a-mac),
  [iPhones an einem Mac](docs/devices.md#iphones-on-a-mac), auf Englisch).
- **Browser für Coding-Sessions:** benannte Browser unter **Browser** im Menü, jeder mit
  eigenem, dauerhaftem Profil, die Coding-Sessions über ihre AgentPier-Werkzeuge
  bedienen: Seiten öffnen, als nummerierte Elemente lesen, klicken, ziehen, tippen und
  Dateien aus dem Arbeitsordner hochladen. Weise einen Browser einem Projekt zu (jede
  Session, die du dort startest, darf ihn nutzen) oder einer einzelnen Session; ein
  Browser wird von einer Session zur Zeit genutzt. Du siehst ihm live zu und übernimmst
  ihn, um dich selbst anzumelden, und die Session erfährt, wenn du ihn zurückgibst.
  AgentPier spricht nur über eine Pipe mit dem Browser, kein anderer Prozess kann sich
  mit ihm verbinden ([Browser](docs/browsers.md), auf Englisch).
- **Secrets:** benannte Geheimnisse, etwa API-Tokens, die du Agenten und
  Coding-Sessions als Datei zuweist, nie als Umgebungsvariable
  ([Secrets](docs/secrets.md), auf Englisch).
- **E-Mail für Agenten:** IMAP/SMTP-Postfächer (Gmail mit App-Passwort oder jedes
  andere) unter **Zugänge › E-Mail-Zugänge**, die Agenten mit der Stufe **Lesen** oder
  **Lesen und senden** aus **Zugriffe › E-Mail** nach neuen E-Mails durchsehen, lesen,
  sortieren und für die sie Entwürfe speichern; sie durchsuchen auch den Text von PDF-
  und Office-Anhängen, speichern, versenden und leiten Anhänge weiter, und eine geführte
  Gmail-Einrichtung begleitet dich durch das App-Passwort; eine E-Mail geht nur nach deiner
  Freigabe im Chat, im Eingang oder in Telegram hinaus oder an Empfänger, die du unter
  **Ohne Rückfrage senden an** erlaubt hast ([E-Mail](docs/mail.md), auf Englisch).
- **Einkaufen für Agenten:** Agenten mit **Einen Browser nutzen** und
  **Informationen merken**, auch Teammitglieder und Agenten mit eigenem Telegram-Bot,
  suchen Angebote und Elektronikbauteile bei Amazon und AliExpress, stellen Warenkörbe
  für ein Projekt zusammen und kaufen mit den Shop-Anmeldungen, die du über
  **Übernehmen** im Browser eingerichtet hast, nur nach deinem Ja in deinem eigenen
  Chat oder einem Dauerauftrag, den du dort gegeben hast. Ein Schalter pro Agent
  schaltet das ab; Agenten von Benutzern kaufen nie ein. Geschützt wird das durch die
  Anweisungen des Agenten, nicht durch AgentPier ([Einkaufen](docs/shopping.md), auf
  Englisch).
- **Zugänge:** Modell-Zugänge (Provider-Zugänge für OpenRouter, Z.ai, Azure OpenAI,
  lokale Modelle mit Ollama oder llama.cpp und jeden kompatiblen Endpunkt sowie ChatGPT
  für Agenten), Dienste für
  Agenten, MCP-Server, SSH/SFTP-Zugänge, E-Mail-Zugänge, Geheimnisse und
  GitHub-Zugänge an einer Stelle, einmal angelegt und dort gewährt, wo sie gebraucht werden, jeweils mit
  **Benutzt von** ([Provider](docs/providers.md)), dazu Ticketquellen (Plane) für den Tab **Tickets** eines Projekts. Native CLI-Accounts, Skills,
  Plugins und Unteragenten liegen unter **CLIs & Erweiterungen**
  ([geteilte CLI-Erweiterungen](docs/shared-cli-extensions.md), auf Englisch).
- **Dateien und Wissen:** ein Datei-Explorer, der auch Audio und Video abspielt, private Artifacts, gemeinsames
  Projektwissen und AgentBus zwischen Sessions ([Dateien](docs/file-explorer.md),
  [Artifacts](docs/artifacts.md), [Projektwissen](docs/memory.md),
  [AgentBus](docs/agentbus-integration.md)).
- **Sessions und Agenten sprechen miteinander:** eine Coding-Session kann Agenten
  fragen und ihnen etwas mitteilen, und Agenten können freigegebenen Sessions
  schreiben, mit Limits ([Anleitung](docs/session-agent-talk.md), auf Englisch).
- **Mods:** eine Coding-Session, gestartet mit **AgentPier-Mods schreiben und
  einreichen**, schreibt einen kleinen Mod für AgentPier, etwa Erinnerungen, die eine
  Session wecken, oder eine Seite mit Kurznotizen samt Knopf neben der Chat-Eingabe; er
  läuft erst, wenn du ihn auf der Seite **Mods** freigibst, als eigener Prozess mit den
  Berechtigungen, die du gesehen hast, und sein Web-Teil in deinem Browser
  ([Anleitung](docs/mods.md), auf Englisch).
- **Fürs Handy gemacht:** Installation als App, Push-Benachrichtigungen sowie
  Wiederherstellung von Zustellung und Uploads
  ([Benachrichtigungen](docs/notifications.md),
  [Wiederherstellung auf dem Handy](docs/mobile-recovery.md)).
- **Betrieb:** Sicherungen, Updates über die Kanäle Stable und Preview, ein
  Aktivitätsprotokoll und ein Systemstatus auf der Startseite mit Speicher, CPU und
  RAM, dem Anteil von AgentPier, einer Warnung bei knappem Speicherplatz und dem
  Aufräumen alter Update-Sicherungen, Verläufe und Agenten-Abhängigkeiten
  ([Sicherungen](docs/backups.md), [Release-Kanäle](docs/release-channels.md),
  [Systemstatus](docs/system-status.md)).

## Voraussetzungen

- macOS 14 oder neuer (Apple Silicon oder Intel) oder Linux auf x64 oder arm64. Intel-Macs werden unterstützt, die vollständige native Agenten-Qualifikation deckt aber nur Apple Silicon und Linux ab.
- Node.js `^24.22.1 || >=26.12.1` (24.22.1+ oder 26.12.1+; Node 22, 23 und 25 werden nicht unterstützt; in Release-Paketen enthalten), Git, tmux und OpenSSH 8.9 oder neuer.
- Optional: Tailscale für den Fernzugriff und ein Chromium-basierter Browser für das
  Browser-Tool der Agenten (Brave oder Chromium für sichtbare Browserfenster der
  Agenten; AgentPier kann dafür mit einem Klick ein verwaltetes Chrome for Testing
  installieren).
  Private Netzwerkzugriffe für alle Agent-Browser kann der Besitzer ausdrücklich
  freigeben; siehe [Browser-Isolation](docs/assistant-gateway.md#browser-isolation).
- Mindestens eine Coding-CLI oder ein Modell-Provider. Provider-Accounts und ihre
  Kosten liegen bei dir.

## Installation

**macOS oder Linux (Debian, Ubuntu), Installationsskript.** Installiert die
Voraussetzungen und den Anmeldedienst; unter Linux einen systemd-Benutzerdienst, der
beim Booten ohne Anmeldung startet:

```sh
curl -fsSL https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier/releases/latest/download/install-agentpier.sh | sh
```

**macOS, Homebrew:**

```sh
brew install ranger-marketing-vertriebs-gmbh/tap/agentpier-installer && agentpier-install
```

Beide öffnen AgentPier unter **http://127.0.0.1:4380**; ist der Port belegt, fragt der Installer nach einem freien oder nimmt `--port`. Optionen:
[Installationsanleitung](docs/installation.md#one-command-installation-on-macos), für
Linux [Installation mit einem Befehl unter Linux](docs/installation.md#one-command-installation-on-linux).
Andere Linux-Distributionen installieren ein Release-Paket aus einem Checkout mit
`sh scripts/install.sh --archive <Paket> --service`. Siehe die
[Linux-Anleitung](docs/linux.md) und die
[genauen Befehle](docs/operations.md#installer-and-exact-commands). Danach
listet `agentpier --help` die Befehle für den Server, etwa `agentpier tailscale`;
fehlt `~/.local/bin` im `PATH` der Login-Shell (zsh auf macOS), trägt der Installer
es in dein Shell-Profil ein, außer mit `--no-path-change`
([Befehle](docs/installation.md#commands-of-a-one-command-installation)).

**Aus dem Quellcode (macOS oder Linux):**

```sh
git clone https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier.git
cd agent-pier
npm ci
npm run build
npm start
```

## Erste Schritte

1. Öffne **http://127.0.0.1:4380** und lege den Benutzer des Arbeitsbereichs an.
   Spätere Besuche brauchen die [Anmeldung](docs/login.md). Erledige das, bevor du
   den Zugriff freigibst. Schaltest du vorher den Netzwerkmodus ein, fragt das Formular
   zusätzlich nach einem einmaligen Einrichtungscode: `agentpier setup-code` (im
   Source-Checkout `npm run setup-code`) zeigt ihn auf dem AgentPier-Rechner ([Anmeldung](docs/login.md#einrichtungscode-im-netzwerkmodus)).
2. Öffne das **Menü** der Seitenleiste (Gruppe **Einrichten**): Melde dich unter
   **CLIs & Erweiterungen › Accounts** bei einer Coding-CLI an oder lege unter
   **Zugänge › Modell-Zugänge** einen Provider-Zugang an. Fehlende CLIs lassen sich in
   der Übersicht oder unter **CLIs & Erweiterungen › Installation** installieren.
   **Suchen** (⌘K oder Strg+K) findet jede Session, jedes Projekt, jeden Lauf, jede
   Seite, jeden Agenten und jede Aktion, auch unter ihrem alten Namen.
3. Wähle **+** in der Gruppe **Sessions** der Seitenleiste (am Handy **+ › Session** in
   der Kopfzeile), eine CLI, einen Account und einen Projektordner und starte. Beim
   nächsten Mal wählt der Dialog die zuletzt gestartete CLI, ihren Account und den
   Ordner vor. Ohne solche Wahl bevorzugt er einen von AgentPier verwalteten Account vor
   dem Account **Lokal**, der die eigene CLI-Anmeldung und die Einstellungen dieses
   Computers nutzt. Das
   native Terminal übernimmt CLI-Anmeldungen und Menüs; der Chat zeigt den
   gespeicherten Verlauf. Solange die Anmelde-Session eines Accounts offen ist, startet
   keine andere Session dieses Accounts: Der Dialog nennt die Anmelde-Session und bietet
   **Anmelde-Session beenden** an.
4. Optional: Öffne **Agenten** im **Menü**, wähle **Agenten aktivieren** und lege mit
   **Neuer Agent** einen an ([Agenten-Anleitung](docs/agents.md)).

Deutsch oder Englisch wählst du unter
**Einstellungen › Allgemein › Sprache**. Wenn der Webserver stoppt,
laufen die CLI-Sessions weiter; beende eine Session in der Oberfläche, um ihren
CLI-Prozess zu beenden.

## Aktualisieren

Installierte Versionen aktualisierst du unter
**Einstellungen → Betrieb → Updates**, über den Kanal **Stable** oder **Preview**
([Release-Kanäle](docs/release-channels.md)). Startet die neue Version nicht, kehrt
AgentPier zur vorherigen zurück. Coding-CLIs aktualisierst du in der Übersicht
([CLI-Updates](docs/cli-updates.md)); ein von AgentPier installiertes CLI unter seiner
Mindestversion startet erst nach dem Update wieder Sessions, und eine laufende Session
mit älterem CLI weist im Chat darauf hin und zeigt, wie du es aktualisierst. OpenCode
wird ab Version 2.7.0 unterstützt; OpenCode 1 startet nicht mehr, und AgentPier
kopiert dessen Daten, bevor OpenCode 2 sie zum ersten Mal benutzt
([Umstieg von OpenCode 1](docs/cli-updates.md#opencode-2), auf Englisch). Ein
Quellcode-Checkout wird mit `git pull`,
`npm ci` und `npm run build` aktualisiert
([Aktualisieren](docs/installation.md#6-updating)).

> **Upgrade von 1.x**
>
> - Nach dem Update gibt es keinen Rollback auf 1.x, und mit 2.0 erstellte Sicherungen
>   lassen sich unter 1.x nicht wiederherstellen. Erstelle vor dem Update eine
>   Sicherung, falls du zurückwechseln willst.
> - Melde dich einmal neu bei OAuth-MCP-Servern an, die du aus verwalteten
>   Codex-Accounts nutzt.
> - Lead-Agenten fragen ihre Mitglieder und geben ihnen Aufgaben jetzt ohne
>   Freigabe-Rückfrage.
> - Einstellungen sind umgezogen: geteilte Zugangsdaten liegen unter **Zugänge**,
>   CLI-Accounts und Erweiterungen unter **CLIs & Erweiterungen**, der Agentendienst
>   unter **Agenten › Laufzeit**, der Rest in den Tabs der Einstellungen; alte Links
>   funktionieren weiter.
> - Sicherungen kopieren CLI-Profile nach Allowlist, enthalten Verläufe (Sessions,
>   Chats und AgentBus-Nachrichten von AgentPier sowie CLI-Verläufe) nur verschlüsselt
>   mit Passphrase, und wiederhergestellte Hook-Skripte brauchen erneut `chmod +x`.
>
> Details: [Upgrading from 1.x](docs/installation.md#upgrading-from-1x).

## Anleitungen

Die [Dokumentationsübersicht](docs/README.md) listet alle Anleitungen.

| Bereich    | Anleitungen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nutzen     | [Eingang](docs/inbox.md) · [Ansichten](docs/views.md) · [Provider](docs/providers.md) · [Pipelines](docs/pipelines.md) · [Tickets](docs/ticket-sources.md) · [Dateien](docs/file-explorer.md) · [Artifacts](docs/artifacts.md) · [Vorschauen](docs/previews.md) · [Browser](docs/browsers.md) · [MCP](docs/mcp.md) · [SSH](docs/ssh-access.md) · [SFTP](docs/sftp-access.md) · [E-Mail](docs/mail.md) · [Einkaufen](docs/shopping.md) · [Secrets](docs/secrets.md) · [Benachrichtigungen](docs/notifications.md) |
| Agenten    | [Agenten](docs/agents.md) · [Benutzer](docs/users.md) · [Workflows](docs/assistant-workflows.md) · [Modell-Zugänge](docs/assistant-model-connections.md) · [Runtime-Updates](docs/assistant-runtime-updates.md)                                                                                                                                                                                                                                                                                                  |
| Betreiben  | [macOS](docs/installation.md) · [Linux](docs/linux.md) · [Fernzugriff](docs/remote-access.md) · [Sicherungen](docs/backups.md) · [Betrieb](docs/operations.md) · [Systemstatus](docs/system-status.md) · [Sandbox](docs/sandbox.md)                                                                                                                                                                                                                                                                              |
| Entwickeln | [Architektur](docs/architecture.md) · [UI-Leitfaden](docs/ui-guide.md) · [Einstellungsmuster](docs/settings-pattern.md) · [Tests](docs/testing.md) · [Frontend](web/README.md) · [Mitwirken](CONTRIBUTING.md)                                                                                                                                                                                                                                                                                                    |

## Daten und Sicherheitsgrenzen

AgentPier ist ein vertrauenswürdiger persönlicher Arbeitsbereich, keine
Isolationsgrenze zwischen Benutzern. Die Daten liegen bei einem Quellcode-Checkout
in `.data/` und bei einer macOS-Installation in
`~/Library/Application Support/AgentPier` (unter Linux `~/.local/share/agentpier`).
Sie enthalten Zugangsdaten, Profile,
Session-Metadaten und Unterhaltungen mit privaten Dateirechten, sind aber nicht
verschlüsselt gespeichert. Unter macOS gehört dazu auch die Anmeldung eines
Claude-Code-Accounts mit eigenem Profil: Sie liegt als Datei im Ordner des Accounts,
nicht im Schlüsselbund, damit Sandbox-Sessions sie nutzen können
([Details](docs/sandbox.md#what-claude-code-and-codex-need-in-a-sandbox)). Die Anmeldung schützt den Web-Arbeitsbereich;
[Fernzugriff](docs/remote-access.md) erklärt Tailscale Serve und den Netzwerkmodus.
Über Tailscale antworten die Seiten nur Geräten mit Tailscale-Anmeldung aus deinem
Tailnet; der MCP-Endpunkt, Agent-Hooks und Gerätebrücken bedienen auch getaggte Geräte. Tailscale
Funnel wird überall abgewiesen.
[Benutzer](docs/users.md), die du anlegst, erreichen nur ihre eigene Oberfläche und
die Chats ihrer Agenten, nie deinen Arbeitsbereich, deine Dateien oder Einstellungen;
Betriebssystembenutzer und Daten bleiben deine.

Coding-CLIs und Agenten laufen als dein Betriebssystembenutzer. Die optionale
[nono-Sandbox](docs/sandbox.md) begrenzt nur CLI-Sessions, keine Agenten. Ein Agent
mit Shell-Zugriff arbeitet mit deinen Anmeldungen, Dateien und Schlüsseln; lokale
MCP-Server führen Befehle auf dem Host aus; der eigene Telegram-Bot eines Agenten
antwortet den Personen, die du zulässt; und Fragen und Aufgaben eines Lead-Agenten
laufen ohne Freigabe bei seinen Mitgliedern. Siehe [SECURITY.md](SECURITY.md).
Verwaltete private SSH-Schlüssel, SFTP-Passwörter, die Passwörter der E-Mail-Konten von
Agenten, die Tokens der GitHub-Verbindungen,
die API-Schlüssel der Provider-Zugänge, der eigene OpenRouter- oder Z.ai-Schlüssel
eines Accounts, die API-Tokens von Plane-Verbindungen,
Telegram-Kanälen und der Stimme des Sprechmodus sowie die Bot-Tokens der eigenen Bots
von Agenten, der Deepgram-Schlüssel, der Brave-Search-Schlüssel sowie die Header-Werte und
OAuth-Logins entfernter MCP-Server sind Dateien, die sie lesen können,
außer du richtest den optionalen [SSH-Key-Vault](docs/ssh-access.md#ssh-key-vault) ein
(auf Englisch): einen Dienst unter einem eigenen Systembenutzer, der sie verwahrt, mit
den Schlüsseln nur signiert, sich selbst bei SFTP- und Mail-Servern anmeldet und Anfragen, die
ein Token brauchen, selbst sendet (Sessions und Agenten nutzen GitHub und ihre
Modell-Provider, Agenten ihre Bots, die Spracherkennung und die Brave-Suche über einen
Vermittler in AgentPier, und die Coding-CLIs und Agenten erreichen solche MCP-Server
über AgentPiers MCP-Proxy; solche OAuth-Logins erneuert der Vault selbst), sodass
Sessions und Agenten Schlüssel, Passwörter und Tokens im Key-Vault nicht lesen können.
Der ChatGPT-Login für Agenten bleibt eine Datei. Die Schlüssel von CLI-Accounts,
die die API des CLI-Herstellers selbst nutzen (Anthropic, OpenAI), bleiben Dateien.
Ab Vault-Protokoll 10 antwortet der Vault nur Aufrufern, die den Zugangsschlüssel von AgentPier vorweisen; Sessions in der Sandbox können ihn nicht lesen, außer ihr Arbeitsverzeichnis oder Sandbox-Profil umfasst das Datenverzeichnis. Jeder Prozess
deines Benutzers ohne Sandbox kann diesen Schlüssel aber lesen und weiterhin jeden
Schlüssel, jedes gespeicherte SFTP- oder E-Mail-Passwort und jedes Token über den Vault
nutzen, unabhängig davon, was ihm freigegeben ist.

## Entwicklung

```sh
npm ci
npm run check
npx playwright install chromium webkit
npm run test:e2e
AGENTPIER_TEST_BROWSER=webkit npm run test:e2e
```

Für die Frontend-Entwicklung startest du mit `AGENTPIER_DEV=1 npm start` das Backend
und in einem zweiten Terminal `npm run dev`. Vite läuft auf Port 5173 und leitet `/api`
und `/auth` an das Backend auf 4380 weiter; `AGENTPIER_DEV=1` lässt das Backend diese
Entwicklungs-Origin zu. In einer Pipeline-Stufe mit geliehenem Portblock folgen beide
`AGENTPIER_PORT` (siehe
[Ports and browser sessions](docs/pipelines.md#ports-and-browser-sessions)).

Fehlerberichte, Verbesserungen der Dokumentation und fokussierte Pull Requests sind
willkommen. Beginne mit [CONTRIBUTING.md](CONTRIBUTING.md), der
[Testanleitung](docs/testing.md) und der [Frontend-Architektur](web/README.md).
Sicherheitslücken meldest du vertraulich über [SECURITY.md](SECURITY.md).

## Lizenz

AgentPier steht unter der [Apache-2.0-Lizenz](LICENSE). Das enthaltene AgentBus
behält seine [MIT-Lizenz](vendor/agentbus/LICENSE). Abhängigkeiten und
Provider-Marken behalten ihre jeweiligen Hinweise und Rechte; siehe
[Hinweise zu Drittanbietern](THIRD_PARTY_NOTICES.md).
