# Fernzugriff einrichten

AgentPier lauscht standardmäßig nur auf Loopback (`127.0.0.1`) und ist damit nur auf dem Rechner selbst erreichbar. Für den Zugriff von einem anderen Gerät gibt es zwei gleichwertige Wege. Beide setzen die Anmeldung am Arbeitsbereich voraus (siehe [Anmeldung](login.md)); ohne einen dieser beiden Wege bleibt AgentPier lokal.

|              | Weg A: Tailscale Serve          | Weg B: Netzwerkmodus ohne Tailscale  |
| ------------ | ------------------------------- | ------------------------------------ |
| Transport    | HTTPS im eigenen Tailnet        | Klartext-HTTP im eigenen Netz        |
| Identität    | Tailnet-Mitglied plus Anmeldung | nur die Anmeldung                    |
| Push/PWA     | ja                              | nein                                 |
| Geeignet für | unterwegs, mehrere Netze        | Heimnetz, LAN, eigener Reverse-Proxy |

Beide Wege lassen sich unabhängig voneinander einrichten und auch gleichzeitig verwenden.

## Weg A: Tailscale Serve

### Voraussetzungen

- Ein bestehendes Tailscale-Konto; auf dem AgentPier-Rechner läuft Tailscale bereits und ist angemeldet.
- Dieselbe `AGENTPIER_DATA_DIR` für den Webdienst und für das Setup-Skript.
- AgentPier bindet dabei weiterhin an Loopback und akzeptiert jede Anfrage, die Tailscale Serve mit einer Tailscale-Anmeldung aus dem eigenen Tailnet weiterreicht. Wer AgentPier dann nutzt, entscheidet allein die AgentPier-Anmeldung (Besitzer oder [Benutzer](login.md#benutzer)); so erreichen auch Familienmitglieder im Tailnet die Anmeldeseite. Anfragen ohne Tailscale-Anmeldung, etwa über Funnel oder von getaggten Geräten, bleiben abgewiesen. Das Skript richtet keinen öffentlichen Funnel ein und exponiert den Dienst nicht ins offene Internet.

### Einrichten

Bei laufendem und angemeldetem Tailscale auf dem Zielrechner:

```sh
npm run tailscale
npm run service:install
```

Nach der Installation mit einem Befehl gibt es kein `npm`; dort heißen die Befehle `agentpier tailscale` und `agentpier service install` ([Befehle einer Ein-Befehl-Installation](installation.md#commands-of-a-one-command-installation)). Ist Tailscale noch nicht angemeldet oder Serve im Tailnet noch nicht freigeschaltet, gibt der Befehl die Ausgabe von Tailscale samt Anmelde- oder Freigabe-Link aus und endet mit Exit-Code 1; nach dem Öffnen des Links den Befehl erneut ausführen.

Der zweite Befehl lädt die neu gespeicherte Remote-Konfiguration. Im Terminal fragt der Befehl nach dem HTTPS-Port: `443` ergibt eine Adresse ohne Port (`https://<rechner>.<tailnet>.ts.net`), `8443` eine mit `:8443`; auch ein anderer Port lässt sich eingeben. Die Eingabetaste behält den Port, auf dem AgentPier bereits freigegeben ist, sonst 8443. Ein Port, den eine andere Tailscale-Freigabe belegt, wird abgelehnt. Wer den Port wechselt, behält die frühere Freigabe; der Befehl nennt dann, wie sie sich entfernen lässt (`tailscale serve --https=<port> off`). Ohne Terminal (Skript, Pipe), nach Eingabeende oder wenn 443 und 8443 beide belegt sind, wählt der Befehl wie bisher einen freien Port aus 8443, 10000 oder 9443. `AGENTPIER_TAILSCALE_HTTPS_PORT=<port>` legt den Port vorab fest; dann wird nicht gefragt. Das Skript bewahrt vorhandene Serve-Freigaben und kann eine exakt passende bestehende AgentPier-Freigabe wiederverwenden. Es gibt eine private HTTPS-URL aus, die auch in AgentPier erscheint.

Öffne diese URL auf einem mit demselben Tailnet verbundenen Gerät. Der Rechner muss dafür eingeschaltet, wach und mit Tailscale verbunden bleiben; passende Energieeinstellungen richtet AgentPier nicht automatisch ein. Nach einem Neustart des Rechners sind alte CLI-Prozesse beendet und müssen bewusst neu gestartet werden.

### Separate AgentPier-Identität

Ein Rechner, der bereits eine eigene Tailscale-Identität hat, kann für AgentPier zusätzlich einen separaten Userspace-Daemon mit eigenem Status und Socket betreiben. Das gibt AgentPier einen eigenen MagicDNS-Namen, ohne den vorhandenen Host umzubenennen. Die Optionen `--tun=userspace-networking` sowie eigene State-/Socket-Pfade beschreibt Tailscale in seiner [Daemon-Referenz](https://tailscale.com/docs/reference/tailscaled).

Ein privates Verzeichnis außerhalb des Anwendungs-Release-Baums anlegen und einen installierten `tailscaled`-Binary verwenden:

```sh
mkdir -p "$HOME/.local/share/agentpier-tailscale"
chmod 700 "$HOME/.local/share/agentpier-tailscale"
tailscaled --tun=userspace-networking \
  --statedir="$HOME/.local/share/agentpier-tailscale" \
  --socket="$HOME/.local/share/agentpier-tailscale/tailscaled.sock" \
  --port=0
```

Den Daemon über einen eigenen Benutzerdienst dauerhaft laufen lassen. Kein bestehendes Tailscale-Socket/-Status wiederverwenden oder ersetzen. In einem anderen Terminal die neue Identität anfordern:

```sh
tailscale --socket="$HOME/.local/share/agentpier-tailscale/tailscaled.sock" \
  up --hostname=agentpier --accept-dns=false
```

Die ausgegebene Autorisierungs-URL öffnen und anschließend den privaten HTTPS-Handler mit diesem Daemon konfigurieren:

```sh
export AGENTPIER_TAILSCALE_SOCKET="$HOME/.local/share/agentpier-tailscale/tailscaled.sock"
export AGENTPIER_TAILSCALE_HTTPS_PORT=443
npm run tailscale
npm run service:install
```

Die Variable `AGENTPIER_TAILSCALE_HTTPS_PORT` beantwortet hier die Port-Frage vorab; ohne sie fragt der Befehl im Terminal. Der Einrichtungsbefehl gibt die tatsächliche Tailnet-URL aus; eine Namenskollision kann zu einem abweichenden Namen führen. Port 443 wird nur akzeptiert, wenn er frei oder bereits vom exakt gleichen AgentPier-Loopback-Handler belegt ist. AgentPier speichert die entstehende HTTPS-Origin und das eigene Tailscale-Konto im privaten Datenverzeichnis. Nur dieses Konto darf über Tailscale den Besitzer einrichten; alle anderen Tailnet-Mitglieder melden sich nur an. Die [Serve-Referenz](https://tailscale.com/docs/reference/tailscale-cli/serve) beschreibt den tailnet-internen Proxy und die HTTPS-Voraussetzungen.

### Entfernen

Um nur diese Freigabe zu entfernen, das dazugehörige Socket verwenden und den tatsächlich eingerichteten Port angeben, zum Beispiel:

```sh
tailscale serve --https=8443 off
```

Kein `tailscale serve reset` verwenden, wenn andere Freigaben bestehen. Anmeldedaten privat halten und nicht in eine Sicherung für ein anderes Gerät übernehmen; auf diesem stattdessen eine neue Identität autorisieren.

## Weg B: Netzwerkmodus ohne Tailscale

### Was du akzeptierst

> WARNUNG: Netzwerkzugriff ohne TLS. Passwort und Inhalte gehen unverschlüsselt durchs Netz. Keine Push-Benachrichtigungen und keine PWA-Installation. Nur in vertrauenswürdigen Netzen verwenden und keine Portweiterleitung ins Internet einrichten. Auch über IPv6 oder eine öffentliche Adresse darf der Port nicht aus dem Internet erreichbar sein; im Zweifel die Firewall des Rechners prüfen.

Ohne HTTPS gibt der Browser auch das Mikrofon nicht frei: Das Diktat in den Chats ist im Netzwerkmodus nicht verfügbar, der Mikrofonknopf erklärt das. Über Tailscale Serve (HTTPS) oder auf localhost funktioniert es.

Dieser Warntext erscheint sowohl in der Bestätigung auf der Einstellungsseite als auch beim Einschalten über das Skript. Er lässt sich nicht abschalten, solange der Netzwerkmodus aktiv ist.

### Einschalten über die Einstellungen

1. Unter **Einstellungen › Fernzugriff** öffnet sich die Übersicht mit den drei Karten **Lokal**, **Tailscale** und **Netzwerk**.
2. In der Karte **Netzwerk** den Schalter **Netzwerkzugriff** aktivieren.
3. Der Bestätigungsdialog **„Klartext-HTTP einschalten?“** zeigt den obigen Warntext. Erst **„Trotzdem einschalten“** aktiviert den Entwurf; **„Abbrechen“** verwirft ihn.
4. Optional die **Bind-Adresse** wählen (alle Schnittstellen `0.0.0.0` oder alle Schnittstellen inklusive IPv6 `::`) und unter **Zusätzliche Hosts** Namen oder IPs ohne Port hinzufügen, etwa einen eigenen DNS-Namen oder den Host eines eigenen Reverse-Proxys. Ein ungültiger Eintrag (mit Schema, Port, Pfad oder Leerzeichen) wird schon beim Hinzufügen abgelehnt, und der Server nennt beim Speichern den Host, der nicht passt. Erkannte Adressen sind automatisch erlaubt und müssen nicht eingetragen werden.
5. **„Speichern“** schreibt die Konfiguration. Solange die laufende Bindung noch abweicht, erscheint der Hinweis auf einen nötigen Neustart und der Knopf **„Dienst neu starten“**.
6. Nach dem Neustart zeigt die Karte **Erreichbare Adressen** die tatsächlichen URLs zum Öffnen.

Ist der Netzwerkmodus bereits aktiv, lässt er sich über diesen Zugang nur wieder ausschalten; Bind-Adresse und Hostliste bleiben dann schreibgeschützt, damit ein Tippfehler den Zugang nicht versehentlich sperrt. Bind-Adresse und Hostliste lassen sich in diesem Fall lokal oder über Tailscale ändern.

### Einschalten per Skript (headless)

In einer Ein-Befehl-Installation `agentpier remote …` statt `npm run remote -- …` verwenden.

```sh
npm run remote -- enable --accept-plain-http
npm run remote -- enable --bind 0.0.0.0 --host agentpier.home.arpa --host macmini.local --accept-plain-http
npm run remote -- hosts --add proxy.example.net
npm run remote -- status
npm run remote -- disable
```

`npm run remote -- enable` ohne `--accept-plain-http` gibt denselben Warntext aus und bricht mit Exit-Code 2 ab, statt interaktiv nachzufragen; das hält die Automatisierung nicht-interaktiv. `--bind` akzeptiert nur `0.0.0.0` oder `::` und behält ohne Angabe die gespeicherte Bind-Adresse (anfangs `0.0.0.0`); `--host` lässt sich mehrfach wiederholen. `hosts --add <name>` und `hosts --remove <name>` pflegen die Hostliste unabhängig vom Ein-/Ausschalten; ein unbekannter Name bei `--remove` erzeugt die Meldung „`<name>` steht nicht in der Hostliste“, ohne die übrigen Einträge zu verändern. `--no-restart` überspringt den Neustart und zeigt stattdessen den Hinweis, dass die Änderung erst nach dem nächsten Dienststart gilt. Existiert noch kein Besitzerkonto (und kein Benutzer), geben `enable` und `status` bei aktivem Netzwerkmodus zusätzlich den [Einrichtungscode](login.md#einrichtungscode-im-netzwerkmodus) aus, den das Formular **Besitzerkonto anlegen** über das Netzwerk verlangt; `npm run setup-code` zeigt ihn erneut.

### Hostliste: Beispiele

Die Hostliste in `network.hosts` ergänzt die automatisch erlaubten Namen: die zur Startzeit erkannten privaten Schnittstellenadressen (RFC1918 und IPv6-ULA; öffentliche, CGNAT- und Tailscale-Adressen zählen nie dazu), der Rechnername (`os.hostname()`) und, sofern dieser keinen Punkt enthält, `<Rechnername>.local`, jeweils zusammen mit dem konfigurierten Port. Typische Einträge:

- **IP-Adresse:** die im eigenen Netz zugewiesene Adresse, zum Beispiel `192.168.1.42` — wird meist bereits automatisch erkannt und muss dann nicht eingetragen werden.
- **`.local`-Name:** `macmini.local`, sofern mDNS/Bonjour im Netz funktioniert.
- **Eigener DNS-Name:** ein selbst vergebener Name wie `agentpier.home.arpa`, wenn im Heimnetz ein eigener DNS-Eintrag existiert.
- **Reverse-Proxy-Host:** der öffentlich sichtbare Name des eigenen Proxys, zum Beispiel `proxy.example.net`. Der Proxy zeigt dabei auf `http://127.0.0.1:<Port>`; `x-forwarded-*`- und `forwarded`-Header werden im Netzwerkmodus ignoriert, nicht ausgewertet, und der Proxy-Hostname muss deshalb selbst in der Hostliste stehen. Der Proxy muss WebSocket-Upgrades (`Upgrade`- und `Connection`-Header) sowohl für die Terminal-WebSockets (`/api/sessions/<id>/terminal`) als auch für den Live-Kanal `/api/live` durchreichen. Ohne Upgrade funktionieren die Terminals nicht, und die Oberfläche fällt für Live-Daten auf Abfragen zurück, die nur im sichtbaren Tab laufen.

Jeder Eintrag ist ein Name oder eine IP ohne Schema, Pfad oder Port; es sind höchstens 20 Einträge erlaubt. Änderungen an Bind-Adresse oder Hostliste wirken erst nach einem Neustart des Diensts.

### Neustart und Prüfung

**„Speichern“** schreibt in den Einstellungen nur die Konfiguration; den Neustart löst der separate Knopf **„Dienst neu starten“** aus. Die Seite prüft danach `/api/health` über die gerade geöffnete Adresse, nicht über Loopback; wird der Netzwerkmodus über genau diese Verbindung ausgeschaltet, endet sie mit dem Neustart und die Seite sagt das statt weiter zu prüfen. `npm run remote -- enable`/`disable`/`hosts` startet den installierten Dienst dagegen selbst neu (`--no-restart` überspringt das) und prüft danach `/api/health` auf Loopback. Ist kein Dienst installiert, meldet das Skript den manuellen Neustart mit `npm run service:install` oder `npm start`.

Ein Gerät, dessen Host-Header nicht erlaubt ist, oder ein Zugriff bei ausgeschaltetem Netzwerkmodus erhält die Fehlermeldung „Netzwerkzugriff ist aus oder dieser Host ist nicht freigegeben. Einstellungen › Fernzugriff prüfen.“ In diesem Fall die Hostliste und den Bind-Modus prüfen und, falls nötig, den Dienst nach einer Änderung neu starten.

### Ausschalten

Über die Einstellungsseite den Schalter **Netzwerkzugriff** wieder deaktivieren und speichern, oder headless:

```sh
npm run remote -- disable
```

Die Hostliste bleibt dabei erhalten und lässt sich beim nächsten Einschalten weiterverwenden.

## Vorschauen

Coding-Sessions und Agenten können den Dev-Server auf dem AgentPier-Rechner als Vorschau freigeben. Jede Vorschau hat einen eigenen Port aus einem Bereich (Standard 47100–47109). Unter **Einstellungen › Fernzugriff › Vorschauen** schaltest du **Vorschauen einschalten** ein (standardmäßig aus) und stellst den Bereich ein. Bei Tailscale trägt AgentPier den Bereich selbst mit `tailscale serve` ein; `npm run tailscale` und jeder Start des Diensts wenden die Einträge erneut an, solange Vorschauen an sind. Im Netzwerkmodus hören die Ports auf der Bind-Adresse. Einzelheiten und Fehlersuche: [Session previews](previews.md) (auf Englisch).

## Was die Anmeldung schützt und was nicht

- **Schützt:** alle APIs, die Terminal-WebSockets und die statischen Arbeitsbereichsdaten; ein Rate-Limit von zehn Versuchen pro Minute je Quelladresse und sechzig pro Minute für alle Netzwerkadressen zusammen begrenzt das Erraten des Passworts; der lokale Zugang zählt getrennt, sodass ein Gerät im Netz ihn nicht aussperren kann. Solange noch kein Besitzerkonto existiert, verlangt die Einrichtung über das Netzwerk den [Einrichtungscode](login.md#einrichtungscode-im-netzwerkmodus) vom AgentPier-Rechner (`npm run setup-code`).
- **Schützt nicht:** das Mitlesen im Netz bei Weg B — dort sind Passwort und Inhalte unverschlüsselt sichtbar für alle, die denselben Netzverkehr sehen können. Geräte im selben Netz können außerdem die Anmeldeseite selbst erreichen und darstellen, auch ohne gültige Zugangsdaten.
- **Agent-Hooks:** `POST /hooks/<id>` folgt demselben Fernzugriff: lokal immer über `http://127.0.0.1:4380`, im Tailnet über Weg A (Tailscale Serve, ohne Tailscale-Identität, damit auch getaggte Server wie Zabbix senden können) und im LAN nur mit Weg B (Netzwerkmodus, unverschlüsselt). Anfragen über Tailscale Funnel, aus dem Browser (`Origin`/`Sec-Fetch-Site`) und mit `?token=` lehnt AgentPier ab; das Geheimnis gehört in den Header `Authorization: Bearer …`. Zehn Fehlversuche in zehn Minuten (falsches Geheimnis, unbekannte Hook-ID) sperren nur den Absender, von dem sie kamen, mit `429` und `Retry-After`: im Tailnet das einzelne Gerät, im Netzwerkmodus die Adresse. Andere Geräte und der AgentPier-Rechner selbst liefern weiter zu. Nach einem Umzug auf einen anderen Computer reicht Tailscale Serve dort Anfragen mit dem neuen Rechnernamen weiter, solange **Einstellungen › Fernzugriff** noch den alten nennt; der Hook antwortet dann `403 HOOK_HOST_MISMATCH` (nicht `401`, das Geheimnis stimmt). Die Seite des Hooks und **Einstellungen › Fernzugriff** (**Abgewiesene Hook-Anfragen**) zeigen den abgewiesenen Host. Abhilfe: auf dem neuen Computer `npm run tailscale` und `npm run service:install` ausführen und dem Sender die neue Adresse von der Seite des Hooks geben, oder dem neuen Rechner den alten Tailscale-Namen geben.
- **Gerätebrücken:** Computer mit angeschlossenen Android-Telefonen ([Telefone an anderen Computern](devices.md#phones-on-other-computers)) erreichen AgentPier über `/bridge/*` (Installationsskript, Koppeln, Verbindung) nach derselben Regel wie Agent-Hooks: lokal immer, im Tailnet über Weg A auch von getaggten Geräten ohne Tailscale-Anmeldung, im LAN nur mit Weg B (Netzwerkmodus). Anfragen über Tailscale Funnel erhalten `403`. Im Netzwerkmodus ist die Verbindung unverschlüsseltes HTTP: Der Kopplungsbefehl trägt dann `--accept-plain-http`, und das Token der Brücke geht unverschlüsselt durch das lokale Netzwerk. Wer Tailscale hat, koppelt besser über die Tailscale-Adresse.
- **MCP:** Über Weg A gilt für `/mcp` und die zugehörigen OAuth-Pfade dieselbe Regel wie für Agent-Hooks: jedes Gerät im eigenen Tailnet wird bedient, auch getaggte Geräte ohne Tailscale-Anmeldung; Anfragen über Tailscale Funnel erhalten `403`. Die Client-Registrierung (`/register`) braucht keine Anmeldung und ist deshalb begrenzt: 20 Registrierungen pro Stunde je Absender (der AgentPier-Host selbst, jedes Tailnet-Gerät, jede Netzwerkadresse) und 200 pro Stunde für alle zusammen, darüber `429` ([Details](mcp.md)). Die Freigabe im Browser öffnet eine AgentPier-Seite und braucht deshalb ein Gerät mit Tailscale-Anmeldung. Bei aktivem Netzwerkmodus erreichen auch LAN-Clients den MCP-Endpunkt. Die öffentliche OAuth-Resource-URL bleibt dabei die Tailscale-Adresse oder Loopback; ein LAN-Host wird dafür nicht automatisch gewählt. Das ist eine bekannte Einschränkung.
