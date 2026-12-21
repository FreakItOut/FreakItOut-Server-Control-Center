# Changelog

[English](CHANGELOG.md) | **Deutsch**

Alle nennenswerten Änderungen am FreakItOut Server Control Center. Das Format orientiert sich an
[Keep a Changelog](https://keepachangelog.com/de/1.1.0/), die Versionierung folgt
[Semantic Versioning](https://semver.org/lang/de/).

## [Unveröffentlicht]

## [1.2.0] - 2026-12-21

### Hinzugefügt
- Globale, rein lesende Item-Bestandssuche per Name oder ID über Inventar, Postfach, Auktionshaus
  und Gildenbank, mit Fundorten und Charakter-Links.
- Charakter-Umzug auf ein anderes Konto nur für offline befindliche Charaktere und nach Bestätigung.
- Interne Support-Notizen an Konto und Charakter, auch im Ticketdetail sichtbar, aber nicht im Spiel;
  Notizaktionen erscheinen ohne ihren Text im Aktionsprotokoll.
- Geplante Ansagen im Spiel täglich oder wöchentlich zu fester Minute, optional nur bei Spielern
  online, mit Testansage und Dedupe pro Tag; sie laufen nur bei geöffnetem Panel.
- Optionale Verschlüsselung von Datenbanksicherungen mit AES-256-GCM und scrypt
  (`.sql.gz.enc`/`.sql.enc`), DPAPI-geschützter Passwortspeicherung, Verifizierung/Rückholung per
  Passwort und Unterstützung vorhandener unverschlüsselter Sicherungen.
- Optionale Panel-Sperre per PIN (4–12 Ziffern), manuell und nach Inaktivität, mit Rate-Limit nach
  Fehlversuchen und Fail-closed bei beschädigter Sperrdatei.

### Geändert
- Charakter-Links in den Item-Suchergebnissen verwenden `charGuid`.
- Die Item-Lokalisierung fällt von der Locale-Spalte `ID` auf `entry` und danach auf den Basisnamen zurück.
- Backup-Einstellungen werden atomar geschrieben.
- Der ausgewählte Rückhol-Anker bleibt bei einem Fehler der Verifizierung oder Rückholung erhalten.
- Verifizierung und Rückholung akzeptieren ein eingegebenes Passwort, auch nach Änderung des
  gespeicherten Passworts.
- Das gespeicherte Backup-Passwort kann gelöscht werden.

### Sicherheit
- Sicherungen verwenden AES-256-GCM mit einem per scrypt abgeleiteten Schlüssel; der
  GCM-Authentifizierungs-Tag wird geprüft, bevor SQL an `mysql` übergeben wird.
- Die Panel-Sperre verhält sich bei beschädigter Sperrdatei fail-closed und begrenzt Fehlversuche.
- `panel-lock.json` wird atomar geschrieben und enthält nur Salt und scrypt-Hash, niemals eine Klartext-PIN.
- Interne Notiztexte werden nicht in das Audit-/Aktionsprotokoll geschrieben.

### Bekannte Einschränkungen
- Die EXE ist unsigniert.
- Die Panel-Sperre ist nur eine lokale Bildschirmsperre, und ihr Fehlversuchszähler existiert nur im
  aktuellen Prozess; sie ersetzt kein Windows-Benutzerkonto.
- Verschlüsselte Sicherungen sind ohne ihr Passwort nicht wiederherstellbar.
- Geplante Ansagen laufen nur bei geöffnetem Panel.
- Die Item-Suche ist rein lesend.

## [1.1.0] - 2026-12-19

### Hinzugefügt
- Panel-Update-Prüfung gegen das neueste GitHub-Release (GitHub Latest, 12-h-Cache, Notizen,
  „Release öffnen“, manueller Check; Dashboard-Banner + Einstellungen-Karte).
- Zugangsdaten-Verschlüsselung per Windows DPAPI/`safeStorage` für MySQL-/SOAP-Passwörter und
  Webhook-URL (transparente Migration, Export standardmäßig ohne Geheimnisse, optional mit
  Klartext, Import-Prüfung).
- Ticket-Benachrichtigungen + Sidebar-Badge (60-s-Wächter, neue Ticket-IDs).
- Spieler-Sitzungsprotokoll (60-s-Sampling, 500 Sitzungen, aktiv/beendet, Online-Dauer +
  Charakter-Info, Bots ausgeschlossen, Panel muss laufen).
- Quest-Reiter im Charakter-Detail (`character_queststatus`, lokalisierte Titel,
  Statusfilter/Suche, echte Fortschrittsziele, Timer, read-only).
- Vergleich versionierter Konfigurations-Sicherungen mit aktuellem Stand (read-only,
  symlink-geschützt).

### Geändert / Sicherheit
- `config.json` speichert Passwörter/Webhook-URL verschlüsselt (`dpapi:v1:`), Klartext nur im
  Speicher; Ciphertext bleibt bei Entschlüsselungsfehler erhalten.
- Hilfsfunktionen für Export/Import gehärtet; Panel-Update-URL-Allowlist/SemVer; weniger
  Config-Schreibvorgänge; Symlink-Härtung; Preload-Event-Check.

### Bekannte Einschränkungen
- Sitzungen nur approximativ (60 s, Panel muss laufen).
- DPAPI-Daten sind an Windows-Benutzer/PC gebunden.
- EXE unsigniert.

## [1.0.2] - 2026-11-19

### Geändert
- Projekt und Anwendung durchgängig von **FrakItOut** in **FreakItOut** umbenannt: App, Paketname,
  App-ID, Dokumentation und Release-Dateien.
- GitHub-Repository in `FreakItOut-Server-Control-Center` umbenannt; bestehende Links leiten weiter.

## [1.0.1] - 2026-11-19

### Hinzugefügt
- README (Deutsch und Englisch) weist jetzt darauf hin, dass auch vorhandene Repacks verwaltet
  werden können; die geführte Installation nutzt weiterhin die offizielle AzerothCore-Quelle.

### Behoben
- Beim ersten Start konnte kurz die Übersicht erscheinen, während der Einrichtungsstatus noch
  geprüft wurde — dadurch wirkte es, als würde der Assistent nicht laden. Jetzt erscheint eine
  Ladeanzeige, danach öffnet sich der Assistent bei unvollständiger Einrichtung.
- Schlägt die Prüfung des Einrichtungsstatus fehl, wird der Assistent angezeigt, statt das Panel
  stillschweigend als eingerichtet zu behandeln.

## [1.0.0] - 2026-11-18

Erste öffentliche Veröffentlichung. Das Panel entstand über 42 iterative Verbesserungsrunden;
dieser Eintrag fasst den Funktionsstand zum Release zusammen, statt jeden Zwischenschritt
aufzulisten.

### Hinzugefügt

**Installation und Updates**
- Geführte Einrichtung aus der offiziellen AzerothCore-Quelle inklusive Voraussetzungsprüfung,
  Klonen, CMake-Bau, Datenbankimport und Clientdaten.
- Update-Prüfung mit Commit-Liste, Sicherung vor dem Update, Datenbank-Rollback bei fehlgeschlagenem
  Import und erzwungenem Neubau nach Moduländerungen.
- Nächtliche Wartung (Sicherung → Update → Bau → Datenbank), geplante Weltserver-Neustarts mit
  Ansage im Spiel und optionaler Neustart bei RAM-Schwelle.
- Modulinstallation per Git-URL oder Kurzform `owner/repo`, mit Vorabprüfung, direkter
  Katalog-Installation, Sammelinstallation, optionalem SQL-Import, Konfigurationserzeugung und
  „Jetzt bauen“-Übergabe.
- Modul-Update-Prüfung per `git fetch`, Modulentfernung und versionierte Modul-Sicherungen.

**Serversteuerung**
- Worldserver, Authserver und MySQL starten, stoppen und neu starten, inklusive Startphasen.
- Live-Konsole mit Filtern pro Dienst, Suche, Sprung zum ersten Fehler und SOAP-Befehlseingabe.
- Portprüfung vor dem Start, Diagnose des Portbesitzers, Auto-Neustart nach Absturz und ein
  Dienst-Wächter für laufende, aber nicht erreichbare Dienste.
- Server-Verlauf, Ressourcenwerte, Systemverlauf (RAM/CPU, Datenbankgröße, freier Platz) und
  Log-Archiv mit Kontextsuche.

**Spieler und Support**
- Konten mit Suche, Blättern, Passwort-/GM-Stufen-/E-Mail-Änderung, Sperren/Entsperren,
  Sammel-Passwort-Reset und Sammel-Löschen mit Pflicht-Sicherung.
- Charaktere mit Inventar, Postfach, Umbenennen, Teleport, Talent-Reset und Löschen.
- Online-Spieler mit Zonen-/Klassenfilter und Schnellaktionen über SOAP.
- Gildenübersicht mit Mitgliederliste, Leiter und Gildenbank; Wirtschaftsübersicht mit Gold,
  Auktionen und Post.
- Bans mit Suche, manueller Bereinigung und optionalem täglichem Aufräumen.
- Support-Tickets aus `gm_ticket` mit Kommentaren, Antworten, Zuweisung, Abschließen und
  Wiederöffnen.
- Kontosicherheit mit GM-Konten, Sperren, Fehlanmeldungen, geteilten IPs und Inaktivität.

**Daten und Konfiguration**
- Komprimierte Datenbanksicherungen mit Aufbewahrung, Prüfung in Wegwerf-Datenbanken,
  Restore-Vorschau mit Zeilenvergleich und optionalem zweitem Sicherungsziel.
- Datenbank-Konsole nur lesend, mit automatischer Zeilenbegrenzung, Timeout, Verlauf und
  CSV-Export.
- Modul-Konfiguration mit Änderungsvorschau und versionierten Sicherungen.
- Raten-Vorlagen, direkter Editor für `worldserver.conf`/`authserver.conf` und
  Konfigurationsmigration nach Core-Updates.
- Aktionsprotokoll mit Bereichsfilter, Suche, Export und Aufbewahrungsgrenze.

**Komfort**
- Oberfläche auf Deutsch und Englisch, mit Übersetzungsprüfung in der Testsuite.
- Modernes Hell-/Dunkel-Theme, Befehlspalette, Favoriten und einklappbare Seitenleiste.
- Desktop-Benachrichtigungen, Meldungszentrale, Discord-Webhook, Tray und Panel-Autostart.
- Gesundheitscheck, Plattenplatz-Aufstellung, Aufräumhilfen und Diagnose-Export.

### Geändert
- Die externe Serverkonsole wurde durch eine einzige Konsole im Panel ersetzt.
- Serverstart nutzt unsichtbare Konsolen; die Datenbank öffnet kein Windows-Terminal-Fenster mehr.
- Das Beenden der Datenbank nutzt `mysqladmin shutdown`, weil MySQL 8.4 den lauschenden Socket in
  einem Kindprozess hält.

### Behoben
- Beim Datenbank-Stop konnten der MySQL-Kindprozess und Port 3306 weiterlaufen.
- Absturz der React-Ansicht auf der Ticket-Seite durch einen fehlenden `formatDate`-Import.
- Modul-Konfigurationen wurden in der Installationsliste nicht zugeordnet, wenn der Ordnername vom
  Conf-Namen abwich.
- Mehrere Routen-, i18n- und Build-Frische-Regressionen, die von der Prüfsuite erkannt wurden.

### Sicherheit
- Die Rechte der `config.json` sind auf den aktuellen Windows-Benutzer beschränkt.
- Die SQL-Konsole ist nur lesend und lehnt Mehrfach-Anweisungen, `INTO OUTFILE`, `LOAD_FILE`,
  `FOR UPDATE` und ähnliche gefährliche Konstrukte ab.
- Modul-SQL-Import und Restore erstellen zuerst eine Sicherung und brechen ab, wenn sie scheitert.
- Sammel-Löschen von Konten bricht ab, wenn die Pflicht-Sicherung fehlschlägt.

### Bekannte Einschränkungen
- Nur Windows.
- Die portable EXE ist nicht signiert; SmartScreen kann warnen.
- Das Panel verwaltet eine vorhandene AzerothCore-Installation; es liefert keinen Spielclient,
  keine Spieldaten und keinen Repack.
- Einige destruktive Wege (Restore, Sammel-Löschen, Modul-SQL) sind durch Sicherungen geschützt,
  wurden in automatisierten Tests aber nicht auf Produktionsdaten ausgeführt.
