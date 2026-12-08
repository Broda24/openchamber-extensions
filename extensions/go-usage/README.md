# OpenCode Go 0.1.0

Eine OpenChamber-Erweiterung für das OpenCode-Go-Abo: Sie zeigt das Monatskontingent, rechnet das Tagesbudget aus und prognostiziert, wann das Volumen aufgebraucht ist. Dazu gibt es einen kleinen Verlaufsgraphen und getrennte Anzeigen für das 5-Stunden-, das Wochen- und das Monatslimit.

Die Erweiterung **liest nur**. Sie ändert kein Konto, bucht nichts und spricht keine externen Server an.

## Installation

1. [go-usage-0.1.0.zip herunterladen](https://github.com/Broda24/openchamber-extensions/releases/download/go-usage-v0.1.0/go-usage-0.1.0.zip) und in OpenChamber unter **Einstellungen → Erweiterungen → Hinzufügen** installieren.
2. Die Berechtigungsabfrage bestätigen. Verlangt wird nur **Lokaler Dienst** (`service`), siehe unten.
3. „OpenCode Go“ als Panel in der Seitenleiste oder als Vollbildseite öffnen.

Die ZIP enthält nur die Laufzeitdateien (`package.json`, `icon.svg`, `README.md`, `panel/index.html`, `panel/styles.css`, `panel/main.js`, `service/main.js`, `service/usage.js`, `service/forecast.js`, `service/history.js`).

Voraussetzungen: OpenChamber ≥ 2.5.1 als Web- oder Desktop-Version, OpenCode mit einem aktiven Go-, Go-Plus- oder Go-Teams-Abo und der lokale Usage-Endpunkt `/api/experimental/usage/limits`. In VS Code werden Erweiterungen nicht geladen. Die Handy-App zeigt das Panel an, der Dienst läuft dann auf dem verbundenen Server.

## Was angezeigt wird

- **Monatsvolumen:** verbrauchter und verbleibender Anteil, Reset-Zeitpunkt und Restzeit der Abo-Periode.
- **Tagesbudget:** wie viel Prozent des Monatsvolumens ab jetzt pro Tag verbraucht werden dürfen, damit es bis zum Reset reicht.
- **Aktuelles Tempo:** durchschnittlicher Verbrauch seit dem Periodenstart.
- **Prognose:** an welchem Tag das Volumen bei gleichbleibendem Tempo aufgebraucht ist und wie viele Tage vor oder nach dem Reset das liegt.
- **Pause nötig:** wie viele Tage ohne Verbrauch den Schnitt wieder auf das erlaubte Tagesbudget bringen.
- **Verlaufsdiagramm:** Ideal-Linie (100 % → 0 % bis zum Reset), tatsächlicher Verlauf und gestrichelte Prognose.
- **Drei Limits getrennt:** 5 Stunden (20 % des Monatsvolumens), Woche (50 %) und Monat (100 %), jeweils mit Prozentwert und Reset.

Die Ansicht aktualisiert sich alle fünf Minuten, solange sie sichtbar ist. „Aktualisieren“ liest sofort neu.

## Wie die Prognose rechnet

```
Tagesbudget   = (100 − verbraucht) / Tage bis Reset
Aktuelles Tempo = verbraucht / Tage seit Periodenstart
Prognose      = jetzt + (100 − verbraucht) / aktuelles Tempo
```

Der **Periodenstart** steht nicht in der Usage-Antwort. Die Erweiterung setzt ihn auf denselben Kalendertag einen Monat vor dem Reset (bei einem Reset am 06.01. also den 06.12.). Das passt zu einer monatlichen Abo-Periode; bei einer abweichenden Abrechnung kann der Wert um einige Stunden danebenliegen.

Die Prozentwerte des Endpunkts sind **ganzzahlig**. Aus 9 % können also 8,5–9,4 % werden; die Prognose schwankt dadurch um ein bis zwei Tage. Der Chart zeigt deshalb keine falsche Präzision, sondern eine Linie mit erkennbarer Unsicherheit.

Das **5-Stunden- und das Wochenlimit** werden getrennt gezählt. Sie können früher greifen als das Monatsvolumen; die Monatsprognose allein wäre dann zu optimistisch. Die Erweiterung zeigt alle drei Werte, rechnet die Prognose aber bewusst nur aus dem Monatslimit.

## Berechtigungen und Sicherheit

Das Panel selbst ist abgeschottet und darf weder Dateien lesen noch Befehle ausführen. Deshalb bringt die Erweiterung einen kleinen **lokalen Dienst** mit (`service/main.js`). OpenChamber startet ihn erst nach der Freigabe in **Einstellungen → Erweiterungen**, bindet ihn nur an `127.0.0.1` und reicht Anfragen des Panels mit einem geheimen Token an ihn weiter.

- Der Dienst kennt nur `GET /health`, `GET /usage` und `GET /usage/refresh`. Andere Methoden beantwortet er mit `405`, Anfragen ohne gültigen Token mit `401`.
- Er führt ausschließlich `opencode api get /api/experimental/usage/limits` aus (ohne Shell, mit festen Argumenten). Das ist derselbe lokale Server, den OpenChamber ohnehin benutzt.
- Es werden **keine Zugangsdaten** gelesen, gespeichert oder weitergegeben. Der Dienst spricht kein externes Netzwerk an.
- Der Verlauf wird lokal im Erweiterungsordner gespeichert (`history.json`, ein Punkt pro 30 Minuten bzw. bei Prozentänderung, maximal 2000 Punkte). Bei einem neuen Abo-Reset beginnt der Verlauf neu.
- Wichtig: Wie bei allen OpenChamber-Diensten ist die im Manifest angegebene Befehlsliste (`opencode`) **nur eine Beschreibung, keine Sperre**. Ein freigegebener Dienst läuft mit allen Rechten des OpenChamber-Benutzers. Der Code ist klein und hier im Ordner `service/` vollständig einsehbar.

## Grenzen

- Nur Prozentwerte, keine Dollar-Beträge. Der lokale Endpunkt liefert den Anteil am Kontingent, nicht den Preis.
- Der Verlauf beginnt mit der Installation. Für die Zeit davor gibt es keine lokalen Messpunkte; die Ideal-Linie und die Prognose sind trotzdem sichtbar.
- Der lokale Usage-Endpunkt ist als „experimental“ markiert. Fehlt er in einer künftigen OpenCode-Version, meldet die Erweiterung einen Fehler, statt still falsche Werte zu zeigen.
- Das 5-Stunden-Fenster startet mit der ersten Nutzung; vorher zeigt der Reset-Zeitpunkt „fünf Stunden ab jetzt“. Das ist die Angabe des Endpunkts, keine eigene Schätzung.
- Die Periodenlänge wird aus dem Reset abgeleitet. Bei einem unterbrochenen oder rückwirkend geänderten Abo kann die Rechnung kurzzeitig danebenliegen.

## Entwicklung und Prüfung

```bash
npm ci                                              # im Repository-Root
npm test --workspace openchamber-go-usage           # Prognose, Parser, Verlauf, echter Dienst-Prozess
npm run test:browser --workspace openchamber-go-usage
npm run package --workspace openchamber-go-usage    # → extensions/go-usage/dist/go-usage-<version>.zip
```

Quellcode des Panels ist `panel/app.js`; `npm run build` bündelt ihn mit dem SDK zu `panel/main.js` (klassisches IIFE, wie es OpenChamber verlangt). Der Dienst wird nicht gebündelt; er besteht aus vier ES-Modulen ohne Abhängigkeiten.

Die Tests decken die Prognose (über/unter Plan, Pause, Rundung, Monatswechsel), den Parser für lokale und öffentliche Usage-Antworten, den dateibasierten Verlauf und den kompletten Dienst mit einem nachgebildeten `opencode`-Befehl ab.
