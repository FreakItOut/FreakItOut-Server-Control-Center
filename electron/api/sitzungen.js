'use strict'

/*
 * Spieler-Sitzungsprotokoll: merkt sich alle 60 Sekunden, welche echten
 * Spieler online sind, und schreibt beim Ausloggen eine Sitzung mit Beginn,
 * Ende und Dauer in die Historie. Bots werden wie ueberall ueber ihre
 * Konto-Praefixe ausgeschlossen.
 */

const online = require('./online')
const spieler = require('./spieler')

let store = null
let startTimer = null
let timer = null
let initialisiert = false
let laufend = null

const MAX_SITZUNGEN = 500
const ERSTER_LAUF_MS = 20000
const INTERVALL_MS = 60 * 1000

function aktiveListe (aktiv) {
  if (!aktiv) return []
  if (Array.isArray(aktiv)) return aktiv.filter(e => e && typeof e === 'object')
  if (typeof aktiv === 'object') {
    const liste = []
    for (const key of Object.keys(aktiv)) {
      const e = aktiv[key]
      if (!e || typeof e !== 'object') continue
      liste.push({
        ...e,
        guid: e.guid !== undefined && e.guid !== null ? e.guid : Number(key)
      })
    }
    return liste
  }
  return []
}

function aktiveMap (aktiv) {
  const map = {}
  for (const e of aktiveListe(aktiv)) {
    const g = Number(e.guid)
    if (!g) continue
    map[String(g)] = e
  }
  return map
}

function dauerSekunden (vonIso, bisMs) {
  const ms = new Date(vonIso).getTime()
  if (!Number.isFinite(ms) || !Number.isFinite(bisMs)) return 0
  return Math.max(0, Math.round((bisMs - ms) / 1000))
}

/*
 * Beim Start: offene Sitzungen aus dem letzten Lauf abschliessen. Als Ende
 * gilt der zuletzt gespeicherte Messzeitpunkt (sitzungenStand), damit ein
 * Panel-Neustart die Laufzeit nicht um die Ausfallzeit verlaengert.
 */
function aktiveAbschliessen () {
  try {
    if (!store) return
    const cfg = store.read() || {}
    const aktiv = aktiveMap(cfg.sitzungenAktiv)
    const eintraege = Object.values(aktiv)
    if (!eintraege.length) return
    const stand = cfg.sitzungenStand
    const standMs = stand ? new Date(stand).getTime() : NaN
    const ende = Number.isFinite(standMs) ? stand : new Date().toISOString()
    const endeMs = Number.isFinite(standMs) ? standMs : Date.now()
    const beendet = eintraege.map(s => ({
      guid: Number(s.guid) || 0,
      name: s.name || '',
      account: s.account !== undefined ? s.account : '',
      seit: s.seit || ende,
      ende,
      dauerSek: dauerSekunden(s.seit || ende, endeMs)
    }))
    const alt = Array.isArray(cfg.sitzungen) ? cfg.sitzungen : []
    const neu = [...beendet, ...alt]
      .sort((a, b) => String(b.ende || '').localeCompare(String(a.ende || '')))
      .slice(0, MAX_SITZUNGEN)
    store.write({ sitzungen: neu, sitzungenAktiv: {}, sitzungenStand: ende })
  } catch (_) {}
}

function init (storeRef) {
  store = storeRef
  if (initialisiert) return
  initialisiert = true
  aktiveAbschliessen()
  startTimer = setTimeout(() => { messen().catch(() => {}) }, ERSTER_LAUF_MS)
  if (startTimer.unref) startTimer.unref()
  timer = setInterval(() => { messen().catch(() => {}) }, INTERVALL_MS)
  if (timer.unref) timer.unref()
}

// Parallel-Guard: laufende Messung teilen statt ueberlappend zu starten.
function messen () {
  if (laufend) return laufend
  laufend = messenEinmal().finally(() => { laufend = null })
  return laufend
}

async function messenEinmal () {
  let antwort
  try {
    antwort = await online.listOnline({ includeBots: true })
  } catch (e) {
    return { ok: false, fehler: e && e.message ? e.message : String(e) }
  }
  try {
    if (!store) store = require('../store')
    const rows = (antwort && Array.isArray(antwort.rows)) ? antwort.rows : []
    const cfg = store.read() || {}
    const jetzt = new Date().toISOString()
    const jetztMs = new Date(jetzt).getTime()
    const altAktiv = aktiveMap(cfg.sitzungenAktiv)
    const neuAktiv = {}
    const gesehen = new Set()

    for (const r of rows) {
      if (!r) continue
      if (spieler.istBotName(r.username || r.name || '')) continue
      const guid = Number(r.guid) || 0
      if (!guid) continue
      const key = String(guid)
      gesehen.add(key)
      const name = r.name || ''
      const account = r.account !== undefined && r.account !== null
        ? r.account
        : (r.username || '')
      const vorher = altAktiv[key]
      if (vorher) {
        neuAktiv[key] = { ...vorher, guid, name, account }
      } else {
        neuAktiv[key] = { guid, name, account, seit: jetzt }
      }
    }

    const neuBeendet = []
    for (const key of Object.keys(altAktiv)) {
      if (gesehen.has(key)) continue
      const s = altAktiv[key]
      const seit = s.seit || jetzt
      neuBeendet.push({
        guid: Number(s.guid) || Number(key) || 0,
        name: s.name || '',
        account: s.account !== undefined ? s.account : '',
        seit,
        ende: jetzt,
        dauerSek: dauerSekunden(seit, jetztMs)
      })
    }

    const aktiveAnzahl = Object.keys(neuAktiv).length
    // Keine aktiven und keine beendeten Sitzungen: nichts zu tun, kein
    // Schreibvorgang und kein sitzungenStand.
    if (aktiveAnzahl > 0 || neuBeendet.length > 0) {
      const altListe = Array.isArray(cfg.sitzungen) ? cfg.sitzungen : []
      const zusammen = [...neuBeendet, ...altListe]
        .sort((a, b) => String(b.ende || '').localeCompare(String(a.ende || '')))
        .slice(0, MAX_SITZUNGEN)
      store.write({
        sitzungen: zusammen,
        sitzungenAktiv: neuAktiv,
        sitzungenStand: jetzt
      })
    }

    return { ok: true, aktiv: aktiveAnzahl, beendet: neuBeendet.length }
  } catch (e) {
    return { ok: false, fehler: e && e.message ? e.message : String(e) }
  }
}

function liste ({ guid, limit = 100 } = {}) {
  let cfg = {}
  try {
    if (!store) store = require('../store')
    cfg = store.read() || {}
  } catch (_) {}
  const hatFilter = guid !== undefined && guid !== null && String(guid).trim() !== ''
  const filterGuid = hatFilter ? Number(guid) : null
  if (hatFilter && !Number.isFinite(filterGuid)) {
    return { ok: true, aktiv: [], liste: [], gesamt: 0 }
  }

  const alle = Array.isArray(cfg.sitzungen) ? cfg.sitzungen.slice() : []
  const gefiltert = filterGuid === null
    ? alle
    : alle.filter(s => Number(s && s.guid) === filterGuid)
  gefiltert.sort((a, b) => String((b && b.ende) || '').localeCompare(String((a && a.ende) || '')))
  const max = Math.min(MAX_SITZUNGEN, Math.max(1, Number(limit) || 100))
  const ergebnisListe = gefiltert.slice(0, max)

  const jetztMs = Date.now()
  let aktiv = aktiveListe(cfg.sitzungenAktiv).map(s => ({
    ...s,
    dauerSek: dauerSekunden(s.seit, jetztMs)
  }))
  if (filterGuid !== null) aktiv = aktiv.filter(s => Number(s.guid) === filterGuid)

  return {
    ok: true,
    aktiv,
    liste: ergebnisListe,
    gesamt: gefiltert.length
  }
}

module.exports = {
  init,
  messen,
  liste,
  __intern: { aktiveAbschliessen, aktiveMap }
}
