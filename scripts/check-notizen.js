'use strict'

/*
 * Unit-Test fuer die internen Support-Notizen (electron/api/notizen.js)
 * mit temporaerem Store und gemockter DB. Keine DB, kein Electron.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')

const store = require('../electron/store')
const db = require('../electron/db')
const notizen = require('../electron/api/notizen')

let fehler = 0
const check = (cond, label) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + label)
  if (!cond) fehler++
}
const abschnitt = t => console.log('\n=== ' + t + ' ===')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wowpanel-notizen-'))
const originalQuery = db.query

let konten = new Set([7, 8])
let charaktere = new Set([5, 6])
const abfragen = []
db.query = async (kind, sql, params) => {
  abfragen.push({ kind, sql, params })
  if (kind === 'auth' && /SELECT id FROM account WHERE id = \?/.test(sql)) {
    return konten.has(params[0]) ? [{ id: params[0] }] : []
  }
  if (kind === 'chars' && /SELECT guid FROM characters WHERE guid = \?/.test(sql)) {
    return charaktere.has(params[0]) ? [{ guid: params[0] }] : []
  }
  return []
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
    notizen.init(store)

    abschnitt('Hinzufuegen: Validierung')
    await erwarteFehler(() => notizen.hinzufuegen({ typ: 'gilde', ref: 1, text: 'x' }), /Typ/, 'ungueltiger Typ abgelehnt')
    await erwarteFehler(() => notizen.hinzufuegen({ typ: 'account', ref: 0, text: 'x' }), /positive/, 'ref 0 abgelehnt')
    await erwarteFehler(() => notizen.hinzufuegen({ typ: 'account', ref: 1.5, text: 'x' }), /positive/, 'nicht-ganzzahlige ref abgelehnt')
    await erwarteFehler(() => notizen.hinzufuegen({ typ: 'account', ref: 7, text: '   ' }), /nicht leer/, 'leerer Text abgelehnt')
    await erwarteFehler(() => notizen.hinzufuegen({ typ: 'account', ref: 7, text: 'x'.repeat(2001) }), /2000/, 'zu langer Text abgelehnt')
    await erwarteFehler(() => notizen.hinzufuegen({ typ: 'account', ref: 99, text: 'x' }), /Konto nicht gefunden/, 'unbekanntes Konto abgelehnt')
    await erwarteFehler(() => notizen.hinzufuegen({ typ: 'character', ref: 99, text: 'x' }), /Charakter nicht gefunden/, 'unbekannter Charakter abgelehnt')
    check((store.read().supportNotes || []).length === 0, 'nichts gespeichert bei ungueltigen Eingaben')
    check(abfragen.some(a => a.kind === 'auth' && a.params[0] === 99), 'Konto in auth geprueft')

    abschnitt('Hinzufuegen und Liste')
    const a1 = await notizen.hinzufuegen({ typ: 'account', ref: '7', text: '  Erste Notiz zum Konto  ' })
    check(a1.ok === true && a1.notiz.typ === 'account' && a1.notiz.ref === 7 && a1.notiz.text === 'Erste Notiz zum Konto', 'Konto-Notiz angelegt und getrimmt')
    check(typeof a1.notiz.id === 'string' && a1.notiz.id.length > 0 && typeof a1.notiz.zeit === 'string' && !Number.isNaN(Date.parse(a1.notiz.zeit)), 'ID und ISO-Zeit gesetzt')
    const a2 = await notizen.hinzufuegen({ typ: 'character', ref: 5, text: 'Quest hängt' })
    check(a2.ok === true && a2.notiz.typ === 'character' && a2.notiz.ref === 5, 'Charakter-Notiz angelegt')
    check(abfragen.some(a => a.kind === 'chars' && a.params[0] === 5), 'Charakter in chars geprueft')

    const alle = notizen.liste({})
    check(alle.ok === true && alle.liste.length === 2, 'Liste liefert beide Notizen')
    check(alle.liste[0].id === a2.notiz.id && alle.liste[1].id === a1.notiz.id, 'neueste Notiz zuerst')
    const nurKonto = notizen.liste({ typ: 'account' })
    check(nurKonto.liste.length === 1 && nurKonto.liste[0].typ === 'account', 'Filter typ')
    const nurRef = notizen.liste({ ref: 5 })
    check(nurRef.liste.length === 1 && nurRef.liste[0].ref === 5, 'Filter ref')
    const suche = notizen.liste({ suche: 'quest' })
    check(suche.liste.length === 1 && suche.liste[0].id === a2.notiz.id, 'Textsuche case-insensitiv')
    const kombi = notizen.liste({ typ: 'account', ref: 8, suche: 'erste' })
    check(kombi.liste.length === 0, 'Kombination Filter schraenkt ein')

    abschnitt('Maximal 1000 Eintraege')
    const viele = Array.from({ length: 1000 }, (_, i) => ({
      id: 'alt-' + i, typ: 'account', ref: 7, text: 'Alt ' + i, zeit: '2025-01-01T00:00:00.000Z'
    }))
    store.write({ supportNotes: viele })
    const neu = await notizen.hinzufuegen({ typ: 'account', ref: 7, text: 'Neueste' })
    const nachVoll = store.read().supportNotes
    check(nachVoll.length === 1000, 'Liste bleibt auf 1000 begrenzt')
    check(nachVoll[0].id === neu.notiz.id, 'neue Notiz steht vorn')
    check(!nachVoll.some(n => n.id === 'alt-999'), 'aeltester Eintrag faellt hinten heraus')

    abschnitt('Loeschen')
    await erwarteFehler(() => notizen.loeschen({}), /Notiz-ID/, 'fehlende ID abgelehnt')
    await erwarteFehler(() => notizen.loeschen({ id: 'gibt-es-nicht' }), /nicht gefunden/, 'unbekannte ID abgelehnt')
    const weg = notizen.loeschen({ id: neu.notiz.id })
    check(weg.ok === true && store.read().supportNotes.length === 999, 'Notiz geloescht')
    check(!store.read().supportNotes.some(n => n.id === neu.notiz.id), 'geloeschte Notiz nicht mehr vorhanden')
  } finally {
    db.query = originalQuery
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_) {}
  }
}

main().then(() => {
  console.log('')
  console.log(fehler ? `${fehler} Pruefung(en) fehlgeschlagen.` : 'Notizen: alle Pruefungen bestanden.')
  process.exitCode = fehler ? 1 : 0
}).catch(e => {
  console.error(e)
  process.exitCode = 1
})
