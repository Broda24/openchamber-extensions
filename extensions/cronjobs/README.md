# Cronjobs 0.1.0

Eine OpenChamber-Erweiterung, die alle geplanten Aufgaben des Servers übersichtlich anzeigt: Cronjobs, systemd-Timer und die run-parts-Ordner `/etc/cron.hourly` … `/etc/cron.yearly`. Die Erweiterung **liest nur**. Sie legt keine Jobs an, ändert keine und startet keine.

## Installation

1. [cronjobs-0.1.0.zip herunterladen](https://github.com/Broda24/openchamber-extensions/releases/download/cronjobs-v0.1.0/cronjobs-0.1.0.zip) und in OpenChamber unter **Einstellungen → Erweiterungen → Hinzufügen** installieren.
2. Die Berechtigungsabfrage bestätigen. Verlangt wird nur **Lokaler Dienst** (`service`), siehe unten.
3. „Cronjobs“ als Panel in der Seitenleiste oder als Vollbildseite öffnen.

Die ZIP enthält nur die Laufzeitdateien (`package.json`, `icon.svg`, `README.md`, `panel/index.html`, `panel/styles.css`, `panel/main.js`, `service/main.js`, `service/collect.js`, `service/cron.js`).

Voraussetzungen: OpenChamber ≥ 2.5.1 als Web- oder Desktop-Version auf einem Linux-Server mit cron und/oder systemd. In VS Code werden Erweiterungen nicht geladen. Die Handy-App zeigt das Panel an, der Dienst läuft dann auf dem verbundenen Server.

## Was angezeigt wird

| Quelle | Wie gelesen |
| --- | --- |
| Eigene crontab | `crontab -l` des Benutzers, unter dem OpenChamber läuft |
| `/etc/crontab` und `/etc/cron.d/*` | Datei lesen. Dateien, deren Namen cron ignoriert (z. B. `foo.dpkg-old`), erscheinen als Hinweis |
| `/etc/cron.{hourly,daily,weekly,monthly,yearly}` | Ordner auflisten, mit Hinweis auf den crontab-Eintrag, der den Ordner ausführt. Nicht ausführbare Skripte sind durchgestrichen |
| systemd-Timer (System und Benutzer) | `systemctl list-timers --all --output=json` und `systemctl show` |
| Zustand des cron-Dienstes | `systemctl is-active cron.service` (bzw. `crond`/`cronie`) |

Für jeden Cronjob zeigt die Erweiterung:

- den Zeitplan als Ausdruck und als deutschen Text, z. B. `0 17 * * 1-5` → „Mo–Fr um 17:00“
- den **nächsten Lauf** in der Zeitzone des Servers, absolut und relativ („in 2 Std. 15 Min.“)
- den Befehl im Wortlaut, den Benutzer, die Quelldatei mit Zeilennummer
- Kommentarzeilen direkt über dem Job
- Gruppen aus `# BEGIN name` … `# END name`-Markierungen

Ungültige Zeilen werden markiert statt verschluckt. Umgebungsvariablen (`SHELL=…`, `PATH=…`) stehen eingeklappt unter „Hinweise“. Filter (Alle, Cronjobs, systemd-Timer, Skript-Ordner) und Suche über Befehl, Zeitplan, Datei, Kommentar und Gruppe. Die Ansicht aktualisiert sich jede Minute, solange sie sichtbar ist.

Der nächste Lauf folgt den Regeln von Vixie-cron/Debian-cron. Sind Tag-im-Monat und Wochentag beide eingeschränkt, genügt einer von beiden. Uhrzeiten, die es bei der Sommerzeitumstellung nicht gibt, werden übersprungen. `CRON_TZ` und die Zufallsverzögerung von systemd-Timern rechnet die Erweiterung nicht selbst nach; bei Timern stammt der nächste Lauf direkt von systemd.

## Grenzen

- **Crontabs anderer Benutzer, auch die von root,** liegen in `/var/spool/cron/crontabs` und sind nur mit root-Rechten lesbar. Die Erweiterung läuft mit den Rechten des OpenChamber-Benutzers und zeigt dafür nur einen Hinweis. Systemweite Jobs in `/etc/crontab` und `/etc/cron.d` sind dagegen normalerweise für alle lesbar.
- Benutzer-Timer (`systemctl --user`) erscheinen nur, wenn für den Benutzer eine systemd-Benutzersitzung läuft.
- anacron wird nur erkannt (Hinweis), `/etc/anacrontab` wird nicht ausgewertet.

## Berechtigungen und Sicherheit

Das Panel selbst ist abgeschottet und darf weder Dateien lesen noch Befehle ausführen. Deshalb bringt die Erweiterung einen kleinen **lokalen Dienst** mit (`service/main.js`). OpenChamber startet ihn erst nach der Freigabe in **Einstellungen → Erweiterungen**, bindet ihn nur an `127.0.0.1` und reicht Anfragen des Panels mit einem geheimen Token an ihn weiter.

- Der Dienst kennt genau zwei Endpunkte: `GET /health` und `GET /jobs`. Andere Methoden beantwortet er mit `405`, Anfragen ohne gültigen Token mit `401`.
- Er führt nur `crontab -l`, `systemctl list-timers`, `systemctl show`, `systemctl is-active` und `systemctl cat` aus (ohne Shell, mit festen Argumenten) und liest Dateien unter `/etc/cron*`.
- Wichtig: Wie bei allen OpenChamber-Diensten ist die im Manifest angegebene Befehlsliste (`crontab`, `systemctl`) **nur eine Beschreibung, keine Sperre**. Ein freigegebener Dienst läuft mit allen Rechten des OpenChamber-Benutzers. Der Code ist klein und hier im Ordner `service/` vollständig einsehbar.
- Befehle aus den crontabs werden im Panel nur als Text angezeigt, nie als HTML. Sie können Zugangsdaten enthalten, falls solche in einer crontab stehen. Die Daten verlassen den Server nicht; die Erweiterung speichert nichts und spricht kein Netzwerk außer der lokalen Verbindung zu OpenChamber an.

## Entwicklung und Prüfung

```bash
npm ci                                              # im Repository-Root
npm test --workspace openchamber-cronjobs           # Parser, Sammler, echter Dienst-Prozess
npm run test:browser --workspace openchamber-cronjobs
npm run package --workspace openchamber-cronjobs    # → extensions/cronjobs/dist/cronjobs-<version>.zip
```

Quellcode des Panels ist `panel/app.js`; `npm run build` bündelt ihn mit dem SDK zu `panel/main.js` (klassisches IIFE, wie es OpenChamber verlangt). Der Dienst wird nicht gebündelt; er besteht aus drei ES-Modulen ohne Abhängigkeiten.

Optionaler Test gegen ein lokal installiertes OpenChamber: Er installiert die ZIP in ein neues, isoliertes Verzeichnis, gibt dort den Dienst frei, startet ihn über OpenChamber selbst, liest `/jobs` einmal und räumt danach auf. Die echte Installation und ihre Freigaben werden nicht angefasst.

```bash
OPENCHAMBER_WEB_DIR="$(npm root -g)/@openchamber/web" npm run verify:install --workspace openchamber-cronjobs
```
