'use strict'

/*
 * Unit-Test fuer geplante Ansagen (electron/api/maintenance.js) mit
 * temporaerem Store, gemocktem SOAP und gemockter Spielerzaehlung.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')

const store = require('../electron/store')
const soap = require('../electron/api/soap')
const spieler = require('../electron/api/spieler')
const maintenance = require('../electron/api/maintenance')

let fehler = 0
const check = (cond, label) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + label)
  if (!cond) fehler++
}
const abschnitt = t => console.log('\n=== ' + t + ' ===')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wowpanel-ansagen-'))
const originalSend = soap.send
const originalZaehle = spieler.zaehleEchteSpieler
const originalError = console.error

let sendAufrufe = []
let sendFehler = false
let onlineSpieler = 0
let antwort = { ok: true, status: 200, antwort: 'Announcement made' }

soap.send = async cmd => {
  sendAufrufe.push(cmd)
  if (sendFehler) throw new Error('SOAP aus')
  return antwort
}
spieler.zaehleEchteSpieler = async () => onlineSpieler

const events = []
const win = {
  isDestroyed: () => false,
  webContents: { send: (channel, payload) => events.push({ channel, payload }) }
}

async function erwarteFehler (fn, muster, label) {
  let text = ''
  try { await fn() } catch (e) { text = e.message }
  check(!!text && muster.test(text), label + (text ? ` (${text})` : ''))
}

async function main () {
  try {
    store.__intern.setzeKrypto(null)
    store.init(path.join(tmp, 'cfg'))
    maintenance.init(store, win)

    abschnitt('Ansagen speichern: Validierung')
    await erwarteFehler(() => maintenance.ansagenSpeichern({}), /Liste/, 'fehlende Liste abgelehnt')
    await erwarteFehler(() => maintenance.ansagenSpeichern({ ansagen: 'x' }), /Liste/, 'Nicht-Array abgelehnt')
    const zuViele = Array.from({ length: 21 }, (_, i) => ({ text: 'T' + i, aktiv: true, stunde: 1, minute: 0, wochentag: 0 }))
    await erwarteFehler(() => maintenance.ansagenSpeichern({ ansagen: zuViele }), /höchstens 20/, 'mehr als 20 abgelehnt')
    await erwarteFehler(() => maintenance.ansagenSpeichern({ ansagen: [null] }), /ungültig/, 'kein Objekt abgelehnt')
    await erwarteFehler(() => maintenance.ansagenSpeichern({ ansagen: [{ text: '   ' }] }), /nicht leer/, 'leerer Text abgelehnt')
    await erwarteFehler(() => maintenance.ansagenSpeichern({ ansagen: [{ text: 'x'.repeat(301) }] }), /300/, 'zu langer Text abgelehnt')
    await erwarteFehler(() => maintenance.ansagenSpeichern({ ansagen: [{ text: 'x', stunde: 24 }] }), /Stunde/, 'Stunde 24 abgelehnt')
    await erwarteFehler(() => maintenance.ansagenSpeichern({ ansagen: [{ text: 'x', minute: 60 }] }), /Minute/, 'Minute 60 abgelehnt')
    await erwarteFehler(() => maintenance.ansagenSpeichern({ ansagen: [{ text: 'x', wochentag: 8 }] }), /Wochentag/, 'Wochentag 8 abgelehnt')
    await erwarteFehler(() => maintenance.ansagenSpeichern({ ansagen: [{ text: 'x', stunde: 1.5 }] }), /Stunde/, 'nicht-ganzzahlige Stunde abgelehnt')

    abschnitt('Ansagen speichern und Plan')
    const r1 = await maintenance.ansagenSpeichern({
      ansagen: [
        { id: 'alt-1', text: '  Hallo\n   Welt  ', aktiv: true, wochentag: 1, stunde: 12, minute: 30, nurBeiSpieler: true },
        { text: 'Ohne ID', aktiv: false, wochentag: 0, stunde: 0, minute: 0 }
      ]
    })
    check(r1.ok === true && r1.ansagen.length === 2, 'zwei Ansagen gespeichert')
    check(r1.ansagen[0].id === 'alt-1', 'vorhandene ID uebernommen')
    check(r1.ansagen[0].text === 'Hallo Welt', 'Text getrimmt und einzeilig')
    check(r1.ansagen[0].aktiv === true && r1.ansagen[0].nurBeiSpieler === true && r1.ansagen[0].stunde === 12, 'Felder uebernommen')
    check(typeof r1.ansagen[1].id === 'string' && r1.ansagen[1].id.length > 0 && r1.ansagen[1].id !== 'alt-1', 'neue ID erzeugt')
    check(r1.ansagen[1].aktiv === false && r1.ansagen[1].nurBeiSpieler === false, 'Bools gespeichert')
    const cfg1 = store.read()
    check(Array.isArray(cfg1.maintenance.ansagen) && cfg1.maintenance.ansagen.length === 2, 'Ansagen in Store geschrieben')
    const p1 = maintenance.plan()
    check(Array.isArray(p1.ansagen) && p1.ansagen.length === 2 && p1.ansagen[0].text === 'Hallo Welt', 'plan() liefert Ansagen')

    abschnitt('einstellungenSetzen erhaelt die Ansagen')
    const idAlt = r1.ansagen[0].id
    const rs = await maintenance.einstellungenSetzen({ enabled: false, stunde: 4, minute: 15, dbAktiv: true })
    check(rs.ok === true, 'Einstellungen gespeichert')
    const cfg2 = store.read()
    check(Array.isArray(cfg2.maintenance.ansagen) && cfg2.maintenance.ansagen.length === 2, 'Ansagen nach einstellungenSetzen unveraendert vorhanden')
    check(cfg2.maintenance.ansagen.some(a => a.id === idAlt), 'bestehende Ansagen-ID bleibt erhalten')
    check(maintenance.plan().ansagen.length === 2, 'plan() zeigt Ansagen weiter')

    abschnitt('Ansage testen')
    sendAufrufe = []
    const rt = await maintenance.ansageTesten({ text: '  Test\n Ansage ' })
    check(rt.ok === true && rt.antwort === antwort, 'Rueckgabe ok und SOAP-Antwort')
    check(sendAufrufe.length === 1 && sendAufrufe[0] === 'announce Test Ansage', 'SOAP-Befehl announce mit einzeiligem Text')
    await erwarteFehler(() => maintenance.ansageTesten({ text: '' }), /nicht leer/, 'leerer Testtext abgelehnt')
    await erwarteFehler(() => maintenance.ansageTesten({ text: 'x'.repeat(301) }), /300/, 'zu langer Testtext abgelehnt')
    check(sendAufrufe.length === 1, 'kein SOAP-Aufruf bei ungueltigem Testtext')

    abschnitt('ansageFaellig: Tag und Uhrzeit')
    const montag = new Date(2026, 11, 21, 12, 30) // Mo, 21.12.2026
    const sonntag = new Date(2026, 11, 27, 8, 5) // So, 27.12.2026
    check(montag.getDay() === 1 && sonntag.getDay() === 0, 'Testdaten: Montag/Sonntag korrekt')
    const basis = { aktiv: true, wochentag: 0, stunde: 12, minute: 30 }
    check(maintenance.__intern.ansageFaellig(basis, montag) === true, 'täglich zur richtigen Zeit faellig')
    check(maintenance.__intern.ansageFaellig({ ...basis, wochentag: 1 }, montag) === true, 'Montag am Montag faellig')
    check(maintenance.__intern.ansageFaellig({ ...basis, wochentag: 2 }, montag) === false, 'Dienstag am Montag nicht faellig')
    check(maintenance.__intern.ansageFaellig({ ...basis, wochentag: 7 }, sonntag.setHours(12, 30) && sonntag) === true, 'Sonntag (7) am Sonntag faellig')
    check(maintenance.__intern.ansageFaellig({ ...basis, wochentag: 1 }, sonntag) === false, 'Montag am Sonntag nicht faellig')
    check(maintenance.__intern.ansageFaellig({ ...basis, stunde: 13 }, montag) === false, 'falsche Stunde nicht faellig')
    check(maintenance.__intern.ansageFaellig({ ...basis, minute: 31 }, montag) === false, 'falsche Minute nicht faellig')
    check(maintenance.__intern.ansageFaellig({ ...basis, aktiv: false }, montag) === false, 'inaktive Ansage nicht faellig')

    abschnitt('Faellige Ansagen senden, Merker und Dedupe')
    const jetzt = new Date(2026, 11, 21, 12, 30)
    const gespeichert = await maintenance.ansagenSpeichern({
      ansagen: [
        { id: 'a', text: 'Montag', aktiv: true, wochentag: 1, stunde: 12, minute: 30, nurBeiSpieler: false },
        { id: 'b', text: 'Nur Spieler', aktiv: true, wochentag: 0, stunde: 12, minute: 30, nurBeiSpieler: true },
        { id: 'c', text: 'Inaktiv', aktiv: false, wochentag: 0, stunde: 12, minute: 30, nurBeiSpieler: false },
        { id: 'd', text: 'Spaeter', aktiv: true, wochentag: 1, stunde: 13, minute: 0, nurBeiSpieler: false }
      ]
    })
    check(gespeichert.ok === true, 'Testansagen gespeichert')
    store.write({ ansagenGesendet: {} })
    sendAufrufe = []
    events.length = 0
    onlineSpieler = 0
    const s1 = await maintenance.__intern.ansagenPruefen(jetzt)
    check(s1.ok === true && s1.gesendet === 1, 'nur die faellige Ansage ohne Spielerpflicht gesendet')
    check(sendAufrufe.length === 1 && sendAufrufe[0] === 'announce Montag', 'SOAP-Befehl fuer Ansage a')
    let merker = store.read().ansagenGesendet
    check(merker.a === '2026-12-21', 'Merker fuer a mit Tagesdatum')
    check(merker.b === undefined, 'nurBeiSpieler ohne Spieler nicht markiert')
    check(events.some(e => e.channel === 'maintenance:progress' && e.payload.phase === 'ansage'), 'Fortschritts-Event phase ansage')

    const s2 = await maintenance.__intern.ansagenPruefen(jetzt)
    check(s2.gesendet === 0, 'zweiter Lauf am selben Tag sendet nichts erneut')
    check(sendAufrufe.length === 1, 'kein weiterer SOAP-Aufruf (Dedupe)')

    onlineSpieler = 2
    const s3 = await maintenance.__intern.ansagenPruefen(jetzt)
    check(s3.gesendet === 1 && sendAufrufe.length === 2 && sendAufrufe[1] === 'announce Nur Spieler', 'nurBeiSpieler sendet bei onlineen Spielern')
    merker = store.read().ansagenGesendet
    check(merker.b === '2026-12-21' && merker.a === '2026-12-21', 'Merker fuer beide Ansagen')

    abschnitt('Alte Tage werden aufgeraeumt')
    store.write({ ansagenGesendet: { a: '2026-12-19', alt: '2020-01-01', b: '2026-12-21' } })
    sendAufrufe = []
    const s4 = await maintenance.__intern.ansagenPruefen(jetzt)
    check(s4.gesendet === 1 && sendAufrufe[0] === 'announce Montag', 'a wird an neuem Tag wieder gesendet')
    merker = store.read().ansagenGesendet
    check(merker.a === '2026-12-21' && merker.b === '2026-12-21' && !merker.alt, 'alte Tage entfernt, heutige Merker behalten')

    const dienstag = new Date(2026, 11, 22, 12, 30)
    store.write({ ansagenGesendet: { a: '2026-12-21' } })
    sendAufrufe = []
    const s5 = await maintenance.__intern.ansagenPruefen(dienstag)
    check(s5.gesendet === 1 && sendAufrufe[0] === 'announce Nur Spieler', 'Dienstag: nur taegliche Ansage b faellig')
    merker = store.read().ansagenGesendet
    check(merker.b === '2026-12-22' && !merker.a, 'Merker aktualisiert und Vortag entfernt')

    abschnitt('SOAP-Fehler markiert nicht')
    sendAufrufe = []
    const fehlerLogs = []
    console.error = (...args) => fehlerLogs.push(args.join(' '))
    store.write({ ansagenGesendet: {} })
    sendFehler = true
    onlineSpieler = 2
    const sf = await maintenance.__intern.ansagenPruefen(jetzt)
    sendFehler = false
    console.error = originalError
    check(sf.ok === true && sf.gesendet === 0, 'Fehler beim Senden zaehlt nicht als gesendet')
    check(Object.keys(store.read().ansagenGesendet || {}).length === 0, 'kein Merker bei SOAP-Fehler')
    check(fehlerLogs.length === 2, 'Fehler still protokolliert (console.error)')
    sendAufrufe = []
    const sn = await maintenance.__intern.ansagenPruefen(jetzt)
    check(sn.gesendet === 2 && sendAufrufe.length === 2, 'naechster Lauf sendet die Ansagen nach')
  } finally {
    console.error = originalError
    soap.send = originalSend
    spieler.zaehleEchteSpieler = originalZaehle
    try { maintenance.planStoppen() } catch (_) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_) {}
  }
}

main().then(() => {
  console.log('')
  console.log(fehler ? `${fehler} Pruefung(en) fehlgeschlagen.` : 'Ansagen: alle Pruefungen bestanden.')
  process.exitCode = fehler ? 1 : 0
}).catch(e => {
  console.error(e)
  process.exitCode = 1
})
