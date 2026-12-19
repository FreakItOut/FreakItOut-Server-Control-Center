'use strict'

/*
 * Unit-Test fuer das Spieler-Sitzungsprotokoll (electron/api/sitzungen.js)
 * mit temporaerem Store und gemocktem online.listOnline. Keine DB, kein Electron.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')

const store = require('../electron/store')
const spieler = require('../electron/api/spieler')
const online = require('../electron/api/online')
const sitzungen = require('../electron/api/sitzungen')

let fehler = 0
const check = (cond, label) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + label)
  if (!cond) fehler++
}
const abschnitt = t => console.log('\n=== ' + t + ' ===')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wowpanel-sitzungen-'))
let antwort = { rows: [] }
const originalListOnline = online.listOnline
online.listOnline = async () => {
  if (antwort instanceof Error) throw antwort
  return antwort
}

async function main () {
try {
  store.__intern.setzeKrypto(null)
  store.init(path.join(tmp, 'cfg'))
  spieler.init(store)
  sitzungen.init(store)

  abschnitt('Start: aktive Sitzungen und Bot-Ausschluss')
  antwort = {
    rows: [
      { guid: 1, name: 'Alice', username: 'alice', account: 7 },
      { guid: 2, name: 'RNDBOT1', username: 'RNDBOT1', account: 99 },
      { guid: 3, name: 'Bob', username: 'bob', account: 8 }
    ]
  }
  const r1 = await sitzungen.messen()
  check(r1.ok === true && r1.aktiv === 2 && r1.beendet === 0, 'erste Messung: 2 echte Spieler, 0 beendet')
  let cfg = store.read()
  check(Object.keys(cfg.sitzungenAktiv).sort().join(',') === '1,3', 'Bot (GUID 2) nicht in sitzungenAktiv')
  check(cfg.sitzungenAktiv['1'].name === 'Alice' && cfg.sitzungenAktiv['1'].account === 7, 'Name und Account gespeichert')
  check(typeof cfg.sitzungenAktiv['1'].seit === 'string', 'seit der aktiven Sitzung gesetzt')
  check(typeof cfg.sitzungenStand === 'string', 'sitzungenStand gesetzt')
  check(Array.isArray(cfg.sitzungen) && cfg.sitzungen.length === 0, 'noch keine beendete Sitzung')

  abschnitt('Ende, neuer Spieler und Namensaktualisierung')
  const alteSeit = new Date(Date.now() - 5000).toISOString()
  store.write({
    sitzungenAktiv: {
      ...cfg.sitzungenAktiv,
      '1': { ...cfg.sitzungenAktiv['1'], seit: alteSeit }
    }
  })
  antwort = {
    rows: [
      { guid: 1, name: 'AliceNeu', username: 'alice', account: 7 },
      { guid: 4, name: 'Carol', username: 'carol', account: 9 }
    ]
  }
  const r2 = await sitzungen.messen()
  check(r2.ok === true && r2.aktiv === 2 && r2.beendet === 1, 'zweite Messung: 1 beendet, 2 aktiv')
  cfg = store.read()
  check(cfg.sitzungen.length === 1, 'beendete Sitzung in Historie')
  const bobs = cfg.sitzungen[0]
  check(bobs.guid === 3 && bobs.name === 'Bob' && bobs.account === 8, 'beendete Sitzung ist Bob')
  check(typeof bobs.ende === 'string' && typeof bobs.seit === 'string', 'seit und ende gesetzt')
  check(typeof bobs.dauerSek === 'number' && bobs.dauerSek >= 0, 'dauerSek ist eine Zahl')
  check(cfg.sitzungenAktiv['1'].name === 'AliceNeu', 'Name der laufenden Sitzung aktualisiert')
  check(cfg.sitzungenAktiv['1'].seit === alteSeit, 'seit der laufenden Sitzung bleibt erhalten')
  check(!!cfg.sitzungenAktiv['4'] && !cfg.sitzungenAktiv['3'], 'neue Sitzung aktiv, beendete entfernt')

  abschnitt('Fehler laesst Zustand unveraendert')
  const vorher = JSON.stringify(store.read())
  antwort = new Error('DB aus')
  const rErr = await sitzungen.messen()
  check(rErr.ok === false && typeof rErr.fehler === 'string', 'Fehler wird gemeldet')
  check(JSON.stringify(store.read()) === vorher, 'gespeicherter Zustand bleibt unveraendert')

  abschnitt('Liste und Filter')
  const alle = sitzungen.liste({})
  check(alle.ok === true && alle.liste.length === 1 && alle.aktiv.length === 2 && alle.gesamt === 1, 'liste liefert aktiv, Historie und gesamt')
  check(typeof alle.aktiv[0].dauerSek === 'number', 'aktive Sitzung hat dauerSek')
  const nurBob = sitzungen.liste({ guid: 3 })
  check(nurBob.liste.length === 1 && nurBob.liste[0].guid === 3 && nurBob.gesamt === 1, 'Filter nach GUID in der Historie')
  check(nurBob.aktiv.length === 0, 'Filter nach GUID auch bei aktiven Sitzungen')
  const einer = sitzungen.liste({ limit: 1 })
  check(einer.liste.length === 1, 'limit begrenzt die Liste')

  abschnitt('Rollierende Historie (max 500, neueste zuerst)')
  const viele = []
  for (let i = 0; i < 500; i++) {
    viele.push({
      guid: 1000 + i,
      name: 'Alt' + i,
      account: 1,
      seit: '2025-01-01T00:00:00.000Z',
      ende: `2025-01-01T00:${String(i % 60).padStart(2, '0')}:00.000Z`,
      dauerSek: 1
    })
  }
  store.write({ sitzungen: viele })
  antwort = { rows: [] }
  const r3 = await sitzungen.messen()
  check(r3.ok === true && r3.beendet === 2, 'beide aktiven Sitzungen beendet')
  cfg = store.read()
  check(cfg.sitzungen.length === 500, 'Historie bleibt auf 500 begrenzt')
  check(cfg.sitzungen[0].ende >= cfg.sitzungen[1].ende, 'neueste Sitzung zuerst')
  check(Object.keys(cfg.sitzungenAktiv).length === 0, 'keine aktive Sitzung mehr')
  const limitGross = sitzungen.liste({ limit: 9999 })
  check(limitGross.liste.length === 500, 'limit wird auf 500 begrenzt')

  abschnitt('Init schliesst offene Sitzungen aus dem letzten Lauf ab')
  store.write({
    sitzungen: [],
    sitzungenAktiv: {
      '9': { guid: 9, name: 'Alt', account: 2, seit: '2026-01-01T10:00:00.000Z' }
    },
    sitzungenStand: '2026-01-01T10:05:00.000Z'
  })
  const modulPfad = require.resolve('../electron/api/sitzungen')
  delete require.cache[modulPfad]
  const frisch = require('../electron/api/sitzungen')
  frisch.init(store)
  cfg = store.read()
  check(Object.keys(cfg.sitzungenAktiv).length === 0, 'sitzungenAktiv nach Init geleert')
  check(cfg.sitzungen.length === 1 && cfg.sitzungen[0].guid === 9, 'offene Sitzung in Historie abgeschlossen')
  check(cfg.sitzungen[0].ende === '2026-01-01T10:05:00.000Z', 'Ende ist sitzungenStand')
  check(cfg.sitzungen[0].dauerSek === 300, 'Dauer aus seit bis Stand berechnet')

  abschnitt('Leere Messung schreibt nicht')
  store.write({ sitzungen: [], sitzungenAktiv: {}, sitzungenStand: '2026-01-01T10:05:00.000Z' })
  antwort = { rows: [] }
  let schreibAufrufe = 0
  const origWrite = store.write
  store.write = (...args) => { schreibAufrufe++; return origWrite(...args) }
  try {
    const rLeer = await frisch.messen()
    check(rLeer.ok === true && rLeer.aktiv === 0 && rLeer.beendet === 0, 'leere Messung liefert 0/0')
  } finally {
    store.write = origWrite
  }
  check(schreibAufrufe === 0, 'kein store.write ohne aktive/beendete Sitzungen')
  check(store.read().sitzungenStand === '2026-01-01T10:05:00.000Z', 'sitzungenStand bleibt bei leerer Messung unveraendert')

  abschnitt('Parallel-Guard teilt laufende Messung')
  let onlineAufrufe = 0
  online.listOnline = async () => {
    onlineAufrufe++
    await new Promise(resolve => setTimeout(resolve, 20))
    return { rows: [{ guid: 77, name: 'Parallel', username: 'parallel', account: 5 }] }
  }
  const [pA, pB] = await Promise.all([frisch.messen(), frisch.messen()])
  check(onlineAufrufe === 1, 'zwei parallele messen() loesen nur einen listOnline-Aufruf aus')
  check(pA.ok === true && pB === pA, 'beide Aufrufer erhalten dasselbe Ergebnis')
  check(store.read().sitzungenAktiv['77'].name === 'Parallel', 'parallele Messung aktualisiert den Zustand')
} finally {
  online.listOnline = originalListOnline
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_) {}
}
}

main().then(() => {
  console.log('')
  console.log(fehler ? `${fehler} Pruefung(en) fehlgeschlagen.` : 'Sitzungen: alle Pruefungen bestanden.')
  process.exitCode = fehler ? 1 : 0
}).catch(e => {
  console.error(e)
  process.exitCode = 1
})
