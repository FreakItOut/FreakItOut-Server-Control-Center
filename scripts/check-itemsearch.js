'use strict'

/*
 * Unit-Test fuer die globale Item-Bestandssuche (electron/api/itemsearch.js)
 * mit gemockter Welt- und Charakter-Datenbank (Aggregat + Details).
 * Keine DB, kein Electron.
 */

const db = require('../electron/db')
const itemsearch = require('../electron/api/itemsearch')

let fehler = 0
const check = (cond, label) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + label)
  if (!cond) fehler++
}
const abschnitt = t => console.log('\n=== ' + t + ' ===')

const originalNameOf = db.nameOf
const originalQuery = db.query

db.nameOf = kind => (kind === 'world' ? 'acore_world' : kind === 'chars' ? 'acore_chars' : kind)

let modus = 'normal'
let quelleKaputt = ''
let letzteTemplateSql = ''
let letzteTemplateParameter = null
const templateQueries = []
const localeQueries = []
const aggQueries = {}
const detailQueries = {}
const lastAggSql = {}
const lastDetailSql = {}
const lastDetailParams = {}

const templates = [
  { entry: 100, name: 'Schwert', Quality: 3, ItemLevel: 40, class: 2, subclass: 7 },
  { entry: 200, name: 'Schwert der Tapferkeit', Quality: 4, ItemLevel: 60, class: 2, subclass: 7 }
]
const AGGS = {
  inventar: [{ entry: 100, anzahl: 3 }, { entry: 200, anzahl: 1 }],
  post: [{ entry: 100, anzahl: 7 }],
  auktion: [{ entry: 200, anzahl: 1 }],
  gilde: [{ entry: 100, anzahl: 5 }]
}
const DETAILS = {
  inventar: [
    { guid: 500, entry: 100, anzahl: 2, charGuid: 10, name: 'Alice', account: 7, bag: 0, slot: 3 },
    { guid: 501, entry: 100, anzahl: 1, charGuid: 11, name: 'Bob', account: 8, bag: 1, slot: 5 },
    { guid: 502, entry: 200, anzahl: 1, charGuid: 10, name: 'Alice', account: 7, bag: 0, slot: 4 }
  ],
  post: [
    { guid: 600, entry: 100, anzahl: 4, charGuid: 11, name: 'Bob', account: 8, mailId: 12, betreff: 'Hilfe' },
    { guid: 601, entry: 100, anzahl: 3, charGuid: null, name: null, account: null, mailId: 13, betreff: '' }
  ],
  auktion: [
    { guid: 700, entry: 200, anzahl: 1, charGuid: 10, name: 'Alice', account: 7, auctionId: 9 },
    { guid: 701, entry: 200, anzahl: 1, charGuid: null, name: null, account: null, auctionId: 10 }
  ],
  gilde: [
    { guid: 800, entry: 100, anzahl: 5, gilde: 'Gilde X', guildId: 3 }
  ]
}

function quelleVon (sql) {
  if (/character_inventory/.test(sql)) return 'inventar'
  if (/mail_items/.test(sql)) return 'post'
  if (/auctionhouse/.test(sql)) return 'auktion'
  if (/guild_bank_item/.test(sql)) return 'gilde'
  return ''
}

db.query = async (kind, sql, params) => {
  if (kind === 'world' && /item_template_locale/.test(sql)) {
    localeQueries.push({ sql, params: [...params] })
    if (modus === 'keine-locale') throw new Error("Table 'acore_world.item_template_locale' doesn't exist")
    const nutztId = /ID/.test(sql)
    if (modus === 'locale-alt' && nutztId) throw new Error("Unknown column 'ID' in 'field list'")
    if (params[0] !== 'deDE') return []
    return [nutztId ? { ID: 100, name: 'Deutsches Schwert' } : { entry: 100, name: 'Deutsches Schwert' }]
  }
  if (kind === 'world' && /item_template/.test(sql)) {
    letzteTemplateSql = sql
    letzteTemplateParameter = [...params]
    templateQueries.push({ sql, params: [...params] })
    const suche = params[0]
    if (typeof suche === 'number') {
      return templates.filter(t => t.entry === suche).map(t => ({ ...t }))
    }
    if (suche === 999 || /999/.test(String(suche))) return []
    return templates.map(t => ({ ...t }))
  }
  if (kind === 'chars') {
    const quelle = quelleVon(sql)
    if (!quelle) return []
    if (modus === 'quelle-kaputt' && quelle === quelleKaputt) {
      throw new Error(`Table 'acore_chars.${quelle}' doesn't exist`)
    }
    const istAggregat = /GROUP BY ii\.itemEntry/.test(sql)
    if (istAggregat) {
      aggQueries[quelle] = (aggQueries[quelle] || 0) + 1
      lastAggSql[quelle] = sql
      if (modus === 'inventar-agg-kaputt' && quelle === 'inventar') {
        throw new Error("Unknown column 'Count' in 'field list'")
      }
      if (modus === 'viele') {
        return quelle === 'inventar'
          ? [{ entry: 100, anzahl: 5983 }, { entry: 200, anzahl: 120 }]
          : []
      }
      return (AGGS[quelle] || []).map(r => ({ ...r }))
    }
    detailQueries[quelle] = (detailQueries[quelle] || 0) + 1
    lastDetailSql[quelle] = sql
    lastDetailParams[quelle] = [...params]
    if (modus === 'inventar-detail-kaputt' && quelle === 'inventar') {
      throw new Error("Unknown column 'Count' in 'field list'")
    }
    const entryParam = params[0]
    if (modus === 'viele') {
      if (quelle === 'inventar' && entryParam === 100) {
        return Array.from({ length: 4100 }, (_, i) => ({
          guid: 10000 + i,
          entry: 100,
          anzahl: 1,
          charGuid: 50 + (i % 3),
          name: 'Viele' + i,
          account: 1,
          bag: i % 2,
          slot: i
        }))
      }
      if (quelle === 'inventar' && entryParam === 200) {
        return Array.from({ length: 120 }, (_, i) => ({
          guid: 20000 + i,
          entry: 200,
          anzahl: 1,
          charGuid: 60 + (i % 3),
          name: 'Zweiter' + i,
          account: 2,
          bag: 0,
          slot: i
        }))
      }
      return []
    }
    if (modus === 'inventar-detail-kaputt' && quelle === 'inventar') return []
    return (DETAILS[quelle] || [])
      .filter(r => Number(r.entry) === Number(entryParam))
      .map(r => ({ ...r }))
  }
  return []
}

async function main () {
  try {
    abschnitt('Validierung')
    for (const [wert, label] of [['', 'leer'], ['   ', 'nur Leerzeichen'], ['x'.repeat(81), 'zu lang'], [undefined, 'fehlend']]) {
      let geworfen = false
      try { await itemsearch.suche({ text: wert }) } catch (e) { geworfen = true }
      check(geworfen, `Suchtext ${label} wird abgelehnt`)
    }

    abschnitt('Namenssuche, Lokalisierung (ID-Spalte) und Bestand')
    modus = 'normal'
    localeQueries.length = 0
    templateQueries.length = 0
    for (const k of Object.keys(aggQueries)) delete aggQueries[k]
    for (const k of Object.keys(detailQueries)) delete detailQueries[k]
    const r = await itemsearch.suche({ text: '  schwert  ', sprache: 'de' })
    check(r.ok === true && r.items.length === 2, 'zwei Treffer')
    check(/name LIKE \?/.test(letzteTemplateSql) && /ESCAPE '\\\\'/.test(letzteTemplateSql), 'Textsuche nutzt name LIKE ? mit ESCAPE')
    check(letzteTemplateParameter[0] === '%schwert%', 'Suchmuster getrimmt und mit % umschlossen')
    check(localeQueries.length === 1 && localeQueries[0].params[0] === 'deDE', 'deutsche Lokalisierung abgefragt')
    check(/ID AS entry/.test(localeQueries[0].sql) && /ID IN/.test(localeQueries[0].sql), 'Locale-Abfrage nutzt ID-Spalte')
    check(/LIMIT \?/.test(letzteTemplateSql) && letzteTemplateParameter[letzteTemplateParameter.length - 1] === 20, 'Standardlimit 20')
    check(aggQueries.inventar === 1 && aggQueries.post === 1 && aggQueries.auktion === 1 && aggQueries.gilde === 1, 'je Quelle genau eine Aggregatabfrage')
    check(detailQueries.inventar === 2 && detailQueries.post === 1 && detailQueries.auktion === 1 && detailQueries.gilde === 1, 'eine Detailabfrage je Entry mit Aggregat-Treffer')
    check(/SUM\(ii\.`Count`\) AS anzahl/.test(lastAggSql.inventar) && /GROUP BY ii\.itemEntry/.test(lastAggSql.inventar), 'Aggregat mit SUM/GROUP BY')
    check(/WHERE ii\.itemEntry = \?/.test(lastDetailSql.inventar) && /LIMIT 100/.test(lastDetailSql.inventar), 'Detailabfrage pro Entry mit LIMIT 100')
    check(lastDetailParams.inventar.length === 1 && lastDetailParams.inventar[0] === 200, 'Detailabfrage erhaelt die Entry-ID als Parameter')
    check(/IN \(\?, \?\)/.test(lastAggSql.inventar), 'Aggregatabfrage parametrisiert mit IN-Platzhaltern')

    const i100 = r.items.find(i => i.entry === 100)
    const i200 = r.items.find(i => i.entry === 200)
    check(i100.name === 'Deutsches Schwert', 'lokalisierter Titel ueberschreibt name')
    check(i200.name === 'Schwert der Tapferkeit', 'fehlende Uebersetzung faellt auf name zurueck')
    check(i100.quality === 3 && i100.itemLevel === 40, 'Quality und ItemLevel uebernommen')
    check(JSON.stringify(i100.counts) === JSON.stringify({ inventar: 3, post: 7, auktion: 0, gilde: 5 }), 'counts ausschliesslich aus Aggregat')
    check(i100.total === 15, 'total = Summe der Aggregat-counts')
    check(i200.counts.inventar === 1 && i200.counts.auktion === 1 && i200.total === 2, 'zweiter Treffer zaehlt nur eigene Bestaende')
    check(i100.orte.length === 5, 'fuenf Detail-Orte fuer Entry 100')

    const rucksack = i100.orte.find(o => o.art === 'inventar' && o.ort === 'Rucksack')
    const tasche = i100.orte.find(o => o.art === 'inventar' && o.ort === 'Tasche 1')
    check(!!rucksack && rucksack.guid === 500 && rucksack.charGuid === 10 && rucksack.name === 'Alice' && rucksack.account === 7 && rucksack.anzahl === 2, 'Inventar-Ort mit charGuid und Item-guid')
    check(!!rucksack && rucksack.platz === 3, 'Platz (slot) mitgegeben')
    check(!!tasche && tasche.guid === 501 && tasche.charGuid === 11 && tasche.anzahl === 1 && tasche.platz === 5, 'Tasche 1 mit Platz und charGuid')
    const post = i100.orte.find(o => o.art === 'post' && o.mailId === 12)
    const postOhneChar = i100.orte.find(o => o.art === 'post' && o.mailId === 13)
    check(!!post && post.guid === 600 && post.charGuid === 11 && post.betreff === 'Hilfe' && post.anzahl === 4 && post.name === 'Bob', 'Post-Ort vollstaendig')
    check(!!postOhneChar && postOhneChar.charGuid === null && postOhneChar.name === null && postOhneChar.account === null, 'Post ohne Empfaenger-Char liefert charGuid null')
    const gilde = i100.orte.find(o => o.art === 'gilde')
    check(!!gilde && gilde.gilde === 'Gilde X' && gilde.guildId === 3 && gilde.anzahl === 5, 'Gildenbank-Ort vollstaendig')
    check(!('charGuid' in gilde), 'Gildenbank-Ort hat kein charGuid')
    const auktion = i200.orte.find(o => o.art === 'auktion' && o.auctionId === 9)
    const auktionOhne = i200.orte.find(o => o.art === 'auktion' && o.auctionId === 10)
    check(!!auktion && auktion.guid === 700 && auktion.charGuid === 10 && auktion.name === 'Alice', 'Auktions-Ort mit charGuid des Owners')
    check(!!auktionOhne && auktionOhne.charGuid === null, 'Auktion ohne Owner-Char liefert charGuid null')
    check(Array.isArray(r.quelleFehler) && r.quelleFehler.length === 0, 'keine Quellfehler im Normalfall')

    abschnitt('LIKE-Sonderzeichen werden escaped')
    modus = 'normal'
    await itemsearch.suche({ text: '50%_\\' })
    check(/name LIKE \? ESCAPE '\\\\'/.test(letzteTemplateSql), 'ESCAPE-Klausel in der Namenssuche')
    check(letzteTemplateParameter[0] === '%50\\%\\_\\\\%', '%, _ und \\ im Suchmuster escaped')

    abschnitt('Numerische Suche')
    localeQueries.length = 0
    const rNum = await itemsearch.suche({ text: '100', sprache: 'en' })
    check(/entry = \?/.test(letzteTemplateSql) && letzteTemplateParameter[0] === 100, 'numerischer Text sucht exakt nach entry')
    check(rNum.items.length === 1 && rNum.items[0].entry === 100, 'nur exakter Treffer')
    check(localeQueries[localeQueries.length - 1].params[0] === 'enUS', 'englische Lokalisierung enUS')

    abschnitt('Locale-Fallback auf entry-Spalte / fehlende Tabelle')
    modus = 'locale-alt'
    localeQueries.length = 0
    const rAlt = await itemsearch.suche({ text: 'schwert', sprache: 'de' })
    check(localeQueries.length === 2, 'erst ID-Abfrage, dann Fallback auf entry')
    check(/ID IN/.test(localeQueries[0].sql) && /entry IN/.test(localeQueries[1].sql), 'Fallback-Abfrage nutzt entry IN')
    check(rAlt.items[0].name === 'Deutsches Schwert', 'Fallback liefert lokalisierte Titel')
    modus = 'keine-locale'
    const rFallback = await itemsearch.suche({ text: 'schwert' })
    check(rFallback.items[0].name === 'Schwert', 'ohne Locale-Tabelle bleibt der Name aus item_template')

    abschnitt('Fehlende Quelle stoert andere nicht')
    modus = 'quelle-kaputt'
    quelleKaputt = 'gilde'
    const rTeil = await itemsearch.suche({ text: 'schwert' })
    check(rTeil.ok === true && rTeil.items.length === 2, 'andere Quellen laufen trotz Quellfehler weiter')
    check(rTeil.quelleFehler.length === 1 && /gilde/.test(rTeil.quelleFehler[0]), 'fehlende Gildenbank in quelleFehler vermerkt')
    const teil100 = rTeil.items.find(i => i.entry === 100)
    check(teil100.counts.inventar === 3 && teil100.counts.post === 7 && teil100.counts.gilde === 0, 'Gilden-Aggregat fehlt, andere counts bleiben')

    modus = 'inventar-agg-kaputt'
    const rA = await itemsearch.suche({ text: 'schwert' })
    check(rA.quelleFehler.some(f => /inventar/.test(f)) && rA.items.find(i => i.entry === 100).counts.inventar === 0, 'fehlendes Count im Aggregat zaehlt nicht, andere Quellen laufen')
    check(rA.items.find(i => i.entry === 100).counts.post === 7, 'Post-Count trotz Inventarfehler')

    modus = 'inventar-detail-kaputt'
    const rD = await itemsearch.suche({ text: 'schwert' })
    check(rD.quelleFehler.some(f => /inventar/.test(f)), 'Detailfehler landet in quelleFehler')
    check(rD.items.find(i => i.entry === 100).counts.inventar === 3, 'counts bleiben aus dem Aggregat')
    check(rD.items.find(i => i.entry === 100).orte.every(o => o.art !== 'inventar'), 'keine Inventar-Orte bei Detailfehler')

    abschnitt('QA-Fall 5983: Detailabfragen pro Entry mit LIMIT 100')
    modus = 'viele'
    for (const k of Object.keys(aggQueries)) delete aggQueries[k]
    for (const k of Object.keys(detailQueries)) delete detailQueries[k]
    const detailEintraege = []
    const origQueryFuerViele = db.query
    db.query = async (kind, sql, params) => {
      if (kind === 'chars' && !/GROUP BY ii\.itemEntry/.test(sql) && /character_inventory/.test(sql)) {
        detailEintraege.push({ entry: params[0], sql })
      }
      return origQueryFuerViele(kind, sql, params)
    }
    const rViele = await itemsearch.suche({ text: 'schwert' })
    db.query = origQueryFuerViele
    const viel = rViele.items.find(i => i.entry === 100)
    const zweiter = rViele.items.find(i => i.entry === 200)
    check(aggQueries.inventar === 1 && detailQueries.inventar === 2, 'ein Aggregat, aber eine Detailabfrage pro Entry')
    check(detailEintraege.length === 2 && detailEintraege[0].entry === 100 && detailEintraege[1].entry === 200, 'beide Entries erhalten ihre eigene Detailabfrage')
    check(detailEintraege.every(d => /LIMIT 100/.test(d.sql) && /WHERE ii\.itemEntry = \?/.test(d.sql)), 'jede Detailabfrage hat WHERE Entry und LIMIT 100')
    check(viel.counts.inventar === 5983 && viel.total === 5983, 'counts/total stammen aus dem Aggregat (5983)')
    const invOrte = viel.orte.filter(o => o.art === 'inventar')
    check(invOrte.length === 100, 'erster Entry mit >4000 Details wird auf 100 Orte begrenzt')
    check(zweiter.counts.inventar === 120 && zweiter.total === 120, 'zweiter Entry behaelt seinen Aggregat-Count')
    const zweiteOrte = zweiter.orte.filter(o => o.art === 'inventar')
    check(zweiteOrte.length === 100, 'zweiter Entry bekommt trotzdem seine bis zu 100 Orte')
    check(zweiteOrte.every(o => Number.isInteger(o.charGuid)), 'jeder Inventar-Ort traegt charGuid')

    abschnitt('Kein Treffer')
    modus = 'normal'
    const rLeer = await itemsearch.suche({ text: '999' })
    check(rLeer.ok === true && rLeer.items.length === 0 && Array.isArray(rLeer.quelleFehler), 'leeres Ergebnis bei unbekanntem Item')

    abschnitt('Limit wird auf 20 begrenzt')
    await itemsearch.suche({ text: 'schwert', limit: 500 })
    check(letzteTemplateParameter[letzteTemplateParameter.length - 1] === 20, 'limit > 20 wird auf 20 gekappt')
    await itemsearch.suche({ text: 'schwert', limit: 5 })
    check(letzteTemplateParameter[letzteTemplateParameter.length - 1] === 5, 'kleineres limit wird verwendet')
  } finally {
    db.nameOf = originalNameOf
    db.query = originalQuery
  }
}

main().then(() => {
  console.log('')
  console.log(fehler ? `${fehler} Pruefung(en) fehlgeschlagen.` : 'Item-Suche: alle Pruefungen bestanden.')
  process.exitCode = fehler ? 1 : 0
}).catch(e => {
  console.error(e)
  process.exitCode = 1
})
