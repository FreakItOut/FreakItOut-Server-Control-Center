'use strict'

const db = require('../db')

/*
 * Globale Item-Bestandssuche: Wo liegt welches Item?
 *
 * Der Item-Name steht in der Welt-Datenbank (item_template), der Bestand
 * dagegen in der Charakter-Datenbank: Inventar, Post, Auktionen, Gildenbank.
 * Beide Datenbanken werden nur gelesen - die Suche veraendert nichts.
 *
 * Jede Bestandsquelle laeuft einzeln und mit eigenem try/catch: fehlt eine
 * Tabelle oder Spalte (aeltere/abweichende Core-Schemata), steht der Grund in
 * quelleFehler und die uebrigen Quellen werden trotzdem gezeigt.
 *
 * Bestand wird zweistufig gelesen: ein Aggregat (SUM/GROUP BY) liefert die
 * Zahlen fuer counts/total, pro Entry mit Aggregat-Treffer eine eigene
 * Detailabfrage mit LIMIT 100 fuer die Orte. So kann ein Entry mit tausenden
 * Treffern das Limit der anderen Entries nicht aufbrauchen.
 */

const MAX_ORTE = 100

function int (v, fallback = 0) {
  const n = Number(v)
  return Number.isFinite(n) ? Math.trunc(n) : fallback
}

function blockweise (liste, groesse = 500) {
  const bloecke = []
  for (let i = 0; i < liste.length; i += groesse) bloecke.push(liste.slice(i, i + groesse))
  return bloecke
}

function platzhalter (anzahl) {
  return Array.from({ length: anzahl }, () => '?').join(', ')
}

function likeMuster (text) {
  const roh = String(text).replace(/([\\%_])/g, '\\$1')
  return `%${roh}%`
}

async function localeNamen (weltDb, locale, entries) {
  const namen = new Map()
  for (const block of blockweise(entries, 500)) {
    const ph = platzhalter(block.length)
    let rows = null
    try {
      // Aktuelles AzerothCore: item_template_locale hat die Spalte ID.
      rows = await db.query(
        'world',
        `SELECT ID AS entry, Name AS name
           FROM \`${weltDb}\`.item_template_locale
          WHERE locale = ? AND ID IN (${ph})`,
        [locale, ...block]
      )
      if (!Array.isArray(rows)) throw new Error('ungueltige Antwort')
    } catch (_) {
      try {
        // Aeltere Schemata fuehren die Spalte entry - Schema-Fallback.
        rows = await db.query(
          'world',
          `SELECT entry, Name AS name
             FROM \`${weltDb}\`.item_template_locale
            WHERE locale = ? AND entry IN (${ph})`,
          [locale, ...block]
        )
      } catch (_) {
        rows = null
      }
    }
    if (!Array.isArray(rows)) continue
    for (const l of rows) {
      if (!l) continue
      const schluessel = int(l.entry !== undefined ? l.entry : l.ID)
      const name = l.name || l.Name
      if (name) namen.set(schluessel, name)
    }
  }
  return namen
}

async function suche ({ text, sprache, limit } = {}) {
  const suchtext = String(text == null ? '' : text).trim()
  if (!suchtext) throw new Error('Bitte einen Suchbegriff eingeben.')
  if (suchtext.length > 80) throw new Error('Der Suchbegriff darf höchstens 80 Zeichen lang sein.')

  let grenze = Number(limit)
  if (!Number.isFinite(grenze) || grenze < 1) grenze = 20
  grenze = Math.min(20, Math.trunc(grenze))

  const numerisch = /^\d+$/.test(suchtext)
  const weltDb = db.nameOf('world')
  const bedingung = numerisch
    ? 'entry = ?'
    : "name LIKE ? ESCAPE '\\\\'"
  const parameter = numerisch ? [int(suchtext)] : [likeMuster(suchtext)]

  const templates = await db.query(
    'world',
    `SELECT entry, name, Quality AS quality, ItemLevel AS itemLevel, class, subclass
       FROM \`${weltDb}\`.item_template
      WHERE ${bedingung}
   ORDER BY entry ASC
      LIMIT ?`,
    [...parameter, grenze]
  )
  const vorlagen = Array.isArray(templates) ? templates.slice(0, grenze) : []
  if (!vorlagen.length) return { ok: true, items: [], quelleFehler: [] }

  // Titel in der gewuenschten Sprache ermitteln, sonst bleibt name stehen.
  const locale = sprache === 'de' ? 'deDE' : 'enUS'
  const entries = vorlagen.map(t => int(t.entry !== undefined ? t.entry : t.Entry))
  const localeMap = await localeNamen(weltDb, locale, entries)

  const eintraege = vorlagen.map(t => {
    const entry = int(t.entry !== undefined ? t.entry : t.Entry)
    return {
      entry,
      name: localeMap.get(entry) || t.name || t.Name || `Item ${entry}`,
      quality: int(t.quality !== undefined ? t.quality : t.Quality),
      itemLevel: int(t.itemLevel !== undefined ? t.itemLevel : t.ItemLevel),
      total: 0,
      counts: { inventar: 0, post: 0, auktion: 0, gilde: 0 },
      orte: []
    }
  })
  const nachEntry = new Map(eintraege.map(e => [e.entry, e]))
  const anzahlOrte = new Map()
  const quelleFehler = []

  // counts/total ausschliesslich aus dem Aggregat.
  const addCount = (entry, art, anzahl) => {
    const eintrag = nachEntry.get(int(entry))
    if (!eintrag) return
    const zahl = Math.max(0, int(anzahl))
    eintrag.counts[art] += zahl
    eintrag.total += zahl
  }
  // orte ausschliesslich aus den Detailzeilen, gedeckelt auf 100 je Art.
  const addOrt = (entry, art, ort) => {
    const eintrag = nachEntry.get(int(entry))
    if (!eintrag) return
    const schluessel = `${int(entry)}|${art}`
    const n = anzahlOrte.get(schluessel) || 0
    if (n >= MAX_ORTE) return
    anzahlOrte.set(schluessel, n + 1)
    eintrag.orte.push(ort)
  }
  const quelleScheitert = (name, e) => {
    quelleFehler.push(`${name}: ${e && e.message ? e.message : String(e || 'unbekannter Fehler')}`)
  }
  const charGuidAus = r => {
    const wert = r.charGuid !== undefined ? r.charGuid : r.char_guid
    return wert === undefined || wert === null ? null : int(wert)
  }
  // Detailabfrage genau eines Entries, Fehler je Quelle nur einmal melden.
  const trefferEntries = (agg, art) => {
    const treffer = []
    const gesehen = new Set()
    for (const r of agg || []) {
      const entry = int(r.entry !== undefined ? r.entry : r.itemEntry)
      addCount(entry, art, r.anzahl !== undefined ? r.anzahl : r.Count)
      if (nachEntry.has(entry) && !gesehen.has(entry)) {
        gesehen.add(entry)
        treffer.push(entry)
      }
    }
    return treffer
  }
  const detailFehlerMelden = (quelle, fehlerFlag, e) => {
    if (fehlerFlag.gemeldet) return
    fehlerFlag.gemeldet = true
    quelleScheitert(quelle, e)
  }

  for (const block of blockweise(entries, 500)) {
    const ph = platzhalter(block.length)

    // (a) Inventar
    try {
      const agg = await db.query(
        'chars',
        `SELECT ii.itemEntry AS entry, SUM(ii.\`Count\`) AS anzahl
           FROM character_inventory ci
           JOIN item_instance ii ON ii.guid = ci.item
           JOIN characters c ON c.guid = ci.guid
          WHERE ii.itemEntry IN (${ph})
       GROUP BY ii.itemEntry`,
        block
      )
      const fehlerFlag = { gemeldet: false }
      for (const entry of trefferEntries(agg, 'inventar')) {
        try {
          const rows = await db.query(
            'chars',
            `SELECT ci.item AS guid, ii.itemEntry AS entry, ii.\`Count\` AS anzahl,
                    c.guid AS charGuid, c.name AS name, c.account AS account,
                    ci.bag AS bag, ci.slot AS slot
               FROM character_inventory ci
               JOIN item_instance ii ON ii.guid = ci.item
               JOIN characters c ON c.guid = ci.guid
              WHERE ii.itemEntry = ?
           ORDER BY c.name ASC, ci.bag ASC, ci.slot ASC
              LIMIT ${MAX_ORTE}`,
            [entry]
          )
          for (const r of rows || []) {
            const rowEntry = r.entry !== undefined ? r.entry : entry
            const bag = int(r.bag)
            const ort = bag === 0 ? 'Rucksack' : `Tasche ${bag}`
            addOrt(rowEntry, 'inventar', {
              art: 'inventar',
              guid: int(r.guid !== undefined ? r.guid : r.item),
              charGuid: charGuidAus(r),
              name: r.name,
              account: int(r.account),
              ort,
              platz: int(r.slot),
              anzahl: int(r.anzahl !== undefined ? r.anzahl : r.Count)
            })
          }
        } catch (e) { detailFehlerMelden('inventar', fehlerFlag, e) }
      }
    } catch (e) { quelleScheitert('inventar', e) }

    // (b) Post
    try {
      const agg = await db.query(
        'chars',
        `SELECT ii.itemEntry AS entry, SUM(ii.\`Count\`) AS anzahl
           FROM mail_items mi
           JOIN item_instance ii ON ii.guid = mi.item_guid
           JOIN mail m ON m.id = mi.mail_id
      LEFT JOIN characters c ON c.guid = m.receiver
          WHERE ii.itemEntry IN (${ph})
       GROUP BY ii.itemEntry`,
        block
      )
      const fehlerFlag = { gemeldet: false }
      for (const entry of trefferEntries(agg, 'post')) {
        try {
          const rows = await db.query(
            'chars',
            `SELECT ii.guid AS guid, ii.itemEntry AS entry, ii.\`Count\` AS anzahl,
                    mi.mail_id AS mailId, m.subject AS betreff,
                    c.guid AS charGuid, c.name AS name, c.account AS account
               FROM mail_items mi
               JOIN item_instance ii ON ii.guid = mi.item_guid
               JOIN mail m ON m.id = mi.mail_id
          LEFT JOIN characters c ON c.guid = m.receiver
              WHERE ii.itemEntry = ?
           ORDER BY c.name ASC, mi.mail_id ASC
              LIMIT ${MAX_ORTE}`,
            [entry]
          )
          for (const r of rows || []) {
            const rowEntry = r.entry !== undefined ? r.entry : entry
            const anzahl = r.anzahl !== undefined ? r.anzahl : r.Count
            addOrt(rowEntry, 'post', {
              art: 'post',
              guid: int(r.guid !== undefined ? r.guid : r.item),
              charGuid: charGuidAus(r),
              name: r.name != null ? r.name : null,
              account: r.account != null ? int(r.account) : null,
              mailId: int(r.mailId !== undefined ? r.mailId : r.mail_id),
              betreff: r.betreff !== undefined ? (r.betreff || '') : (r.subject || ''),
              anzahl: int(anzahl)
            })
          }
        } catch (e) { detailFehlerMelden('post', fehlerFlag, e) }
      }
    } catch (e) { quelleScheitert('post', e) }

    // (c) Auktionen
    try {
      const agg = await db.query(
        'chars',
        `SELECT ii.itemEntry AS entry, SUM(ii.\`Count\`) AS anzahl
           FROM auctionhouse a
           JOIN item_instance ii ON ii.guid = a.itemguid
      LEFT JOIN characters c ON c.guid = a.itemowner
          WHERE ii.itemEntry IN (${ph})
       GROUP BY ii.itemEntry`,
        block
      )
      const fehlerFlag = { gemeldet: false }
      for (const entry of trefferEntries(agg, 'auktion')) {
        try {
          const rows = await db.query(
            'chars',
            `SELECT ii.guid AS guid, ii.itemEntry AS entry, ii.\`Count\` AS anzahl,
                    a.id AS auctionId, c.guid AS charGuid,
                    c.name AS name, c.account AS account
               FROM auctionhouse a
               JOIN item_instance ii ON ii.guid = a.itemguid
          LEFT JOIN characters c ON c.guid = a.itemowner
              WHERE ii.itemEntry = ?
           ORDER BY c.name ASC, a.id ASC
              LIMIT ${MAX_ORTE}`,
            [entry]
          )
          for (const r of rows || []) {
            const rowEntry = r.entry !== undefined ? r.entry : entry
            const anzahl = r.anzahl !== undefined ? r.anzahl : r.Count
            addOrt(rowEntry, 'auktion', {
              art: 'auktion',
              guid: int(r.guid !== undefined ? r.guid : r.item),
              charGuid: charGuidAus(r),
              name: r.name != null ? r.name : null,
              account: r.account != null ? int(r.account) : null,
              auctionId: int(r.auctionId !== undefined ? r.auctionId : r.id),
              anzahl: int(anzahl)
            })
          }
        } catch (e) { detailFehlerMelden('auktion', fehlerFlag, e) }
      }
    } catch (e) { quelleScheitert('auktion', e) }

    // (d) Gildenbank
    try {
      const agg = await db.query(
        'chars',
        `SELECT ii.itemEntry AS entry, SUM(ii.\`Count\`) AS anzahl
           FROM guild_bank_item gb
           JOIN item_instance ii ON ii.guid = gb.item_guid
           JOIN guild g ON g.guildid = gb.guildid
          WHERE ii.itemEntry IN (${ph})
       GROUP BY ii.itemEntry`,
        block
      )
      const fehlerFlag = { gemeldet: false }
      for (const entry of trefferEntries(agg, 'gilde')) {
        try {
          const rows = await db.query(
            'chars',
            `SELECT ii.guid AS guid, ii.itemEntry AS entry, ii.\`Count\` AS anzahl,
                    g.name AS gilde, g.guildid AS guildId
               FROM guild_bank_item gb
               JOIN item_instance ii ON ii.guid = gb.item_guid
               JOIN guild g ON g.guildid = gb.guildid
              WHERE ii.itemEntry = ?
           ORDER BY g.name ASC, g.guildid ASC
              LIMIT ${MAX_ORTE}`,
            [entry]
          )
          for (const r of rows || []) {
            const rowEntry = r.entry !== undefined ? r.entry : entry
            const anzahl = r.anzahl !== undefined ? r.anzahl : r.Count
            addOrt(rowEntry, 'gilde', {
              art: 'gilde',
              gilde: r.gilde !== undefined ? r.gilde : r.name,
              guildId: int(r.guildId !== undefined ? r.guildId : r.guildid),
              anzahl: int(anzahl)
            })
          }
        } catch (e) { detailFehlerMelden('gilde', fehlerFlag, e) }
      }
    } catch (e) { quelleScheitert('gilde', e) }
  }

  return { ok: true, items: eintraege, quelleFehler }
}

module.exports = { suche }
