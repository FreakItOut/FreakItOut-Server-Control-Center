'use strict'

/*
 * Unit-Test fuer die Panel-Sperre (electron/api/panelsperre.js) mit
 * temporaerem Store. Keine DB, kein Electron.
 *
 * Prueft: atomarer Schreibpfad, fail-closed bei beschaedigter Datei,
 * PIN-Pruefung und Rate-Limit (5 Fehlversuche / 30 s, injizierbare Zeit).
 */

const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')

const store = require('../electron/store')
const panelsperre = require('../electron/api/panelsperre')

let fehler = 0
const check = (cond, label) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + label)
  if (!cond) fehler++
}
const abschnitt = t => console.log('\n=== ' + t + ' ===')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wowpanel-panelsperre-'))
const originalHaerte = store.haerteZielBerechtigungen

function erwarteFehler (fn, muster, label) {
  let text = ''
  try { fn() } catch (e) { text = e.message }
  check(!!text && muster.test(text), label + (text ? ` (${text})` : ''))
}

function tempDateien (ordner) {
  return fs.readdirSync(ordner).filter(n => n.startsWith('.panel-lock-'))
}

try {
  store.__intern.setzeKrypto(null)
  const cfgOrdner = path.join(tmp, 'cfg')
  store.init(cfgOrdner)
  const gehaertet = []
  store.haerteZielBerechtigungen = p => { gehaertet.push(p); return true }
  panelsperre.init(store)
  const datei = path.join(cfgOrdner, 'panel-lock.json')

  abschnitt('Startzustand, Dateipfad und fehlende Datei')
  const s0 = panelsperre.status()
  check(s0.enabled === false && typeof s0.autoLockMinutes === 'number' && !s0.fehler, 'Status anfangs deaktiviert (fehlende Datei = normal)')
  check(panelsperre.__intern.dateiPfad() === datei, 'Datei panel-lock.json neben config.json')
  check(panelsperre.pruefen({ pin: '1234' }).ok === false, 'pruefen ohne Datei ist false')

  abschnitt('Setzen: Validierung')
  erwarteFehler(() => panelsperre.setzen({ enabled: true }), /PIN/, 'Aktivieren ohne PIN abgelehnt')
  erwarteFehler(() => panelsperre.setzen({ enabled: true, pin: '123' }), /4 bis 12/, 'zu kurze PIN abgelehnt')
  erwarteFehler(() => panelsperre.setzen({ enabled: true, pin: '1234567890123' }), /4 bis 12/, 'zu lange PIN abgelehnt')
  erwarteFehler(() => panelsperre.setzen({ enabled: true, pin: 'abcd' }), /4 bis 12/, 'nicht-numerische PIN abgelehnt')
  erwarteFehler(() => panelsperre.setzen({ enabled: true, pin: '12 34' }), /4 bis 12/, 'PIN mit Leerzeichen abgelehnt')

  abschnitt('Aktivieren, atomare Datei und Pruefung')
  const set1 = panelsperre.setzen({ enabled: true, pin: '482913', autoLockMinutes: 10 })
  check(set1.ok === true && set1.status.enabled === true && set1.status.autoLockMinutes === 10, 'Sperre aktiviert mit 10 Minuten')
  check(fs.existsSync(datei), 'panel-lock.json wurde angelegt')
  check(gehaertet.length === 1 && path.dirname(gehaertet[0]) === cfgOrdner && /\.panel-lock-.*\.tmp$/.test(path.basename(gehaertet[0])), 'Temp-Datei im selben Ordner wurde vor dem Umbenennen gehaertet')
  check(tempDateien(cfgOrdner).length === 0, 'keine Temp-Datei nach erfolgreichem Schreiben')
  const rohText = fs.readFileSync(datei, 'utf8')
  const roh = JSON.parse(rohText)
  check(roh.enabled === true && typeof roh.salt === 'string' && roh.salt.length === 32 && typeof roh.hash === 'string' && roh.hash.length === 64, 'Salt (16 Bytes hex) und scrypt-Hash (32 Bytes hex) gespeichert')
  check(!('pin' in roh) && !rohText.includes('482913'), 'PIN steht nicht in der Datei')
  check(!JSON.stringify(store.read()).includes('482913'), 'PIN nicht in config.json')
  const cfgText = fs.readFileSync(store.filePathOf(), 'utf8')
  check(!cfgText.includes('panel-lock') && !cfgText.includes('482913'), 'Sperre liegt nicht in config.json')

  check(panelsperre.pruefen({ pin: '482913' }).ok === true, 'richtige PIN wird akzeptiert')
  check(panelsperre.pruefen({ pin: '482914' }).ok === false, 'falsche PIN wird abgelehnt')
  check(panelsperre.pruefen({ pin: '482913' }).ok === true, 'richtige PIN setzt Fehlerzaehler zurueck')
  check(panelsperre.pruefen({ pin: 'abc' }).ok === false, 'ungueltige PIN wird abgelehnt')
  check(panelsperre.pruefen({}).ok === false, 'fehlende PIN wird abgelehnt')
  check(panelsperre.pruefen({ pin: '482913' }).ok === true, 'erneut richtige PIN ok')
  check(panelsperre.status().enabled === true && panelsperre.status().autoLockMinutes === 10, 'status liefert enabled und autoLockMinutes')

  abschnitt('Atomar: fehlgeschlagenes rename laesst Altdatei unveraendert')
  const vorherText = fs.readFileSync(datei, 'utf8')
  const origRename = fs.renameSync
  fs.renameSync = () => { throw new Error('rename kaputt') }
  let renameFehler = ''
  try {
    panelsperre.setzen({ enabled: true, pin: '555555', currentPin: '482913' })
  } catch (e) { renameFehler = e.message }
  finally { fs.renameSync = origRename }
  check(/rename kaputt/.test(renameFehler), 'Schreibfehler wird gemeldet')
  check(fs.readFileSync(datei, 'utf8') === vorherText, 'bestehende Sperrdatei bleibt unveraendert')
  check(tempDateien(cfgOrdner).length === 0, 'Temp-Datei wird nach Fehler aufgeraeumt')
  check(panelsperre.pruefen({ pin: '482913' }).ok === true, 'alte PIN gilt nach fehlgeschlagenem Schreiben weiter')

  abschnitt('PIN aendern nur mit aktueller PIN')
  panelsperre.__intern.setzeDrosselZurueck()
  erwarteFehler(() => panelsperre.setzen({ enabled: true, pin: '998877' }), /aktuelle PIN/, 'PIN-Wechsel ohne currentPin abgelehnt')
  erwarteFehler(() => panelsperre.setzen({ enabled: false, currentPin: '0000' }), /aktuelle PIN/, 'Deaktivieren mit falscher PIN abgelehnt')
  check(panelsperre.status().enabled === true, 'nach abgelehntem Versuch weiter aktiv')
  const set2 = panelsperre.setzen({ enabled: true, pin: '998877', currentPin: '482913' })
  check(set2.ok === true && set2.status.enabled === true, 'PIN-Wechsel mit richtiger currentPin')
  check(panelsperre.pruefen({ pin: '482913' }).ok === false, 'alte PIN gilt nicht mehr')
  check(panelsperre.pruefen({ pin: '998877' }).ok === true, 'neue PIN gilt')

  abschnitt('autoLockMinutes klemmen')
  const setClamp = panelsperre.setzen({ enabled: true, currentPin: '998877', autoLockMinutes: 999 })
  check(setClamp.ok === true && setClamp.status.autoLockMinutes === 240, '999 wird auf 240 begrenzt')
  const setMin = panelsperre.setzen({ enabled: true, currentPin: '998877', autoLockMinutes: -5 })
  check(setMin.ok === true && setMin.status.autoLockMinutes === 0, 'negative Minuten werden auf 0 begrenzt')
  const setKeep = panelsperre.setzen({ enabled: true, currentPin: '998877' })
  check(setKeep.ok === true && setKeep.status.autoLockMinutes === 0, 'ohne Angabe bleibt autoLockMinutes erhalten')

  abschnitt('Deaktivieren und erneut aktivieren')
  const setAus = panelsperre.setzen({ enabled: false, currentPin: '998877' })
  check(setAus.ok === true && setAus.status.enabled === false, 'Sperre deaktiviert')
  const ausRoh = JSON.parse(fs.readFileSync(datei, 'utf8'))
  check(ausRoh.enabled === false && ausRoh.hash === '' && ausRoh.salt === '', 'Deaktivieren loescht hash und salt')
  check(panelsperre.pruefen({ pin: '998877' }).ok === false, 'nach Deaktivieren keine PIN-Pruefung')
  erwarteFehler(() => panelsperre.setzen({ enabled: true }), /PIN/, 'Aktivieren ohne PIN nach Deaktivierung abgelehnt')
  const setNeu = panelsperre.setzen({ enabled: true, pin: '123456' })
  check(setNeu.ok === true && panelsperre.pruefen({ pin: '123456' }).ok === true, 'erneutes Aktivieren funktioniert')

  abschnitt('Beschaedigte Datei: fail-closed und nicht umgehbar')
  const guteDatei = fs.readFileSync(datei, 'utf8')
  const gutePin = '123456'
  fs.writeFileSync(datei, '{kaputt', 'utf8')
  const korruptStatus = panelsperre.status()
  check(korruptStatus.enabled === true && typeof korruptStatus.fehler === 'string' && /beschädigt/i.test(korruptStatus.fehler), 'status: beschaedigte Datei gilt als aktive Sperre mit Fehlermeldung')
  const korruptPruef = panelsperre.pruefen({ pin: gutePin })
  check(korruptPruef.ok === false && typeof korruptPruef.fehler === 'string' && !korruptPruef.gesperrt, 'pruefen liefert ok:false mit fehler (nie ok)')
  check(panelsperre.__intern.lesen().beschaedigt === true, 'lesen markiert Datei als beschaedigt')
  erwarteFehler(() => panelsperre.setzen({ enabled: false, currentPin: gutePin }), /beschädigt/, 'setzen bricht bei beschaedigter Datei ab')
  erwarteFehler(() => panelsperre.setzen({ enabled: true, pin: '999999' }), /beschädigt/, 'auch Aktivieren umgeht beschaedigte Datei nicht')
  check(fs.readFileSync(datei, 'utf8') === '{kaputt', 'beschaedigte Datei bleibt unveraendert')
  fs.writeFileSync(datei, '[]', 'utf8')
  check(panelsperre.status().enabled === true && /beschädigt/i.test(panelsperre.status().fehler), 'JSON-Array gilt als beschaedigt')
  fs.writeFileSync(datei, JSON.stringify({ enabled: true, salt: '', hash: '', autoLockMinutes: 15 }), 'utf8')
  check(panelsperre.status().enabled === true && /beschädigt/i.test(panelsperre.status().fehler), 'aktiv ohne Salt/Hash gilt als beschaedigt')
  fs.writeFileSync(datei, guteDatei, 'utf8')
  check(panelsperre.status().enabled === true && !panelsperre.status().fehler, 'reparierte Datei funktioniert wieder')
  check(panelsperre.pruefen({ pin: gutePin }).ok === true, 'PIN der reparierten Datei gilt')

  abschnitt('Rate-Limit: 5 Fehlversuche sperren 30 Sekunden')
  let jetzt = 1000000
  panelsperre.__intern.setzeZeit(() => jetzt)
  panelsperre.__intern.setzeDrosselZurueck()
  let scryptAufrufe = 0
  const origScrypt = crypto.scryptSync
  crypto.scryptSync = (...args) => { scryptAufrufe++; return origScrypt(...args) }
  try {
    let r = null
    for (let i = 1; i <= 4; i++) {
      r = panelsperre.pruefen({ pin: '000000' })
      check(r.ok === false && !r.gesperrt, `Fehlversuch ${i}: noch nicht gesperrt`)
    }
    r = panelsperre.pruefen({ pin: '000000' })
    check(r.ok === false && r.gesperrt === true && r.warteSekunden === 30, '5. Fehlversuch sperrt 30 Sekunden')
    const vorSperre = scryptAufrufe
    const waehrend = panelsperre.pruefen({ pin: gutePin })
    check(waehrend.ok === false && waehrend.gesperrt === true && waehrend.warteSekunden > 0 && waehrend.warteSekunden <= 30, 'richtige PIN waehrend Sperre wird abgelehnt')
    check(scryptAufrufe === vorSperre, 'waehrend Sperre laeuft kein scrypt')
    erwarteFehler(() => panelsperre.setzen({ enabled: true, pin: '777777', currentPin: gutePin }), /Fehlversuche|Sekunden/, 'setzen nutzt dieselbe Drosselung')

    jetzt += 30000
    check(panelsperre.pruefen({ pin: gutePin }).ok === true, 'nach Ablauf der 30 s ist richtige PIN wieder ok')

    panelsperre.__intern.setzeDrosselZurueck()
    for (let i = 0; i < 4; i++) panelsperre.pruefen({ pin: '000000' })
    check(panelsperre.pruefen({ pin: gutePin }).ok === true, 'Erfolg setzt den Zaehler zurueck')
    for (let i = 0; i < 4; i++) {
      r = panelsperre.pruefen({ pin: '000000' })
    }
    check(r.ok === false && !r.gesperrt, 'nach Erfolg sind wieder 4 Fehlversuche frei')
    check(panelsperre.pruefen({ pin: gutePin }).ok === true, 'weitere richtige PIN ok')

    panelsperre.__intern.setzeDrosselZurueck()
    for (let i = 0; i < 4; i++) {
      erwarteFehler(() => panelsperre.setzen({ enabled: true, pin: '777777', currentPin: 'falsch' }), /aktuelle PIN/, `setzen-Fehlversuch ${i + 1}`)
    }
    erwarteFehler(() => panelsperre.setzen({ enabled: true, pin: '777777', currentPin: 'falsch' }), /Fehlversuche/, '5. falsche currentPin sperrt')
    erwarteFehler(() => panelsperre.setzen({ enabled: true, pin: '777777', currentPin: gutePin }), /Fehlversuche|Sekunden/, 'gesperrtes setzen lehnt auch richtige currentPin ab')
    jetzt += 31000
    const nachSperre = panelsperre.setzen({ enabled: true, pin: '777777', currentPin: gutePin })
    check(nachSperre.ok === true && panelsperre.pruefen({ pin: '777777' }).ok === true, 'nach Sperrablauf setzt setzen die neue PIN')
  } finally {
    crypto.scryptSync = origScrypt
    panelsperre.__intern.setzeZeit(null)
    panelsperre.__intern.setzeDrosselZurueck()
  }
} finally {
  store.haerteZielBerechtigungen = originalHaerte
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_) {}
}

console.log('')
console.log(fehler ? `${fehler} Pruefung(en) fehlgeschlagen.` : 'Panel-Sperre: alle Pruefungen bestanden.')
process.exitCode = fehler ? 1 : 0
