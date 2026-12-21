'use strict'

/*
 * Interne Support-Notizen zu Konten und Charakteren. Liegen rolling in der
 * Panel-Konfiguration (supportNotes, neueste zuerst, hoechstens 1000).
 * Die Notiztexte gehen NICHT ins Aktionsprotokoll - dort stehen nur Typ und
 * Referenz.
 */

const db = require('../db')

let store = null

function init (storeRef) {
  store = storeRef
}

function holeStore () {
  return store || require('../store')
}

function notizenListe () {
  try {
    const roh = holeStore().read().supportNotes
    return Array.isArray(roh) ? roh : []
  } catch (_) {
    return []
  }
}

function typGueltig (typ) {
  return typ === 'account' || typ === 'character'
}

function positiveGanzzahl (wert) {
  const n = Number(wert)
  return Number.isInteger(n) && n > 0 ? n : null
}

function liste ({ typ, ref, suche } = {}) {
  let eintraege = notizenListe().slice()
  if (typ !== undefined && typ !== null && typ !== '') {
    eintraege = eintraege.filter(n => n && n.typ === typ)
  }
  if (ref !== undefined && ref !== null && ref !== '') {
    const r = positiveGanzzahl(ref)
    eintraege = eintraege.filter(n => n && Number(n.ref) === r)
  }
  const text = String(suche == null ? '' : suche).trim().toLowerCase()
  if (text) {
    eintraege = eintraege.filter(n => n && String(n.text || '').toLowerCase().includes(text))
  }
  return { ok: true, liste: eintraege }
}

async function hinzufuegen ({ typ, ref, text } = {}) {
  if (!typGueltig(typ)) throw new Error('Typ muss "account" oder "character" sein.')
  const refId = positiveGanzzahl(ref)
  if (!refId) throw new Error('Die Referenz muss eine positive ganze Zahl sein.')
  const notizText = String(text == null ? '' : text).trim()
  if (!notizText) throw new Error('Der Notiztext darf nicht leer sein.')
  if (notizText.length > 2000) throw new Error('Der Notiztext darf höchstens 2000 Zeichen lang sein.')

  if (typ === 'account') {
    const rows = await db.query('auth', 'SELECT id FROM account WHERE id = ?', [refId])
    if (!Array.isArray(rows) || !rows.length) throw new Error('Konto nicht gefunden.')
  } else {
    const rows = await db.query('chars', 'SELECT guid FROM characters WHERE guid = ?', [refId])
    if (!Array.isArray(rows) || !rows.length) throw new Error('Charakter nicht gefunden.')
  }

  const notiz = {
    id: `n-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    typ,
    ref: refId,
    text: notizText,
    zeit: new Date().toISOString()
  }
  const alle = [notiz, ...notizenListe()].slice(0, 1000)
  holeStore().write({ supportNotes: alle })
  return { ok: true, notiz }
}

function loeschen ({ id } = {}) {
  const schluessel = id === undefined || id === null ? '' : String(id).trim()
  if (!schluessel) throw new Error('Keine Notiz-ID angegeben.')
  const alle = notizenListe()
  const rest = alle.filter(n => !n || String(n.id) !== schluessel)
  if (rest.length === alle.length) throw new Error('Notiz nicht gefunden.')
  holeStore().write({ supportNotes: rest })
  return { ok: true }
}

module.exports = {
  init,
  liste,
  hinzufuegen,
  loeschen
}
