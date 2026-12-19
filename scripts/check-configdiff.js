'use strict'

/*
 * Unit-Test fuer den Konfigurations-Sicherungsvergleich:
 * pure Diff-Funktion (__intern.diffZeilen) und sicherungVergleichen mit
 * temporaerer Store- und Konfigurationsdatei. Kein Electron, keine DB.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')

const store = require('../electron/store')
const sicherung = require('../electron/api/sicherung')
const configEditor = require('../electron/api/config-editor')

let fehler = 0
const check = (cond, label) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + label)
  if (!cond) fehler++
}
const abschnitt = t => console.log('\n=== ' + t + ' ===')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wowpanel-configdiff-'))
const storeDir = path.join(tmp, 'store')
const confDir = path.join(tmp, 'conf')
fs.mkdirSync(confDir, { recursive: true })

try {
  store.__intern.setzeKrypto(null)
  store.init(storeDir)
  store.write({ server: { worldConfDir: confDir } })

  const diff = configEditor.__intern.diffZeilen

  abschnitt('Pure Diff-Funktion')
  const d1 = diff('A=1\r\nB=2\r\nC=3', 'A=1\nB=neu\nC=3')
  check(JSON.stringify(d1.entfernt) === JSON.stringify(['B=2']), 'entfernt enthaelt nur die Backup-Zeile')
  check(JSON.stringify(d1.hinzugefuegt) === JSON.stringify(['B=neu']), 'hinzugefuegt enthaelt die neue Zeile')
  check(d1.gleich === 2, 'gemeinsame Zeilen gezaehlt')
  const dAnhang = diff('A=1\nB=2\nC=3', 'A=1\nB=2\nC=3\nD=4')
  check(JSON.stringify(dAnhang.entfernt) === JSON.stringify([]) && JSON.stringify(dAnhang.hinzugefuegt) === JSON.stringify(['D=4']), 'angehaengte Zeile erkannt')

  const d2 = diff('A=1\r\nB=2\r\nC=3\r\n', 'A=1\nB=2\nC=3\n')
  check(d2.entfernt.length === 0 && d2.hinzugefuegt.length === 0, 'CRLF/LF-Unterschied ergibt keinen Diff')
  check(d2.gleich === 4, 'alle Zeilen gleich (inkl. Schlusszeile)')

  const d3 = diff('', '')
  check(d3.entfernt.length === 0 && d3.hinzugefuegt.length === 0 && d3.gleich === 0, 'leere Dateien')

  const d4 = diff('nur alt\n', 'nur neu')
  check(d4.entfernt[0] === 'nur alt' && d4.hinzugefuegt[0] === 'nur neu', 'komplett anderer Inhalt')

  abschnitt('Sicherung vergleichen')
  const confPfad = path.join(confDir, 'worldserver.conf')
  fs.writeFileSync(confPfad, 'A=1\nB=2\nC=3', 'utf8')
  const gesichert = sicherung.sichern(confPfad)
  check(!!gesichert.neu && fs.existsSync(gesichert.neu), 'Testsicherung mit Zeitstempel angelegt')
  fs.writeFileSync(confPfad, 'A=1\nB=neu\nC=3', 'utf8')
  const vorher = fs.readFileSync(confPfad, 'utf8')

  const vgl = configEditor.sicherungVergleichen({ file: 'world', pfad: gesichert.neu })
  check(vgl.ok === true, 'Vergleich meldet ok')
  check(vgl.name === path.basename(gesichert.neu), 'Sicherungsname uebernommen')
  check(typeof vgl.zeit === 'string' && vgl.zeit.length > 0, 'Zeitstempel enthalten')
  check(JSON.stringify(vgl.entfernt) === JSON.stringify(['B=2']), 'entfernt korrekt')
  check(JSON.stringify(vgl.hinzugefuegt) === JSON.stringify(['B=neu']), 'hinzugefuegt korrekt')
  check(vgl.gleich === 2, 'gleich korrekt')
  check(fs.readFileSync(confPfad, 'utf8') === vorher, 'aktuelle Datei bleibt unveraendert')

  const vglAlt = configEditor.sicherungVergleichen({ file: 'world', pfad: confPfad + '.bak' })
  check(vglAlt.ok === true && vglAlt.hinzugefuegt.includes('B=neu'), '.bak-Sicherung ist erlaubt')

  // Identischer Stand: leere Listen
  fs.copyFileSync(gesichert.neu, confPfad)
  const vglGleich = configEditor.sicherungVergleichen({ file: 'world', pfad: gesichert.neu })
  check(vglGleich.entfernt.length === 0 && vglGleich.hinzugefuegt.length === 0, 'identischer Stand ergibt leere Arrays')

  abschnitt('Pfad-Prüfung')
  const fremd = path.join(tmp, 'fremd.conf')
  fs.writeFileSync(fremd, 'X=1', 'utf8')
  let blockiert = false
  try {
    configEditor.sicherungVergleichen({ file: 'world', pfad: fremd })
  } catch (e) {
    blockiert = /keine Sicherung/i.test(e.message)
  }
  check(blockiert, 'beliebiger Pfad wird abgelehnt')
  let ohne = false
  try {
    configEditor.sicherungVergleichen({ file: 'world' })
  } catch (e) {
    ohne = true
  }
  check(ohne, 'fehlender Pfad wird abgelehnt')

  abschnitt('Sicherungsordner als Symlink/Junction')
  const backupOrdner = sicherung.sicherungsOrdner(confPfad)
  const aussen = path.join(tmp, 'aussen')
  const backupName = path.basename(gesichert.neu)
  let junctionAngelegt = false
  try {
    const backupInhalt = fs.readFileSync(gesichert.neu)
    fs.rmSync(backupOrdner, { recursive: true, force: true })
    fs.mkdirSync(aussen, { recursive: true })
    fs.writeFileSync(path.join(aussen, backupName), backupInhalt)
    fs.symlinkSync(aussen, backupOrdner, process.platform === 'win32' ? 'junction' : 'dir')
    junctionAngelegt = true
  } catch (_) {}
  if (junctionAngelegt) {
    let abgelehnt = false
    try {
      configEditor.sicherungVergleichen({ file: 'world', pfad: path.join(backupOrdner, backupName) })
    } catch (e) {
      abgelehnt = /keine Sicherung/i.test(e.message)
    }
    check(abgelehnt, 'Sicherungsordner als Symlink/Junction wird abgelehnt')
    try { fs.unlinkSync(backupOrdner) } catch (_) {
      try { fs.rmdirSync(backupOrdner) } catch (_) {}
    }
  } else {
    console.log('  OK   Junction-Test uebersprungen (keine Berechtigung fuer Symlink/Junction)')
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_) {}
}

console.log('')
console.log(fehler ? `${fehler} Pruefung(en) fehlgeschlagen.` : 'Konfig-Diff: alle Pruefungen bestanden.')
process.exitCode = fehler ? 1 : 0
