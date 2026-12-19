'use strict'

/*
 * Unit-Test fuer system.configImport und system.configExport mit gemocktem
 * Electron-Dialog und temporaerem Store. Kein echtes Electron, keine DB.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')
const Module = require('module')

const store = require('../electron/store')

let dialogAntwort = { canceled: true }
const dialog = {
  showOpenDialog: async () => dialogAntwort,
  showSaveDialog: async () => dialogAntwort
}
const originalLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return { dialog, app: { getVersion: () => '1.0.2' }, shell: {}, BrowserWindow: {} }
  }
  return originalLoad.apply(this, arguments)
}
const system = require('../electron/api/system')

let fehler = 0
const check = (cond, label) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + label)
  if (!cond) fehler++
}
const abschnitt = t => console.log('\n=== ' + t + ' ===')

const fakeKrypto = {
  available: true,
  encryptString (s) {
    return Buffer.from('FAKE|' + Buffer.from(String(s), 'utf8').toString('hex'), 'utf8')
  },
  decryptString (buf) {
    const t = Buffer.from(buf).toString('utf8')
    if (!t.startsWith('FAKE|')) throw new Error('falscher Schluessel')
    return Buffer.from(t.slice(5), 'hex').toString('utf8')
  }
}
const kaputterKrypto = {
  available: true,
  encryptString: fakeKrypto.encryptString,
  decryptString () { throw new Error('anderer Benutzer') }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wowpanel-transfer-'))

async function main () {
  try {
    store.__intern.setzeKrypto(fakeKrypto)
    store.init(path.join(tmp, 'cfg'))
    store.write({
      mysql: { host: 'alt', password: 'altSecret' },
      soap: { password: 'altSoap' },
      webhook: { url: 'https://alt.example/hook', aktiv: true }
    })

    abschnitt('configImport mit verschluesselten Daten')
    const encDatei = path.join(tmp, 'import-enc.json')
    const encInhalt = store.__intern.verschluesselnFuerPlatte({
      mysql: { host: 'neu', password: 'importSecret' },
      soap: { password: 'importSoap' },
      profile: { liste: [{ name: 'i', daten: { mysql: { password: 'importNested' } } }] }
    })
    fs.writeFileSync(encDatei, JSON.stringify(encInhalt, null, 2), 'utf8')
    dialogAntwort = { canceled: false, filePaths: [encDatei] }
    const imp = await system.configImport()
    check(imp.ok === true, 'verschluesselter Import mit Fake-Krypto erfolgreich')
    check(imp.config.mysql.password === 'importSecret', 'Import liefert entschluesseltes Passwort')
    check(store.read().profile.liste[0].daten.mysql.password === 'importNested', 'verschachteltes Passwort entschluesselt')
    const cfgRoh = fs.readFileSync(store.filePathOf(), 'utf8')
    check(!cfgRoh.includes('importSecret') && cfgRoh.includes('dpapi:v1:'), 'gespeicherte Config enthaelt nur Ciphertext')

    abschnitt('configImport ohne/falschen Krypto wird abgelehnt')
    store.__intern.setzeKrypto(null)
    const vorherCache = JSON.stringify(store.read())
    const vorherDisk = fs.readFileSync(store.filePathOf())
    dialogAntwort = { canceled: false, filePaths: [encDatei] }
    const impOhne = await system.configImport()
    check(impOhne.ok === false && /verschlüsselte Zugangsdaten eines anderen Benutzers\/PCs/.test(impOhne.error), 'ohne Krypto klare Fehlermeldung')
    check(JSON.stringify(store.read()) === vorherCache, 'Cache bleibt bei abgelehntem Import unveraendert')
    check(Buffer.compare(fs.readFileSync(store.filePathOf()), vorherDisk) === 0, 'Datei bleibt bei abgelehntem Import unveraendert')

    store.__intern.setzeKrypto(kaputterKrypto)
    dialogAntwort = { canceled: false, filePaths: [encDatei] }
    const impFalsch = await system.configImport()
    check(impFalsch.ok === false && /verschlüsselte Zugangsdaten eines anderen Benutzers\/PCs/.test(impFalsch.error), 'falscher Krypto wird abgelehnt')
    check(JSON.stringify(store.read()) === vorherCache, 'Cache bleibt bei falschem Krypto unveraendert')

    abschnitt('configImport im Klartext')
    store.__intern.setzeKrypto(null)
    const klarDatei = path.join(tmp, 'import-klar.json')
    fs.writeFileSync(klarDatei, JSON.stringify({ mysql: { host: 'klartext', password: 'plainImport' } }), 'utf8')
    dialogAntwort = { canceled: false, filePaths: [klarDatei] }
    const impKlar = await system.configImport()
    check(impKlar.ok === true && store.read().mysql.password === 'plainImport', 'Klartext-Import funktioniert ohne Krypto')

    abschnitt('configExport darf aktive Config nicht ueberschreiben')
    store.__intern.setzeKrypto(fakeKrypto)
    store.write({ mysql: { password: 'exportSecret' }, webhook: { url: 'https://export.example/hook' } })
    const aktiv = store.filePathOf()
    const aktivInhalt = fs.readFileSync(aktiv)
    const aktivZiel = process.platform === 'win32' ? aktiv.toUpperCase() : aktiv
    dialogAntwort = { canceled: false, filePath: aktivZiel }
    let blockiert = false
    try {
      await system.configExport({ mitGeheimnissen: false })
    } catch (e) {
      blockiert = /Exportziel/.test(e.message)
    }
    check(blockiert, 'Export auf aktive Config wird abgelehnt (auch Gross/Klein)')
    check(Buffer.compare(fs.readFileSync(aktiv), aktivInhalt) === 0, 'aktive Config bleibt unveraendert')

    abschnitt('configExport mit und ohne Geheimnisse')
    let gehaertet = []
    const origHaerten = store.haerteZielBerechtigungen
    store.haerteZielBerechtigungen = p => { gehaertet.push(p); return true }
    try {
      const sicherZiel = path.join(tmp, 'export-sicher.json')
      dialogAntwort = { canceled: false, filePath: sicherZiel }
      const expSicher = await system.configExport({ mitGeheimnissen: false })
      check(expSicher.ok === true && expSicher.mitGeheimnissen === false, 'Export ohne Geheimnisse erfolgreich')
      const sicherJson = JSON.parse(fs.readFileSync(sicherZiel, 'utf8'))
      check(sicherJson.geheimnisseEntfernt === true, 'Export ohne Geheimnisse markiert geheimnisseEntfernt')
      check(sicherJson.mysql.password === '' && sicherJson.webhook.url === '', 'Passwoerter und webhook.url geleert')
      check(sicherJson.mysql.host === 'klartext', 'nicht-geheime Einstellungen bleiben erhalten')
      check(gehaertet.length === 0, 'ohne Geheimnisse keine Berechtigungshaertung noetig')

      const klarZiel = path.join(tmp, 'export-klar.json')
      dialogAntwort = { canceled: false, filePath: klarZiel }
      const expKlar = await system.configExport({ mitGeheimnissen: true })
      check(expKlar.ok === true && expKlar.mitGeheimnissen === true, 'Klartext-Export erfolgreich')
      const klarJson = JSON.parse(fs.readFileSync(klarZiel, 'utf8'))
      check(klarJson.mysql.password === 'exportSecret', 'Klartext-Export enthaelt Klartext-Passwort aus store.read()')
      check(klarJson.geheimnisseEntfernt === undefined, 'Klartext-Export ohne geheimnisseEntfernt')
      check(gehaertet.length === 1 && gehaertet[0] === klarZiel, 'Klartext-Export haertet Zieldatei')
    } finally {
      store.haerteZielBerechtigungen = origHaerten
    }
  } finally {
    Module._load = originalLoad
    store.__intern.setzeKrypto(null)
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_) {}
  }
}

main().then(() => {
  console.log('')
  console.log(fehler ? `${fehler} Pruefung(en) fehlgeschlagen.` : 'Konfig-Transfer: alle Pruefungen bestanden.')
  process.exitCode = fehler ? 1 : 0
}).catch(e => {
  console.error(e)
  process.exitCode = 1
})
