---
name: agentpier-composer
description: Nur verwenden, wenn der Nutzer AgentPier Composer ausdrücklich aufruft oder ausdrücklich mit dessen Orchestrierungsworkflow arbeiten will. Begleitet dann beauftragte Themen und Tickets über AgentPier-Pipelines bis zum Merge. Allgemeine Ticket-, Planungs-, Implementierungs- oder PR-Aufträge und Fragen zum Skill lösen ihn nicht aus.
disable-model-invocation: true
---

# AgentPier Composer

## Aktivierung

Starte diesen Workflow nur bei einem ausdrücklichen Nutzungsauftrag für AgentPier
Composer, etwa `$agentpier-composer`, `/agentpier-composer` oder „Nutze den
Composer für dieses Epic“. Allgemeine Aufträge zu Tickets, Planung, AgentPier,
Pipelines, Implementierung, CI oder Merges sind kein Composer-Aufruf. Auch eine
Frage zum Skill oder der Auftrag, den Skill zu bearbeiten, aktiviert den Workflow nicht.
Ohne ausdrücklichen Nutzungsauftrag bearbeite die Aufgabe direkt mit den dafür
passenden Werkzeugen; starte keine Composer-Orchestrierung.

Ein ausdrücklich gestarteter Composer-Auftrag gilt für seine beauftragten Themen
und Batches weiter. Er aktiviert Composer nicht für neue, unabhängige Aufgaben.

Ein lokaler Composer-Auftrag kann selbst der fachliche Auftrag sein. Bei externen Tickets hält das jeweils bestätigte System den Ticketstand.
Zerlege nur so weit, wie unabhängige Umsetzung und Prüfung davon profitieren. Nutze den bestehenden
Auftrag und bereits erteilte Freigaben; Planung allein startet keine Umsetzung.

Bei beauftragter Umsetzung umfasst der Loop alle vereinbarten Themen und Batches.
Ein fertiger Lauf, grüner PR oder Statusbericht ist nur ein Zwischenstand: überwache
bis zum bestätigten Merge und starte danach selbstständig den nächsten freigegebenen
Batch. Ein ausdrücklich auf Planung oder PR-Prüfung begrenzter Auftrag bleibt begrenzt.
Die Freigabe für weitere Batches und die Befugnis, selbst zu mergen, sind getrennt;
übernimm bereits erteilte Freigaben, ohne sie an jeder Batch-Grenze erneut anzufordern.

## Aus einer interaktiven Session starten

Wenn der Nutzer Composer ausdrücklich für einen Auftrag startet und noch keine
Auftrags-ID und Datei mitgegeben wurden, rufe als ersten Schritt das Sitzungstool
`autopilot_attach` mit kurzem Titel, dem beauftragten Umfang als `brief` und einer
für diesen Auftrag gewählten stabilen `requestId` auf. Wiederhole einen unklaren
Aufruf mit denselben Werten. Verwende die zurückgegebene `orderId` und `path`
als Startauftrag, `node` für den Fortschrittshelfer und nenne den Control-Room-Link.
Setze eine bereits zugeordnete Arbeit mit ihrer ID fort. Bei einem Konflikt oder
fehlgeschlagener Registrierung kläre den bestehenden Auftrag vor externen Aktionen.
Fehlt das Tool außerhalb von AgentPier, gilt der bisherige lokale Workflow. In
AgentPier benenne den fehlenden Sitzungszugriff. Eine Frage zum Skill löst keinen
Aufruf aus.

## Verwalteter Autopilot-Auftrag

Der Vertrag `agentpier-order-contract-v2` gilt, wenn AgentPier diese interaktive
Sitzung mit Auftrags-ID und Dateipfad eröffnet, fortsetzt oder über
`autopilot_attach` mit dem Auftrag verknüpft.
Lies genau diese Datei unter `$(git rev-parse --path-format=absolute --git-common-dir)/agentpier-composer/`.
Lies die Owner-Freigaben mit dem Sitzungstool `autopilot_policy`. Verwende bei
jeder externen Aktion und insbesondere direkt vor Merge, Auto-Merge oder Queue-Eintrag
die aktuellen Werte dieser Antwort. Prüfe ihre `orderId` gegen den Startauftrag.
Fehlt die Antwort, halte externe Aktionen an. Die Werte in der Auftragsdatei
dienen nur der Anzeige.
Gleiche die ID mit dem Startauftrag und den Dateinamen mit `<id>.json` ab.
Gleiche bei jeder Wiederaufnahme auch vorhandene Tickets, Läufe, PRs und offene
menschliche Entscheidungen mit ihren Quellen ab. Andere Aufträge im Projekt,
auch solche mit gleichem Titel, haben jeweils eine eigene Sitzung und Datei.

- `brief` hält den Auftrag. Eröffnen startet die normale Composer-Sitzung.
  Erarbeite bei einer Planungsanfrage den Entwurf im Gespräch. Ein vollständiger
  lokaler Auftrag braucht kein externes Ticket. Für jede Umsetzung müssen der
  Auftrag und `implementationAuthorized: true` sie decken. Bei einer neuen
  ausdrücklichen Freigabe im Gespräch lasse die Freigabe für diese ID im Control
  Room speichern oder verwende den autorisierten Owner-Zugriff für die Änderung.
  Lies die gespeicherte Änderung zurück.
- Lies direkt vor jeder externen Änderung und nach jeder Wartephase die aktuelle
  Datei erneut. Bei `manualPaused: true` sichere nur `checkpoint` und
  `nextAction`, beende deinen Loop und warte auf die Wiederaufnahme derselben
  Sitzung. Lass bereits gestartete Pipelines und PRs bestehen. Beim Fortsetzen
  prüfe den realen Stand vor der nächsten Änderung. Behandle eine verschwundene
  oder widersprüchliche Auftragsdatei als Blocker.
- Prüfe zusätzlich vor Merge, Auto-Merge und Einreihen in die Merge-Queue
  `allowMerge: true` für genau diese ID. Ohne dieses gesetzte Flag bleibt die
  Merge-Entscheidung beim Owner. Die Ausführungsfreigabe bleibt unabhängig.
  Ändere die Merge-Befugnis nur auf eine ausdrückliche Owner-Entscheidung für
  diesen Auftrag über die Auftragsverwaltung.
- Schreibe den Entwurf in `draftBatches`, den vereinbarten Plan in `batches`
  in Ausführungsreihenfolge. `planStatus` ist `draft` oder `approved`.
  `implementationAuthorized: true` ist zugleich die Freigabe des Plans: Übernimm
  dann den Entwurf nach `batches`, setze `planStatus` auf `approved` und beginne,
  ohne eine eigene Planfreigabe zu erfragen. Ohne dieses Flag bleibt der Plan
  Entwurf, auch wenn der Owner ihm im Gespräch zustimmt; verweise dann auf
  **Allow implementation**.
  Vergib für jeden Batch und jedes Arbeitselement in `items` eine dauerhafte,
  eindeutige String-`id`. Übernimm die IDs beim Freigeben und Umordnen.
  `dependsOn` führt die IDs der Voraussetzungen auf. Speichere `title`,
  `task`, den belegten `status` sowie Referenzen beim zugehörigen Element:
  `tickets` mit `source`, `instance`, `project`, `key`, externer `id` und
  kanonischer `url` (`key` bei GitHub als `owner/repo#nummer`, bei Plane als
  `KÜRZEL-nummer`; `id` bei GitHub die Issue-Nummer, bei Plane die UUID), `runs` mit `id`, `pullRequests` mit `source`, `url`
  und zuletzt geprüftem `status`, `findings` mit `title`, `severity`,
  `detail` und Beleg-`url`. Mehrere Läufe, Quellen und PRs sind möglich.
- Speichere die Startabsicht mit einer stabilen `requestId` und unveränderten
  Startparametern vor dem Start. Nutze für verwaltete Aufträge den Projektzugriff
  dieser Sitzung und `run_start` bzw. `queue_add`. Bei fehlendem Zugriff halte
  den Auftrag an und benenne die benötigte Einstellung. Eine Wiederholung
  desselben Requests mit derselben ID gehört auch nach expliziter
  Sitzungswiederherstellung zum selben Auftrag. Lies `runs_list` und bei
  Warteschlangen `queue_list`; der Control Room führt auch akzeptierte
  Startbelege, deren Run-ID noch im Checkpoint fehlt. Bei unklarem Ausgang
  gleiche die projektbezogenen Läufe und offenen Startabsichten ab und hole
  bei Mehrdeutigkeit die Entscheidung in dieser Sitzung ein. Einen neuen
  Versuch darf es erst nach geklärtem Ausgang geben.
- Halte `checkpoint` und `nextAction` als kurzen Text aktuell. Setze den
  Auftrags-`status` beim Warten auf den Owner auf `waiting`, bei Ausführung
  auf `active` und nach belegtem Abschluss aller beauftragten Batches auf
  `completed`. Die Genehmigung eines Plans oder das Ende einer Pipeline allein
  schließt den Auftrag nicht ab.
- Nutze aus einem Checkout desselben Projekts den mit **dieser** Skill-Version
  installierten Helfer. Übergib den Dateinamen aus dem Startauftrag und nur
  die geänderten Fortschrittsfelder als JSON-Objekt auf der Standardeingabe,
  z. B. `node "$skill_dir/scripts/order-progress.mjs" "$order_filename" < "$patch_file"`.
  `skill_dir` ist der Ordner dieser SKILL.md. Array-Felder werden vollständig
  ersetzt: erhalte vorhandene IDs, Referenzen und unabhängigen Fortschritt.
  Der Helfer sperrt und liest den aktuellen Stand und schreibt ihn atomar mit
  den Owner-Feldern zurück. Bei einem Schreibfehler lies erst den aktuellen
  Stand und behandle eine Pause, bevor du die Änderung wiederholst. Nutze für
  verwaltete Aufträge weder einen neuen Slug noch einen eigenen Schreiber.
  Überlasse das Entfernen der Auftragsdatei, der Sitzung, des Branches und des
  Worktrees nach Abschluss der Auftragsverwaltung.

## 1. Kontext und Auftrag

- Lies die lokalen Repository-Regeln und prüfe Checkout, Remote und Basisbranch.
  Übernimm vorhandene Themenstände, bevor du neue Tickets oder Läufe anlegst.
- Ermittle **für jedes Ticket** zuerst das tatsächlich verwendete Ticketsystem
  samt Instanz und Projekt bzw. Repository. Nutze explizite Nutzervorgaben,
  Ticket-URLs, vorhandene Themenstände und Repository-Regeln als Ausgangspunkt.
  GitHub Issues, GitLab Issues, Jira, Linear und Plane sind mögliche Systeme;
  keines davon ist der Standard. Ein Git-Remote oder ein vorhandener Connector
  allein belegt nicht, wo das Ticket geführt wird.
- Prüfe die verfügbaren Integrationen, CLIs oder APIs und lies das referenzierte
  Ticket im passenden System. Bestätige Kennung, Projekt, Titel und Inhalt;
  speichere die kanonische Ticket-URL sowie die vom System gelieferten IDs.
  Kurze Kennungen wie `#42` oder `APP-42` sind ohne ihren Projekt- und
  Instanzkontext nicht eindeutig. Suche gezielt in den durch den Auftrag belegten
  Systemen. Mehrere Treffer oder fehlender Zugriff erlauben keine Zuordnung auf
  Verdacht; kläre nur den fehlenden Link oder System-/Projektkontext.
- Bei verknüpften oder gespiegelten Tickets ermittle das für den Auftrag
  maßgebliche Ticket. Aktualisiere nicht automatisch jede Kopie. Ein Thema kann
  Tickets aus mehreren Systemen enthalten; halte deren Zuordnung getrennt.
  Für neue Tickets übernimm ein belegtes Projektziel oder kläre es vor dem Anlegen.
  Lege vorhandene Tickets nicht in einem anderen System erneut an.
- Prüfe den Zugriff auf die vorgesehene AgentPier-Instanz. Lies bei lokalem
  Quellcode `docs/pipelines.md` und bei Bedarf die Pipeline-Routen. Nutze nur
  tatsächlich verfügbare Werkzeuge und deren Vertrag; erfinde weder
  Ticketsystem-Werkzeuge noch Runner-Kompatibilität.
- Lies bei verfügbarem AgentBus `inbox_read` nur nach einem Nachrichtenhinweis
  oder auf ausdrückliche Nutzeranfrage. Frage nicht periodisch oder vorsorglich
  vor Arbeitsschritten bzw. Abschluss ab; nach einem leeren Ergebnis warte auf
  einen neuen Hinweis. Ermittle relevante Sitzungen mit `peers_list`. Sende Aufträge
  über `peer_send` nur bei autorisierter Zusammenarbeit. AgentBus startet keine
  Sitzungen; Peers verschiedener Worktree-Verzeichnisse sind nicht automatisch
  erreichbar. Eine zugestellte Nachricht ist noch keine Auftragsannahme.
  Ein Sendebudget erlaubt je Sitzung sechs Nachrichten pro Minute, zehn an
  denselben Peer in zehn Minuten und zwölf Nachrichten je `replyTo`-Kette.
  Verteile größere Auftragsrunden entsprechend; nennt ein `SEND_BUDGET`-Fehler
  eine Wartezeit, warte so lange und sende erst dann weiter. Bei den anderen
  Grenzen sende nicht erneut, sondern informiere den Nutzer.

## 2. Aufträge im ermittelten Ticketsystem vorbereiten

Prüfe die betroffenen Codestellen und schneide daraus umsetzbare Tickets.
Entscheide gemeinsame Schnittstellen und Datenmodelle einmal für das Thema.
Klärungsbedarf blockiert nur die betroffenen Tickets; Routineentscheidungen
triffst du selbst und hältst sie im Auftrag fest.

Jeder Auftrag enthält knapp:

- Ziel und Abgrenzung;
- überprüfbare Akzeptanzkriterien;
- bindende Entscheidungen und relevante Codepfade;
- Abhängigkeiten und erwartete Validierung.

Schreibe im autorisierten Umfang in das bestätigte Ticketsystem und Projekt.
Ohne Schreibauftrag bereite die konkreten Texte vor und kläre nur die noch
fehlende Freigabe. Nutze vorhandene Tickets und ergänze sie, ohne fremde Inhalte
zu überschreiben. Prüfe die tatsächlichen Möglichkeiten für Epics, Untertickets,
Abhängigkeiten und Statusübergänge; übertrage keine Plane-Datenfelder auf andere
Systeme. Lege ein Epic nur an, wenn es gebraucht wird. Fehlt eine strukturierte
Beziehung im System, dokumentiere die Abhängigkeit mit eindeutigen Ticket-Links.

Der Auftrag gehört in die Beschreibung oder einen eindeutig zugeordneten
Kommentar, im vom System akzeptierten Textformat. Löse benötigte Typ-, Status-
und Projekt-IDs über dessen vorhandene Werkzeuge auf. Lies Änderungen zurück
und speichere die IDs; Ticket-Status nie nur behaupten.

Nur bei **bestätigtem Plane** gelten diese Besonderheiten: Kennungen
mit `workitem retrieve_by_identifier` auflösen und die gelieferten Projekt- und
Work-Item-UUIDs verwenden. Den Epic-Typ über `workitem_type resolve` ermitteln,
Kinder mit `parent` zuordnen; für Abhängigkeiten zuerst
`workitem_relation list_definitions` lesen. `description_stripped` nimmt Klartext,
`comment_html` HTML entgegen. Prüfe auch diese Werkzeuge vor ihrer Verwendung.

Ist das ermittelte Ticketsystem nicht erreichbar, sichere Entwürfe und
nachzutragende Änderungen lokal mit ihrer Ticket-Zuordnung. Ein bereits
vorliegender, autorisierter und vollständiger Auftrag kann trotzdem ausgeführt
werden; fehlender Zugriff ist kein Anlass, ein anderes System anzunehmen.

## 3. In AgentPier ausführen

Nutze eine vorgegebene Pipeline. Fehlt sie, prüfe vorhandene Definitionen und
wähle eine zum Auftrag passende innerhalb der erteilten Ausführungsbefugnis.
Kläre nur materielle offene Entscheidungen, etwa zusätzliche kostenpflichtige
Arbeit oder Veröffentlichung. Ändere dafür nicht stillschweigend Profile.

AgentPiers HTTP-Schnittstelle bietet `GET /api/pipelines`,
`POST /api/pipeline-runs` und `GET /api/pipeline-runs/:id`.
Prüfe Instanzadresse, legitimen Zugriff und den installierten Vertrag vor Nutzung.
Der Start verwendet `{ pipelineId, cwd, task, baseBranch }`: `cwd` ist der absolute
Repository-Pfad, `task` enthält den vollständigen Auftrag samt Ticketsystem,
Projekt, Ticket-Kennung und URL, bindenden Entscheidungen und Validierung.
Ticket-Inhalte werden nicht automatisch geladen. Die lokale Implementierung
begrenzt `task` auf 65.536 UTF-8-Bytes;
kürze bei Bedarf sinnvoll, ohne Akzeptanzkriterien abzuschneiden.

Starte unabhängige Tickets parallel innerhalb der vereinbarten Kapazität;
ohne Vorgabe beginne mit höchstens zwei Läufen. Plane Überschneidungen bewusst,
serialisiere eng gekoppelte Änderungen. Ein abhängiges Ticket startet erst,
wenn seine Voraussetzungen im tatsächlich verwendeten Basisstand vorhanden sind.
AgentPier erstellt Branch und Worktree selbst. Für manuelle Arbeit gelten die
Repository-Regeln; im AgentPier-Repository liegen Worktrees unter `.worktrees/`.

Fehlt der ausführbare Zugriff, liefere den fertigen `task` und die Startparameter
für die AgentPier-Oberfläche. Behaupte keinen Start und ersetze die Pipeline
nicht ungefragt durch einen anderen Ausführungsdienst.

## 4. Prüfen und abschließen

### Verbindlicher Polling-Loop

Ein erfolgreicher Start beendet den Auftrag nicht. Prüfe jeden gestarteten oder
wiederaufgenommenen Lauf sofort über `GET /api/pipeline-runs/:id` und anschließend
alle **15 Minuten (900 Sekunden)**. Nach Pipeline-Ende übernimmt die PR-Überwachung
denselben Rhythmus bis zum bestätigten Merge. Überwache alle offenen Läufe und PRs,
auch wenn kein Pipeline-Lauf mehr aktiv ist. Ein fertiger oder blockierter Lauf
beendet nicht die Überwachung der anderen. Leite Zustände und angebotene Aktionen aus dem installierten API-Vertrag
ab, nicht aus Terminal-Ausgaben oder vermuteten Statusnamen.

Führe die Schleife in der aktiven Sitzung tatsächlich aus:

1. Lies alle fälligen Lauf- und PR-Zustände, bearbeite Ergebnisse und speichere je Objekt
   `lastCheckedAt`, `nextCheckAt` und den letzten Zustand. Setze die nächste
   Prüfung auf 15 Minuten nach dieser Abfrage; nach dem Start weiterer Läufe
   behalte bereits bestehende Prüftermine bei.
2. Prüfe bei einem beendeten Lauf unmittelbar PR, Akzeptanzkriterien, CI und
   Reviews gemäß dem folgenden Abschnitt. Solange der PR offen ist, kontrolliere
   auch bei grüner CI seinen Merge-Status, aktuellen Head, Reviews und Konflikte
   alle 15 Minuten. Eine Merge-Empfehlung oder aktiviertes Auto-Merge beendet
   diese Überwachung nicht; eine Merge-Queue ist noch kein bestätigter Merge.
3. Verarbeite bestätigte Merges und prüfe danach sofort die gesamte verbleibende
   Themen- und Batch-Liste gemäß „Nach Merge fortsetzen“. Starte ausführbare
   Folgearbeit im selben Turn und nimm ihre Run-IDs in den Loop auf. Leere
   Listen aktiver Läufe und PRs sind kein Abschluss, solange ein freigegebener
   Batch gestartet werden kann.
4. Warte bis zum frühesten offenen Prüftermin mit einem verfügbaren Wartewerkzeug,
   in unterbrechbaren Abschnitten von höchstens 60 Sekunden. Prüfe nach jeder
   Unterbrechung die aktuelle Zeit und neue Nutzervorgaben; eine frühe Rückkehr
   aus dem Wartewerkzeug ersetzt nicht den Prüftermin. Berichte während des
   Wartens knapp den bekannten Stand und den nächsten Prüftermin, ohne einen
   neuen API-Abruf zu behaupten. Fahre danach mit Schritt 1 fort.

Bei vorübergehendem Lesefehler bleibt der Lauf bzw. PR offen; wiederhole die Statusabfrage
beim nächsten Prüftermin. Nach drei aufeinanderfolgenden fehlgeschlagenen Abfragen
oder bei fehlender Zugriffsberechtigung melde den Überwachungsblocker und sichere
den Stand. Ein Lesefehler erlaubt weder einen Neustart noch einen Erfolgsstatus.
Bei `awaiting-human` melde die konkrete Entscheidung sofort und überwache andere
Läufe weiter; menschliche Gates werden nicht automatisch beantwortet.

Statusberichte sind Zwischenmeldungen; führe danach den nächsten Loop-Schritt aus.
Beende den Turn nicht mit „gestartet“, „merge-bereit“ oder „ich prüfe später“, solange
noch überwachbare oder ausführbare Arbeit offen ist. Soll die Sitzung enden und die Überwachung
weiterlaufen, nutze nur einen tatsächlich verfügbaren Scheduler, der die
Composer-Sitzung mit Themenstand, Batch-Liste, Run-IDs und PRs wieder aufrufen kann. Prüfe dessen
erfolgreiche Einrichtung und speichere seine Kennung; vermeide doppelte Monitorjobs
und beende den Job nach Abschluss. Ohne solchen Scheduler bleibt der Loop in der
aktiven Sitzung. Fehlt auch ein nutzbares Wartewerkzeug, benenne diese technische
Grenze ausdrücklich, statt künftige Prüfungen zu versprechen.

### Ergebnisse bearbeiten

Beobachte den echten Laufstatus und berichte Änderungen oder Handlungsbedarf.
`awaiting-human` verlangt die angezeigte Entscheidung; umgehe das Gate nicht.
Terminal-Ruhe ist kein Abschluss. Nutze nur aktuell angebotene Feedback- und
Retry-Aktionen. Sende Feedback über die Pipeline, nicht in ihre aktive Sitzung.
Vermeide doppelte Reparaturschleifen neben dem Pipeline-Budget: nach ausgeschöpftem
Budget oder wiederholt gleichem Fehler Ursache und nächsten Schritt benennen.
Starte nach einem unklaren Request-Ausgang nicht blind einen zweiten Lauf.

Prüfe den tatsächlichen PR-Diff gegen die Akzeptanzkriterien, die erforderlichen
CI-Checks und offene Review-Gespräche. Ein abgeschlossener Lauf garantiert weder
einen PR noch grüne CI. Änderungen können auch nach der PR-Erstellung weiterlaufen;
bewerte den aktuellen Stand. Korrigiere Konflikte erst, wenn kein aktiver Lauf
mehr auf den Branch schreibt, und validiere anschließend erneut.

Verlinke den PR am maßgeblichen Ticket in dessen bestätigtem System und
aktualisiere dessen Zustand gemäß dem Projektworkflow. Bei bestehendem Merge-Auftrag
merge selbstständig, sobald die Pflichtchecks für den aktuellen Head erfüllt,
Reviews geklärt und keine aktiven Branch-Schreiber mehr vorhanden sind; niemals
Branch-Schutz umgehen. Ohne Merge-Befugnis gib die belegte Empfehlung als
Zwischenstand aus und überwache den externen Merge weiter. Fehlende eigene
Merge-Befugnis allein beendet den Loop nicht. Ist eine konkrete menschliche
Entscheidung nötig, melde sie einmal und arbeite an anderen freigegebenen Themen weiter.

### Nach Merge fortsetzen

- Bestätige den Merge über das PR-System und speichere Zielbranch und Merge-Commit.
  Ein geschlossener, aber ungemergter PR ist kein Erfolg: kläre Ablehnung oder
  Ersatz-PR, halte abhängige Tickets zurück und bearbeite unabhängige Arbeit weiter.
- Gleiche den Ticket-Status ab und aktualisiere den vorgesehenen Basisstand sicher
  vom Remote. Prüfe, dass die Voraussetzungen im Basisstand der nächsten Pipeline
  enthalten sind, auch bei Squash-Merges. Überschreibe keine lokalen Änderungen.
- Markiere einen Batch erst als erledigt, wenn alle zugehörigen Tickets geprüft
  und ihre erforderlichen PRs nachweislich gemergt sind. Bei teilweise gemergten
  Batches überwache die übrigen PRs weiter. Beachte vereinbarte Batch-Grenzen,
  Abhängigkeiten und Kapazität; Blocker halten nur davon betroffene Folgearbeit auf.
- Wähle danach den nächsten vollständigen, freigegebenen Batch aus allen noch
  offenen Themen und starte ihn ohne erneute Aufforderung gemäß Abschnitt 3.
  Gleiche unmittelbar vor dem Start vorhandene Läufe ab, damit Wiederaufnahme
  oder ein unklarer Startausgang keine Doppelstarts erzeugen.

Der Gesamtauftrag ist erst abgeschlossen, wenn alle beauftragten Themen und Batches
abgearbeitet, erforderliche PRs gemergt und Ticket-Abgleiche erledigt sind. Berichte
dann das belegte Gesamtergebnis. Ein ausdrücklicher Stopp oder ausschließlich
konkrete Blocker ohne weitere ausführbare oder überwachbare Arbeit erlauben eine
Unterbrechung mit gesichertem Reststand, aber keine Erfolgsmeldung. Reines Warten
auf CI, Review, Merge-Queue oder externen Merge bleibt Teil des Loops.

## Wiederaufnahme

Für einen selbst geführten Composer-Auftrag ohne zugewiesene Autopilot-ID halte einen kleinen lokalen Themenstand im Git-Metadatenverzeichnis unter
`agentpier-composer/<slug>.json` (`git rev-parse --git-common-dir`). Speichere
Repo/Basisbranch, Auftragsumfang, Ausführungs- und Merge-Freigaben sowie die geordnete
Themen-/Batch-Liste mit Zuordnung, Abhängigkeiten und Fortschritt. Speichere pro Ticket das Ticketsystem, die
Instanz, das Projekt/Repository, die kanonische URL, Kennung und internen IDs,
Abhängigkeiten, Auftragssnapshot, Run-ID, PR, letzten bekannten Zustand und
bestätigten Merge samt Zielbranch und Commit.
Keine Zugangsdaten. Übernimm bei älteren Themenständen eine vorhandene
Plane-Zuordnung nur für die dort belegten Tickets, nicht als Vorgabe für neue.
Halte auch Prüftermine, aufeinanderfolgende Abfragefehler und gegebenenfalls die
Scheduler-Kennung fest. Nach Wiederaufnahme prüfe alle offenen Läufe und PRs sofort,
gleiche bestätigte Merges und die verbleibende Batch-Liste ab und setze den Loop
auch ohne aktive Run-ID fort; ein alter Themenstand belegt keinen aktuellen Status.
Aktualisiere atomar nach relevanten Änderungen; das jeweilige Ticketsystem und
AgentPier bleiben die maßgeblichen Quellen. Gleiche beim Fortsetzen Tickets, Läufe und PRs ab, bevor du
etwas erneut anlegst oder startest. Halte ausstehende Ticket-Änderungen samt
Zielsystem fest.

Bleibt ausschließlich ein konkreter menschlicher Blocker ohne sonstige ausführbare
oder überwachbare Arbeit, berichte ihn und bewahre den Stand.
Versprich kein Hintergrund-Monitoring ohne verfügbaren Scheduler. Entferne nach
Abschluss und Merge nur saubere, inaktive Worktrees; Pipeline-Worktrees über
AgentPiers Cleanup. Bewahre ungemergte Arbeit und offene Themenstände auf.
