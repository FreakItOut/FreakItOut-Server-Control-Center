'use strict'

/*
 * Unit-Test fuer characters.kontoWechseln (electron/api/characters.js)
 * mit gemockter DB inklusive Online-Race (bedingtes UPDATE) und affectedRows.
 * Keine DB, kein Electron.
 */

const db = require('../electron/db')
const characters = require('../electron/api/characters')

let fehler = 0
const check = (cond, label) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + label)
  if (!cond) fehler++
}
const abschnitt = t => console.log('\n=== ' + t + ' ===')

const originalQuery = db.query
const originalExecute = db.execute

let charakter = { guid: 5, account: 7, online: 0, name: 'Thrall' }
let konto = { id: 8, username: 'zielkonto' }
let executeErgebnis = { affectedRows: 1 }
let beiExecute = null
const updates = []
let letzteCharAbfrage = ''
let letzteKontoAbfrage = ''

db.query = async (kind, sql, params) => {
  if (kind === 'chars') {
    letzteCharAbfrage = sql
    if (!/FROM characters WHERE guid = \?/.test(sql)) return []
    return params[0] === Number(charakter && charakter.guid) && charakter ? [{ ...charakter }] : []
  }
  if (kind === 'auth') {
    letzteKontoAbfrage = sql
    return params[0] === Number(konto && konto.id) && konto ? [{ ...konto }] : []
  }
  return []
}
db.execute = async (kind, sql, params) => {
  updates.push({ kind, sql, params })
  if (typeof beiExecute === 'function') {
    const fn = beiExecute
    beiExecute = null
    fn()
  }
  return typeof executeErgebnis === 'function' ? executeErgebnis() : executeErgebnis
}

async function erwarteFehler (fn, muster, label) {
  let text = ''
  try { await fn() } catch (e) { text = e.message }
  check(!!text && muster.test(text), label + (text ? ` (${text})` : ''))
}

function zuruecksetzen () {
  charakter = { guid: 5, account: 7, online: 0, name: 'Thrall' }
  konto = { id: 8, username: 'zielkonto' }
  executeErgebnis = { affectedRows: 1 }
  beiExecute = null
  updates.length = 0
}

async function main () {
  try {
    abschnitt('Validierung')
    zuruecksetzen()
    await erwarteFehler(() => characters.kontoWechseln({ guid: 0, account: 8 }), /GUID/, 'guid 0 abgelehnt')
    await erwarteFehler(() => characters.kontoWechseln({ guid: 'abc', account: 8 }), /GUID/, 'nicht-numerische GUID abgelehnt')
    await erwarteFehler(() => characters.kontoWechseln({ guid: 1.5, account: 8 }), /GUID/, 'nicht-ganzzahlige GUID abgelehnt')
    await erwarteFehler(() => characters.kontoWechseln({ guid: 5, account: -1 }), /Konto/, 'negatives Konto abgelehnt')
    await erwarteFehler(() => characters.kontoWechseln({ guid: 5 }), /Konto/, 'fehlendes Konto abgelehnt')
    check(updates.length === 0, 'keine Schreibzugriffe bei ungueltiger Eingabe')

    abschnitt('Charakter und Konto pruefen')
    zuruecksetzen()
    await erwarteFehler(() => characters.kontoWechseln({ guid: 99, account: 8 }), /Charakter nicht gefunden/, 'unbekannter Charakter')
    check(/SELECT guid, account, online, name FROM characters WHERE guid = \?/.test(letzteCharAbfrage), 'Charakter wird mit den erwarteten Spalten geladen')

    charakter.online = 1
    await erwarteFehler(() => characters.kontoWechseln({ guid: 5, account: 8 }), /Charakter ist online/, 'online-Charakter abgelehnt')
    check(updates.length === 0, 'kein Update fuer online-Charakter')

    charakter.online = 0
    await erwarteFehler(() => characters.kontoWechseln({ guid: 5, account: 99 }), /Zielkonto nicht gefunden/, 'unbekanntes Zielkonto')
    check(/SELECT id, username FROM account WHERE id = \?/.test(letzteKontoAbfrage), 'Zielkonto in auth abgefragt')
    check(updates.length === 0, 'kein Update bei unbekanntem Zielkonto')

    await erwarteFehler(() => characters.kontoWechseln({ guid: 5, account: 7 }), /bereits zu diesem Konto/, 'gleiches Konto abgelehnt')

    abschnitt('Erfolgreicher Umzug (affectedRows 1)')
    zuruecksetzen()
    const r = await characters.kontoWechseln({ guid: '5', account: '8' })
    check(r.ok === true && r.guid === 5 && r.account === 8 && r.username === 'zielkonto', 'Rueckgabe mit guid, account, username')
    check(updates.length === 1, 'genau ein UPDATE')
    check(updates[0].kind === 'chars' && /UPDATE characters SET account = \? WHERE guid = \? AND online = 0/.test(updates[0].sql), 'bedingtes UPDATE mit online = 0')
    check(updates[0].params[0] === 8 && updates[0].params[1] === 5, 'Parameter account und guid korrekt')

    abschnitt('Online-Race: UPDATE trifft nicht, Re-Query zeigt online')
    zuruecksetzen()
    executeErgebnis = { affectedRows: 0 }
    beiExecute = () => { charakter.online = 1 }
    await erwarteFehler(() => characters.kontoWechseln({ guid: 5, account: 8 }), /Charakter ist online/, 'Race: online gewordener Charakter wird als online gemeldet')
    check(updates.length === 1, 'kein zweiter Update-Versuch')

    abschnitt('Race: UPDATE trifft nicht, Charakter fehlt inzwischen')
    zuruecksetzen()
    executeErgebnis = { affectedRows: 0 }
    beiExecute = () => { charakter = null }
    await erwarteFehler(() => characters.kontoWechseln({ guid: 5, account: 8 }), /Charakter nicht gefunden/, 'Race: geloeschter Charakter wird als nicht gefunden gemeldet')
    check(updates.length === 1, 'weiterhin nur ein UPDATE')

    abschnitt('UPDATE trifft nicht, Charakter weiter offline')
    zuruecksetzen()
    executeErgebnis = { affectedRows: 0 }
    await erwarteFehler(() => characters.kontoWechseln({ guid: 5, account: 8 }), /konnte nicht gespeichert werden/, 'affectedRows 0 ohne Online/Holen ergibt generischen Fehler')
    check(letzteCharAbfrage.includes('FROM characters WHERE guid = ?'), 'Re-Query nach affectedRows 0 gelaufen')
  } finally {
    db.query = originalQuery
    db.execute = originalExecute
  }
}

main().then(() => {
  console.log('')
  console.log(fehler ? `${fehler} Pruefung(en) fehlgeschlagen.` : 'Kontowechsel: alle Pruefungen bestanden.')
  process.exitCode = fehler ? 1 : 0
}).catch(e => {
  console.error(e)
  process.exitCode = 1
})
