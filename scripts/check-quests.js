'use strict'

/*
 * Unit-Test fuer characters.quests (electron/api/characters.js) mit
 * gemockter Datenbank und Schema-Pruefung. Keine DB, kein Electron.
 */

const db = require('../electron/db')
const schema = require('../electron/db-schema')
const characters = require('../electron/api/characters')

let fehler = 0
const check = (cond, label) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + label)
  if (!cond) fehler++
}
const abschnitt = t => console.log('\n=== ' + t + ' ===')

const originalQuery = db.query
const originalNameOf = db.nameOf
const originalTabelleFehlt = schema.tabelleFehlt

let tabelleFehlt = false
let localeAufrufe = []
let charsSql = ''
let ohneRequiredSpalten = false
let localeDbFehler = false
let templateDbFehler = false

const statusRows = [
  {
    quest: 100, status: 3, timer: 60,
    mobcount1: 1, mobcount2: 2, mobcount3: 0, mobcount4: 0,
    itemcount1: 4, itemcount2: 0, itemcount3: 0, itemcount4: 0, itemcount5: 0, itemcount6: 0,
    playercount: 2
  },
  {
    quest: 200, status: 1, timer: 0,
    mobcount1: 0, mobcount2: 0, mobcount3: 0, mobcount4: 0,
    itemcount1: 0, itemcount2: 0, itemcount3: 0, itemcount4: 0, itemcount5: 0, itemcount6: 0,
    playercount: 1
  }
]

db.nameOf = kind => (kind === 'world' ? 'acore_world' : kind)
db.query = async (kind, sql, params) => {
  if (kind === 'chars' && /character_queststatus/.test(sql)) {
    charsSql = sql
    return statusRows
  }
  if (kind === 'world' && /quest_template_locale/.test(sql)) {
    localeAufrufe.push(params)
    if (localeDbFehler) throw new Error('connect ECONNREFUSED 127.0.0.1:3306')
    if (params[0] === 'deDE') return [{ ID: 100, Title: 'Der deutsche Titel' }]
    return [{ ID: 100, Title: 'The English Title' }]
  }
  if (kind === 'world' && /quest_template/.test(sql)) {
    if (templateDbFehler) throw new Error('connect ECONNREFUSED 127.0.0.1:3306')
    if (ohneRequiredSpalten && /RequiredNpcOrGoCount1/.test(sql)) {
      throw new Error("Unknown column 'RequiredNpcOrGoCount1'")
    }
    if (/RequiredNpcOrGoCount1/.test(sql)) {
      return [
        {
          ID: 100, LogTitle: 'Log Titel 100', QuestLevel: 10, MinLevel: 5,
          RequiredNpcOrGoCount1: 3, RequiredNpcOrGoCount2: 0, RequiredNpcOrGoCount3: 0, RequiredNpcOrGoCount4: 0,
          RequiredItemCount1: 4, RequiredItemCount2: 0, RequiredItemCount3: 0,
          RequiredItemCount4: 0, RequiredItemCount5: 0, RequiredItemCount6: 0,
          RequiredPlayerKills: 2
        },
        {
          ID: 200, LogTitle: 'Log Titel 200', QuestLevel: 20, MinLevel: 15,
          RequiredNpcOrGoCount1: 0, RequiredNpcOrGoCount2: 0, RequiredNpcOrGoCount3: 0, RequiredNpcOrGoCount4: 0,
          RequiredItemCount1: 0, RequiredItemCount2: 0, RequiredItemCount3: 0,
          RequiredItemCount4: 0, RequiredItemCount5: 0, RequiredItemCount6: 0,
          RequiredPlayerKills: 0
        }
      ]
    }
    return [
      { ID: 100, LogTitle: 'Log Titel 100', QuestLevel: 10, MinLevel: 5 },
      { ID: 200, LogTitle: 'Log Titel 200', QuestLevel: 20, MinLevel: 15 }
    ]
  }
  return []
}
schema.tabelleFehlt = async (kind, tabelle) => tabelle === 'character_queststatus' && tabelleFehlt

async function main () {
  try {
    abschnitt('Fehlende Tabelle')
    tabelleFehlt = true
    const r0 = await characters.quests({ guid: 3 })
    check(r0.ok === true && r0.verfuegbar === false && r0.liste.length === 0 && r0.anzahl === 0, 'verfuegbar=false bei fehlender Tabelle')

    abschnitt('Deutsche Titel + Fallback')
    tabelleFehlt = false
    const r1 = await characters.quests({ guid: 5, sprache: 'de' })
    check(r1.ok === true && r1.verfuegbar === true && r1.anzahl === 2, 'zwei Quests geliefert')
    check(/WHERE guid = \?/.test(charsSql) && /LIMIT 1000/.test(charsSql), 'Charakter-Abfrage mit guid und Limit')
    check(/mobcount1/.test(charsSql) && /itemcount6/.test(charsSql) && /playercount/.test(charsSql), 'alle Fortschrittsspalten in der Abfrage')
    check(localeAufrufe.length === 1 && localeAufrufe[0][0] === 'deDE', 'deutsche Lokalisierung abgefragt')
    check(r1.liste[0].quest === 200 && r1.liste[0].stufe === 20, 'nach Stufe absteigend sortiert')
    check(r1.liste[0].titel === 'Log Titel 200', 'fehlende Uebersetzung faellt auf LogTitle zurueck')
    check(r1.liste[1].quest === 100 && r1.liste[1].titel === 'Der deutsche Titel', 'vorhandene Uebersetzung wird benutzt')
    check(r1.liste[1].status === 3 && r1.liste[0].status === 1, 'Status bleibt numerisch')
    check(r1.liste[1].timer === 60 && r1.liste[1].spieler === 2, 'timer und spieler uebernommen')
    check(r1.liste[1].mobs.length === 4 && r1.liste[1].mobs[0] === 1 && r1.liste[1].mobs[1] === 2, 'mobs-Array korrekt')
    check(r1.liste[1].items.length === 6 && r1.liste[1].items[0] === 4, 'items-Array korrekt')
    check(r1.liste[1].minStufe === 5, 'minStufe uebernommen')
    check(JSON.stringify(r1.liste[1].ziele.mobs) === JSON.stringify([{ aktuell: 1, benoetigt: 3 }]), 'ziele.mobs nur mit benoetigt>0')
    check(JSON.stringify(r1.liste[1].ziele.items) === JSON.stringify([{ aktuell: 4, benoetigt: 4 }]), 'ziele.items strukturiert')
    check(JSON.stringify(r1.liste[1].ziele.spieler) === JSON.stringify({ aktuell: 2, benoetigt: 2 }), 'ziele.spieler strukturiert')
    check(r1.liste[0].ziele.mobs.length === 0 && r1.liste[0].ziele.items.length === 0 && r1.liste[0].ziele.spieler === null, 'quest ohne Anforderungen hat leere Ziele')

    abschnitt('Fallback ohne Required-Spalten')
    ohneRequiredSpalten = true
    const rFallback = await characters.quests({ guid: 5, sprache: 'de' })
    check(rFallback.ok === true && rFallback.liste.length === 2, 'Quest-Abfrage funktioniert auch ohne Required-Spalten')
    check(Array.isArray(rFallback.liste[1].ziele.mobs) && rFallback.liste[1].ziele.mobs.length === 0, 'ziele.mobs bleibt leeres Array')
    check(rFallback.liste[1].ziele.spieler === null, 'ziele.spieler null im Fallback')
    check(rFallback.weltFehler === undefined, 'Schema-Fallback setzt kein weltFehler')
    ohneRequiredSpalten = false

    abschnitt('Echte Welt-DB-Fehler werden gemeldet')
    localeDbFehler = true
    const origError = console.error
    const logs = []
    console.error = (...args) => { logs.push(args.join(' ')) }
    let rWelt
    try {
      rWelt = await characters.quests({ guid: 5, sprache: 'de' })
    } finally {
      console.error = origError
      localeDbFehler = false
    }
    check(rWelt.ok === true && rWelt.weltFehler === true, 'weltFehler-Flag bei Locale-Abfragefehler gesetzt')
    check(rWelt.liste.length === 2 && rWelt.liste[0].titel === 'Log Titel 200' && rWelt.liste[1].titel === 'Log Titel 100', 'LogTitle-Fallback bleibt bei Locale-Fehler erhalten')
    check(logs.length === 1 && /Welt-Datenbank-Abfrage fehlgeschlagen/.test(logs[0]), 'echter Welt-DB-Fehler wird einmal protokolliert')
    templateDbFehler = true
    const rTemplate = await characters.quests({ guid: 5, sprache: 'de' })
    templateDbFehler = false
    check(rTemplate.ok === true && rTemplate.weltFehler === true && rTemplate.liste.length === 2, 'weltFehler-Flag bei Template-Abfragefehler gesetzt')
    check(logs.length === 1, 'weitere Fehler werden nicht erneut gespammt')

    abschnitt('Englisch + ungueltige GUID')
    localeAufrufe = []
    const r2 = await characters.quests({ guid: '5' })
    check(localeAufrufe.length === 1 && localeAufrufe[0][0] === 'enUS', 'Standardsprache enUS')
    check(r2.liste[1].titel === 'The English Title', 'englischer Titel benutzt')
    let geworfen = false
    try { await characters.quests({ guid: 'abc' }) } catch (e) { geworfen = true }
    check(geworfen, 'ungueltige GUID wirft Fehler')
    geworfen = false
    try { await characters.quests({}) } catch (e) { geworfen = true }
    check(geworfen, 'fehlende GUID wirft Fehler')
  } finally {
    db.query = originalQuery
    db.nameOf = originalNameOf
    schema.tabelleFehlt = originalTabelleFehlt
  }
}

main().then(() => {
  console.log('')
  console.log(fehler ? `${fehler} Pruefung(en) fehlgeschlagen.` : 'Quests: alle Pruefungen bestanden.')
  process.exitCode = fehler ? 1 : 0
}).catch(e => {
  console.error(e)
  process.exitCode = 1
})
