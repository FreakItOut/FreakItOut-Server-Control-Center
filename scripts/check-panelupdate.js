'use strict'

/*
 * Unit-Test fuer die reinen Hilfsfunktionen der Panel-Update-Pruefung
 * (Semver-Vergleich, Release-Auswertung, URL-Pruefung). Kein Netz, kein Electron.
 */

const panelupdate = require('../electron/api/panelupdate')
const { parseSemver, istNeuer, istErlaubteReleaseUrl, ergebnisAusRelease, cacheGueltig } = panelupdate.__intern

let fehler = 0
const check = (cond, label) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + label)
  if (!cond) fehler++
}
const abschnitt = t => console.log('\n=== ' + t + ' ===')

abschnitt('Semver numerisch')
check(JSON.stringify(parseSemver('v1.0.3')) === JSON.stringify([1, 0, 3]), 'v-Prefix wird toleriert')
check(JSON.stringify(parseSemver('1.2')) === JSON.stringify([1, 2, 0]), 'fehlende Stelle wird 0')
check(JSON.stringify(parseSemver('1.0.3-beta.1')) === JSON.stringify([1, 0, 3]), 'Pre-release-Suffix wird toleriert')
check(parseSemver('abc') === null, 'ungueltige Version ergibt null')
check(istNeuer('1.0.3', '1.0.2') === true, '1.0.3 neuer als 1.0.2')
check(istNeuer('1.0.10', '1.0.9') === true, 'numerischer Vergleich 10 > 9')
check(istNeuer('v1.0.2', '1.0.10') === false, '1.0.2 nicht neuer als 1.0.10')
check(istNeuer('1.0.2', '1.0.2') === false, 'gleiche Version nicht neuer')
check(istNeuer('1.1.0-rc1', '1.0.9') === true, 'Pre-release-Suffix stoert Vergleich nicht')
check(istNeuer('1.0.3', '1.0.3-beta') === true, '1.0.3 > 1.0.3-beta')
check(istNeuer('1.0.3-rc1', '1.0.3-beta') === true, '1.0.3-rc1 > 1.0.3-beta')
check(istNeuer('1.0.3-beta.2', '1.0.3-beta.1') === true, '1.0.3-beta.2 > 1.0.3-beta.1')
check(istNeuer('1.0.3-beta', '1.0.3-beta.1') === false, '1.0.3-beta < 1.0.3-beta.1')
check(istNeuer('1.0.3-beta.1', '1.0.3-beta') === true, '1.0.3-beta.1 > 1.0.3-beta')
check(istNeuer('1.0.3-alpha.1', '1.0.3-beta') === false, 'alpha < beta lexikalisch')

abschnitt('Release-URL')
const releaseBasis = 'https://github.com/FreakItOut/FreakItOut-Server-Control-Center/releases'
check(istErlaubteReleaseUrl(releaseBasis + '/tag/v1.0.3') === true, 'eigene Release-URL erlaubt')
check(istErlaubteReleaseUrl(releaseBasis) === true, 'Release-Uebersicht erlaubt')
check(istErlaubteReleaseUrl(releaseBasis + '/') === true, 'Release-Uebersicht mit Schraegstrich erlaubt')
check(istErlaubteReleaseUrl(releaseBasis + '-evil') === false, 'releases-evil abgelehnt')
check(istErlaubteReleaseUrl(releaseBasis + '-evil/tag/x') === false, 'releases-evil/tag abgelehnt')
check(istErlaubteReleaseUrl('https://github.com/anderer/repo/releases') === false, 'fremdes Repository abgelehnt')
check(istErlaubteReleaseUrl('https://github.com.evil/FreakItOut/FreakItOut-Server-Control-Center/releases') === false, 'andere Hosts abgelehnt')
check(istErlaubteReleaseUrl('http://github.com/FreakItOut/FreakItOut-Server-Control-Center/releases') === false, 'http abgelehnt')
check(istErlaubteReleaseUrl('https://user@github.com/FreakItOut/FreakItOut-Server-Control-Center/releases') === false, 'Userinfo abgelehnt')
check(istErlaubteReleaseUrl('https://user:pass@github.com/FreakItOut/FreakItOut-Server-Control-Center/releases') === false, 'Userinfo mit Passwort abgelehnt')
check(istErlaubteReleaseUrl('https://github.com:443/FreakItOut/FreakItOut-Server-Control-Center/releases') === false, 'expliziter Port abgelehnt')
check(istErlaubteReleaseUrl('https://github.com:8443/FreakItOut/FreakItOut-Server-Control-Center/releases') === false, 'abweichender Port abgelehnt')
check(istErlaubteReleaseUrl(releaseBasis + '\n/tag/x') === false, 'Kontrollzeichen abgelehnt')
check(istErlaubteReleaseUrl('file:///C:/Windows/System32/calc.exe') === false, 'lokaler Pfad abgelehnt')

abschnitt('Release-Auswertung')
const bodyLang = 'x'.repeat(5000)
const rel = {
  tag_name: 'v1.0.3',
  name: 'Version 1.0.3',
  html_url: 'https://github.com/FreakItOut/FreakItOut-Server-Control-Center/releases/tag/v1.0.3',
  body: bodyLang,
  published_at: '2026-12-01T10:00:00Z',
  assets: [
    { name: 'notes.txt', browser_download_url: 'https://example.test/notes.txt' },
    { name: 'Setup.exe', browser_download_url: 'https://example.test/Setup.exe' }
  ]
}
const erg = ergebnisAusRelease(rel, '1.0.2', '2026-12-19T00:00:00.000Z')
check(erg.ok === true && erg.neueste === '1.0.3', 'Tag v wird entfernt')
check(erg.verfuegbar === true, 'Update verfuegbar')
check(erg.titel === 'Version 1.0.3', 'Titel uebernommen')
check(erg.notizen.length === 4000, 'Notizen auf 4000 Zeichen gekuerzt')
check(erg.assetName === 'Setup.exe' && erg.assetUrl === 'https://example.test/Setup.exe', 'EXE-Asset bevorzugt')
check(erg.ausCache === false && erg.geprueft === '2026-12-19T00:00:00.000Z', 'geprueft/ausCache gesetzt')

abschnitt('Cache-Gueltigkeit')
const t = Date.parse('2026-12-19T12:00:00.000Z')
check(cacheGueltig({ zeit: '2026-12-19T06:00:00.000Z' }, t) === true, '6 Stunden alter Cache gueltig')
check(cacheGueltig({ zeit: '2026-12-19T00:00:00.000Z' }, t) === false, '12 Stunden alter Cache abgelaufen')
check(cacheGueltig(null, t) === false, 'kein Cache ungueltig')

console.log('')
console.log(fehler ? `${fehler} Pruefung(en) fehlgeschlagen.` : 'Panel-Update: alle Pruefungen bestanden.')
process.exitCode = fehler ? 1 : 0
