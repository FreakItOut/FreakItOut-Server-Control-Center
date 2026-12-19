'use strict'

/*
 * Unit-Test fuer die Verschluesselung der Zugangsdaten in electron/store.js.
 * Laeuft ohne Electron und ohne Datenbank mit Fake-Krypto und temporaeren
 * Store-Verzeichnissen.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')

const store = require('../electron/store')

let fehler = 0
const check = (cond, label) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + label)
  if (!cond) fehler++
}
const abschnitt = t => console.log('\n=== ' + t + ' ===')

const PRAEFIX = 'dpapi:v1:'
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

const tmpVerzeichnisse = []
function neuesVerzeichnis (name) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `wowpanel-${name}-`))
  tmpVerzeichnisse.push(d)
  return path.join(d, 'cfg')
}
const liesDatei = p => fs.readFileSync(p, 'utf8')
const zaehleVorkommen = (text, teil) => text.split(teil).length - 1

try {
  /* ---------------------------------------------------- Schreiben + Lesen */
  abschnitt('Verschluesseln auf der Platte')
  store.__intern.setzeKrypto(fakeKrypto)
  store.init(neuesVerzeichnis('krypto1'))
  store.write({
    mysql: { password: 'geheim123' },
    soap: { password: 'soapSecret' },
    webhook: { url: 'https://discord.example/api/webhooks/abc' },
    profile: {
      liste: [
        { name: 'profil1', daten: { mysql: { password: 'profilSecret' }, soap: { password: '' } } }
      ]
    }
  })
  const datei = store.filePathOf()
  const roh = liesDatei(datei)
  check(!roh.includes('geheim123'), 'Datei enthaelt kein Klartext-Passwort (mysql)')
  check(!roh.includes('soapSecret'), 'Datei enthaelt kein Klartext-Passwort (soap)')
  check(!roh.includes('discord.example'), 'Datei enthaelt keine Klartext-Webhook-URL')
  check(!roh.includes('profilSecret'), 'Datei enthaelt kein Klartext-Passwort im verschachtelten Profil')
  check(roh.includes(PRAEFIX), 'Datei enthaelt dpapi:v1:-Praefix')
  check(zaehleVorkommen(roh, PRAEFIX) === 4, 'genau vier Geheimnisse verschluesselt')

  const gelesen = store.read()
  check(gelesen.mysql.password === 'geheim123', 'read() liefert mysql.handle im Klartext')
  check(gelesen.soap.password === 'soapSecret', 'read() liefert soap.passwort im Klartext')
  check(gelesen.webhook.url === 'https://discord.example/api/webhooks/abc', 'read() liefert webhook.url im Klartext')
  check(gelesen.profile.liste[0].daten.mysql.password === 'profilSecret', 'read() liefert verschachteltes Profil-Passwort im Klartext')
  check(gelesen.profile.liste[0].daten.soap.password === '', 'leeres Passwort bleibt leer')

  /* ----------------------------------------- Kein Doppelverschluesseln */
  abschnitt('Kein doppeltes Verschlüsseln')
  store.write({ mysql: { host: '127.0.0.1' } })
  const roh2 = liesDatei(datei)
  check(zaehleVorkommen(roh2, PRAEFIX) === 4, 'zweites Speichern verschluesselt nicht doppelt')
  check(!roh2.includes(PRAEFIX + PRAEFIX), 'kein doppeltes Praefix')
  const schonVerschluesselt = PRAEFIX + Buffer.from('egal').toString('base64')
  const kopie = store.__intern.verschluesselnFuerPlatte({ mysql: { password: schonVerschluesselt } })
  check(kopie.mysql.password === schonVerschluesselt, 'bereits verschluesselter Wert bleibt unveraendert')

  /* --------------------------------------------------------- Migration */
  abschnitt('Migration eines Klartext-Stands')
  store.__intern.setzeKrypto(null)
  store.init(neuesVerzeichnis('krypto2'))
  store.write({
    mysql: { password: 'migrateSecret' },
    soap: { password: 'soapMig' },
    webhook: { url: 'https://example.test/hook' },
    profile: { liste: [{ name: 'm', daten: { mysql: { password: 'nestedMig' } } }] }
  })
  const migDatei = store.filePathOf()
  const migKlartext = liesDatei(migDatei)
  check(migKlartext.includes('migrateSecret'), 'Ausgangslage: Klartext in der Datei')
  const ohneKryptoVorher = liesDatei(migDatei)
  const ohneKrypto = store.migrateSecrets()
  check(ohneKrypto.ok === false && ohneKrypto.verschluesselt === 0, 'ohne Krypto keine Migration und kein Absturz')
  check(liesDatei(migDatei) === ohneKryptoVorher, 'ohne Krypto wird die Datei nicht geschrieben')

  store.__intern.setzeKrypto(fakeKrypto)
  const mig = store.migrateSecrets()
  check(mig.ok === true, 'migrateSecrets meldet ok')
  check(mig.verschluesselt === 4, 'migrateSecrets zaehlt vier verschluesselte Geheimnisse')
  const migRoh = liesDatei(migDatei)
  check(!migRoh.includes('migrateSecret') && !migRoh.includes('nestedMig'), 'nach Migration kein Klartext mehr in der Datei')
  check(migRoh.includes(PRAEFIX), 'nach Migration dpapi:v1:-Praefix vorhanden')
  store.reload()
  const nachMig = store.read()
  check(nachMig.mysql.password === 'migrateSecret', 'nach Migration liefert read() den Klartext')
  check(nachMig.profile.liste[0].daten.mysql.password === 'nestedMig', 'nach Migration auch verschachteltes Passwort lesbar')

  // Zweiter Aufruf auf dem bereits entschluesselten Cache darf nicht erneut schreiben.
  const vorherInhalt = fs.readFileSync(migDatei)
  const vorherMtime = fs.statSync(migDatei).mtimeMs
  const migZweiter = store.migrateSecrets()
  check(migZweiter.ok === true && migZweiter.verschluesselt === 0, 'zweiter migrateSecrets-Aufruf zaehlt 0 (rohe Datei)')
  check(Buffer.compare(fs.readFileSync(migDatei), vorherInhalt) === 0, 'Dateiinhalt nach zweitem Aufruf bytegleich')
  check(fs.statSync(migDatei).mtimeMs === vorherMtime, 'mtime nach zweitem Aufruf unveraendert')

  /* ------------------------------------------------- Entschluesselungsfehler */
  abschnitt('Entschluesselung schlaegt fehl')
  store.__intern.setzeKrypto(fakeKrypto)
  store.init(neuesVerzeichnis('krypto3'))
  store.write({ mysql: { password: 'kaputtSecret' }, soap: { password: 'auchKaputt' } })
  const kaputt = {
    available: true,
    encryptString: fakeKrypto.encryptString,
    decryptString () { throw new Error('anderer Benutzer') }
  }
  store.__intern.setzeKrypto(kaputt)
  let meldungen = []
  const origError = console.error
  console.error = (...args) => { meldungen.push(args.join(' ')) }
  try {
    store.reload()
    const leer = store.read()
    check(leer.mysql.password === '', 'gescheiterte Entschluesselung liefert leeren String')
    check(leer.soap.password === '', 'auch zweiter Wert wird leer')
  } finally {
    console.error = origError
  }
  check(meldungen.length === 1, 'Fehler wird genau einmal protokolliert')
  check(!meldungen.join(' ').includes('kaputtSecret'), 'Fehlermeldung nennt kein Geheimnis')

  /* ------------------------------------------------------- Export-Redaktion */
  abschnitt('Export ohne Geheimnisse')
  store.__intern.setzeKrypto(fakeKrypto)
  store.init(neuesVerzeichnis('krypto4'))
  store.write({
    mysql: { host: 'db', password: 'exportSecret' },
    soap: { password: 'soapExport' },
    webhook: { url: 'https://hook.example/x', aktiv: true },
    profile: { liste: [{ name: 'p', daten: { mysql: { password: 'nestedExport' } } }] }
  })
  const original = store.read()
  const redigiert = store.redigiereGeheimnisse(original)
  check(redigiert.geheimnisseEntfernt === true, 'Zusatzfeld geheimnisseEntfernt gesetzt')
  check(redigiert.mysql.password === '', 'mysql.passwort geleert')
  check(redigiert.soap.password === '', 'soap.passwort geleert')
  check(redigiert.webhook.url === '', 'webhook.url geleert')
  check(redigiert.profile.liste[0].daten.mysql.password === '', 'verschachteltes Passwort geleert')
  check(redigiert.mysql.host === 'db' && redigiert.webhook.aktiv === true, 'nicht-geheime Werte bleiben erhalten')
  check(original.mysql.password === 'exportSecret', 'Original-Konfiguration unveraendert')

  /* ------------------------------------------------------- Pfadwechsel */
  abschnitt('Pfadwechsel leert den Cache')
  store.__intern.setzeKrypto(null)
  const dirA = neuesVerzeichnis('pfadA')
  const dirB = neuesVerzeichnis('pfadB')
  store.init(dirA)
  store.write({ mysql: { host: 'host-A' } })
  check(store.read().mysql.host === 'host-A', 'Pfad A liefert Wert A')
  fs.mkdirSync(dirB, { recursive: true })
  fs.writeFileSync(path.join(dirB, 'config.json'), JSON.stringify({ mysql: { host: 'host-B' } }), 'utf8')
  store.init(dirB)
  check(store.read().mysql.host === 'host-B', 'nach init mit Pfad B wird Wert B geliefert (kein alter Cache)')

  /* ------------------------------------------- Ciphertext-Erhalt bei Fehler */
  abschnitt('Entschluesselungsfehler zerstoert Ciphertext nicht')
  store.__intern.setzeKrypto(fakeKrypto)
  store.init(neuesVerzeichnis('krypto5'))
  store.write({
    mysql: { password: 'originalSecret' },
    webhook: { url: 'https://original.example/hook' },
    profile: { liste: [{ name: 'p', daten: { mysql: { password: 'originalNested' } } }] }
  })
  const erhaltDatei = store.filePathOf()
  const encVorher = JSON.parse(liesDatei(erhaltDatei))
  const origMysql = encVorher.mysql.password
  const origWebhook = encVorher.webhook.url
  const origNested = encVorher.profile.liste[0].daten.mysql.password
  check(origMysql.startsWith(PRAEFIX) && origWebhook.startsWith(PRAEFIX) && origNested.startsWith(PRAEFIX), 'Ausgangslage: drei Ciphertexte auf der Platte')
  const nurDecryptKaputt = {
    available: true,
    encryptString: fakeKrypto.encryptString,
    decryptString () { throw new Error('anderer PC') }
  }
  store.__intern.setzeKrypto(nurDecryptKaputt)
  store.reload()
  const unlesbar = store.read()
  check(unlesbar.mysql.password === '' && unlesbar.webhook.url === '' && unlesbar.profile.liste[0].daten.mysql.password === '', 'read() liefert bei Fehler leere Strings')
  store.write({ panelUpdateCache: { zeit: new Date().toISOString(), ergebnis: { ok: true } } })
  const nachUnrelated = JSON.parse(liesDatei(erhaltDatei))
  check(nachUnrelated.mysql.password === origMysql, 'unabhaengiger write erhaelt mysql-Ciphertext exakt')
  check(nachUnrelated.webhook.url === origWebhook, 'unabhaengiger write erhaelt webhook-Ciphertext exakt')
  check(nachUnrelated.profile.liste[0].daten.mysql.password === origNested, 'unabhaengiger write erhaelt verschachtelten Ciphertext exakt')

  // Regression: vollstaendiges cfg-Objekt wie bei settings.save mit unveraenderten Leerwerten
  const voll = JSON.parse(JSON.stringify(store.read()))
  voll.mysql.host = 'andererHost'
  store.write(voll)
  const nachVoll = JSON.parse(liesDatei(erhaltDatei))
  check(nachVoll.mysql.host === 'andererHost', 'volles cfg-Objekt uebernimmt geaendertes Nicht-Geheimnis')
  check(nachVoll.mysql.password === origMysql, 'volles cfg-Objekt erhaelt mysql-Ciphertext exakt')
  check(nachVoll.webhook.url === origWebhook, 'volles cfg-Objekt erhaelt webhook-Ciphertext exakt')
  check(nachVoll.profile.liste[0].daten.mysql.password === origNested, 'volles cfg-Objekt erhaelt verschachtelten Ciphertext exakt')

  // Neuer, abweichender Passwortwert wird verschluesselt
  store.write({ mysql: { password: 'neuSecret' } })
  const nachNeu = JSON.parse(liesDatei(erhaltDatei))
  check(nachNeu.mysql.password !== origMysql && nachNeu.mysql.password.startsWith(PRAEFIX), 'neuer Wert wird neu verschluesselt')
  check(!liesDatei(erhaltDatei).includes('neuSecret'), 'neuer Wert steht nicht im Klartext in der Datei')
  store.__intern.setzeKrypto(fakeKrypto)
  store.reload()
  check(store.read().mysql.password === 'neuSecret', 'neuer Wert ist wieder lesbar')

  // Explizites Leeren eines zuvor entschluesselten Nicht-Leer-Passworts loescht es
  store.write({ mysql: { password: '' } })
  const nachLeeren = JSON.parse(liesDatei(erhaltDatei))
  check(nachLeeren.mysql.password === '', 'explizites Leeren eines entschluesselten Passworts loescht es')
  check(store.read().mysql.password === '', 'Cache enthaelt nach dem Leeren einen leeren Wert')

  /* ------------------------------------------------- Import-Helfer */
  abschnitt('entschluessleImport')
  store.__intern.setzeKrypto(fakeKrypto)
  const encImport = store.__intern.verschluesselnFuerPlatte({
    mysql: { host: 'h', password: 'importSecret' },
    webhook: { url: 'https://import.example/hook' },
    profile: { liste: [{ name: 'i', daten: { mysql: { password: 'importNested' } } }] }
  })
  const encImportKopie = JSON.stringify(encImport)
  const klarImport = store.entschluessleImport(encImport)
  check(klarImport.mysql.password === 'importSecret', 'verschluesselter Import wird mit Fake-Krypto entschluesselt')
  check(klarImport.webhook.url === 'https://import.example/hook', 'webhook.url wird entschluesselt')
  check(klarImport.profile.liste[0].daten.mysql.password === 'importNested', 'verschachteltes Passwort wird entschluesselt')
  check(JSON.stringify(encImport) === encImportKopie, 'Eingabeobjekt bleibt unveraendert')
  const cacheVorher = JSON.stringify(store.read())
  store.__intern.setzeKrypto(null)
  let importFehler = ''
  try { store.entschluessleImport(encImport) } catch (e) { importFehler = e.message }
  check(/verschlüsselte Zugangsdaten eines anderen Benutzers\/PCs/.test(importFehler), 'ohne Krypto wird verschluesselter Import abgelehnt')
  check(JSON.stringify(store.read()) === cacheVorher, 'Cache bleibt bei abgelehntem Import unveraendert')
  store.__intern.setzeKrypto(nurDecryptKaputt)
  importFehler = ''
  try { store.entschluessleImport(encImport) } catch (e) { importFehler = e.message }
  check(/verschlüsselte Zugangsdaten eines anderen Benutzers\/PCs/.test(importFehler), 'mit falschem Krypto wird verschluesselter Import abgelehnt')
  check(store.entschluessleImport({ mysql: { password: 'klartext' } }).mysql.password === 'klartext', 'Klartext-Import funktioniert ohne Krypto')

  /* ------------------------------------------- icacls nur einmal pro Pfad */
  if (process.platform === 'win32') {
    abschnitt('Berechtigungen nur einmal pro Pfad')
    const cp = require('child_process')
    const origExec = cp.execFileSync
    let aufrufe = 0
    const aufrufPfade = []
    cp.execFileSync = (cmd, args) => {
      if (cmd === 'icacls') {
        aufrufe++
        aufrufPfade.push(args[0])
      }
      return Buffer.from('')
    }
    try {
      store.__intern.setzeKrypto(null)
      store.init(neuesVerzeichnis('icacls'))
      store.write({ panel: { theme: 'dark' } })
      store.write({ panel: { theme: 'light' } })
      store.write({ panel: { theme: 'dark' } })
      check(aufrufe === 1, 'icacls wird pro Datei nur einmal aufgerufen')
      check(aufrufPfade[0] === store.filePathOf(), 'icacls laeuft auf der Konfigurationsdatei')
    } finally {
      cp.execFileSync = origExec
    }
  }
} finally {
  store.__intern.setzeKrypto(null)
  for (const d of tmpVerzeichnisse) {
    try { fs.rmSync(path.dirname(d), { recursive: true, force: true }) } catch (_) {}
  }
}

console.log('')
console.log(fehler ? `${fehler} Pruefung(en) fehlgeschlagen.` : 'Store-Krypto: alle Pruefungen bestanden.')
process.exitCode = fehler ? 1 : 0
