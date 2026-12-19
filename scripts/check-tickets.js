'use strict'

/*
 * Unit-Test fuer die Ticket-Benachrichtigungen und den offenen Zaehler
 * (electron/api/tickets.js) mit temporaerem Store, gemockter DB und
 * gemocktem notify.melde. Keine DB, kein Electron.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')

const store = require('../electron/store')
const db = require('../electron/db')
const notify = require('../electron/api/notify')
const tickets = require('../electron/api/tickets')

let fehler = 0
const check = (cond, label) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + label)
  if (!cond) fehler++
}
const abschnitt = t => console.log('\n=== ' + t + ' ===')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wowpanel-tickets-'))
const originalQuery = db.query
const originalMelde = notify.melde

let rows = []
let dbFehler = false
const meldungen = []
const events = []
const detailAbfragen = []

db.query = async (kind, sql, params) => {
  if (dbFehler) throw new Error('DB aus')
  if (kind !== 'chars') return []
  if (/SELECT COUNT\(\*\) AS n FROM gm_ticket WHERE completed = 0/.test(sql)) {
    return [{ n: rows.length }]
  }
  if (/SELECT id FROM gm_ticket WHERE completed = 0 ORDER BY id DESC LIMIT 2000/.test(sql)) {
    return rows.map(r => ({ id: r.id }))
  }
  if (/SELECT id, name, description FROM gm_ticket WHERE id IN/.test(sql)) {
    detailAbfragen.push((params || []).slice())
    const ids = (params || []).map(Number)
    return rows.filter(r => ids.includes(Number(r.id))).map(r => ({
      id: r.id,
      name: r.name,
      description: r.description
    }))
  }
  return []
}
notify.melde = (titel, text) => {
  meldungen.push({ titel, text })
  return { id: 'x' }
}

const win = {
  isDestroyed: () => false,
  webContents: { send: (channel, payload) => events.push({ channel, payload }) }
}

async function main () {
  try {
    store.__intern.setzeKrypto(null)
    store.init(path.join(tmp, 'cfg'))

    abschnitt('Erster Lauf')
    rows = [
      { id: 2, name: 'Bob', description: 'Hilfe' },
      { id: 1, name: 'Alice', description: 'Quest bug' }
    ]
    tickets.init(store, win)
    tickets.init(store, win) // idempotent - kein Doppel-Timer
    const s1 = await tickets.status()
    check(s1.ok === true && s1.offen === 2, 'status liefert offen=2')
    check(meldungen.length === 0, 'erster Lauf meldet nichts')
    const cfg1 = store.read()
    check(Array.isArray(cfg1.ticketsSeen) && cfg1.ticketsSeen.includes(1) && cfg1.ticketsSeen.includes(2), 'offene IDs als gesehen gemerkt')
    check(cfg1.ticketsOffen === 2, 'ticketsOffen gespeichert')
    check(events.length === 1 && events[0].channel === 'tickets:status' && events[0].payload.offen === 2, 'Status-Event gesendet')

    abschnitt('Mehr als drei neue Tickets')
    const lang = 'L'.repeat(300)
    rows = [
      { id: 6, name: 'Neu1', description: lang },
      { id: 5, name: 'Neu2', description: 'zwei' },
      { id: 4, name: 'Neu3', description: 'drei' },
      { id: 3, name: 'Neu4', description: 'vier' },
      { id: 2, name: 'Bob', description: 'Hilfe' },
      { id: 1, name: 'Alice', description: 'Quest bug' }
    ]
    const s2 = await tickets.status()
    check(s2.ok === true && s2.offen === 6, 'status liefert offen=6')
    check(meldungen.length === 4, '3 Einzelmeldungen + 1 Sammelmeldung')
    check(meldungen.slice(0, 3).every(m => m.titel === 'Neues Support-Ticket'), 'erste drei mit Einzeltitel')
    check(meldungen[0].text.startsWith('#6 von Neu1: '), 'Format #id von name: beschreibung')
    check(meldungen[0].text.length <= '#6 von Neu1: '.length + 120, 'Beschreibung auf 120 Zeichen gekuerzt')
    check(meldungen[3].titel === 'Weitere Support-Tickets', 'Sammelmeldung fuer den Rest')
    check(detailAbfragen.length === 1 && detailAbfragen[0].length === 3 && detailAbfragen[0].join(',') === '6,5,4', 'Detailtexte nur fuer die ersten 3 neuen IDs nachgeladen')
    const cfg2 = store.read()
    check(cfg2.ticketsOffen === 6 && [1, 2, 3, 4, 5, 6].every(id => cfg2.ticketsSeen.includes(id)), 'alle neuen IDs gemerkt')
    check(events.length === 2 && events[1].payload.offen === 6, 'Status-Event bei geaenderter Anzahl')

    abschnitt('Schliessen und stille Folgepruefung')
    rows = [
      { id: 6, name: 'Neu1', description: 'x' },
      { id: 5, name: 'Neu2', description: 'y' }
    ]
    const s3 = await tickets.status()
    check(s3.offen === 2, 'offen sinkt auf 2')
    check(meldungen.length === 4, 'keine neuen Meldungen')
    const cfg3 = store.read()
    check(cfg3.ticketsSeen.includes(1) && cfg3.ticketsSeen.includes(2), 'gesehene IDs bleiben nach dem Schliessen gespeichert')
    check(events.length === 3 && events[2].payload.offen === 2, 'Status-Event bei sinkender Anzahl')

    abschnitt('Unveraenderter Zustand schreibt nicht')
    let schreibAufrufe = 0
    const origWrite = store.write
    store.write = (...args) => { schreibAufrufe++; return origWrite(...args) }
    try {
      const sGleich = await tickets.status()
      check(sGleich.offen === 2, 'status liefert unveraenderten Stand')
    } finally {
      store.write = origWrite
    }
    check(schreibAufrufe === 0, 'kein store.write wenn Offen-Zahl und Seen-Liste gleich bleiben')

    abschnitt('Mehr als 100 offene Tickets')
    meldungen.length = 0
    detailAbfragen.length = 0
    store.write({ ticketsSeen: [], ticketsOffen: 0 })
    rows = []
    for (let id = 150; id >= 1; id--) {
      rows.push({ id, name: 'T' + id, description: 'Text ' + id })
    }
    const sViele = await tickets.status()
    check(sViele.ok === true && sViele.offen === 150, 'offen kommt aus COUNT und nicht aus LIMIT 100')
    const cfgViele = store.read()
    check(cfgViele.ticketsOffen === 150, 'ticketsOffen speichert 150')
    check(cfgViele.ticketsSeen.length === 150 && cfgViele.ticketsSeen.includes(1) && cfgViele.ticketsSeen.includes(150), 'Seen-Liste enthaelt alle 150 offenen IDs')
    check(detailAbfragen.length === 1 && detailAbfragen[0].length === 3 && detailAbfragen[0].join(',') === '150,149,148', 'Detailabfrage bleibt auf 3 IDs begrenzt')
    check(meldungen.length === 4 && meldungen[0].text.startsWith('#150 von T150: '), '3 Einzel- + Sammelmeldung fuer 150 neue Tickets')

    abschnitt('DB-Fehler laesst Zustand unveraendert')
    store.write({ ticketsSeen: [1, 2, 5, 6], ticketsOffen: 2 })
    rows = [
      { id: 6, name: 'Neu1', description: 'x' },
      { id: 5, name: 'Neu2', description: 'y' }
    ]
    const vorher = JSON.stringify(store.read())
    const eventsVorher = events.length
    dbFehler = true
    const s4 = await tickets.status()
    check(s4.ok === true && s4.offen === 2, 'status liefert weiterhin den gespeicherten Stand')
    check(JSON.stringify(store.read()) === vorher, 'Zustand bleibt bei DB-Fehler unveraendert')
    check(events.length === eventsVorher, 'kein Event bei DB-Fehler')
  } finally {
    db.query = originalQuery
    notify.melde = originalMelde
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_) {}
  }
}

main().then(() => {
  console.log('')
  console.log(fehler ? `${fehler} Pruefung(en) fehlgeschlagen.` : 'Tickets: alle Pruefungen bestanden.')
  process.exitCode = fehler ? 1 : 0
}).catch(e => {
  console.error(e)
  process.exitCode = 1
})
