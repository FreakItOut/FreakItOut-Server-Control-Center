'use strict'

const path = require('path')
const fs = require('fs')
const store = require('../store')
const sicherung = require('./sicherung')

/*
 * Wo liegen die Konfigurationsdateien? AzerothCore legt sie direkt neben
 * der jeweiligen Binary ab - worldserver.conf also im worldserver-Ordner.
 * Der Nutzer kann die Ordner in den Einstellungen frei waehlen.
 *
 * Statt eines bekannten Schluessels ("world", "auth", "playerbots") darf
 * auch ein vollstaendiger Pfad uebergeben werden. Dann wird genau diese
 * Datei benutzt - so laesst sich eine playerbots.conf an einem selbst
 * gewaehlten Ort gezielt ansprechen.
 */
function candidates (file) {
  if (typeof file === 'string' && path.isAbsolute(file) && /\.(conf|dist)$/i.test(file)) {
    return [file]
  }

  const s = store.read().server
  const worldDir = s.worldConfDir || path.dirname(s.worldExe || '')
  const authDir = s.authConfDir || path.dirname(s.authExe || '')

  if (file === 'world') {
    return [
      path.join(worldDir, 'worldserver.conf'),
      path.join(worldDir, 'worldserver.conf.dist'),
      // manche Builds legen sie unter configs/ ab
      path.join(path.dirname(worldDir), 'configs', 'worldserver.conf')
    ]
  }
  if (file === 'auth') {
    return [
      path.join(authDir, 'authserver.conf'),
      path.join(authDir, 'authserver.conf.dist'),
      path.join(path.dirname(authDir), 'configs', 'authserver.conf')
    ]
  }
  if (file === 'playerbots') {
    // AzerothCore laedt Modul-Konfigurationen aus <configs>/modules/. Dort
    // liegt die playerbots.conf bei manchen Repacks, nicht neben der
    // worldserver.conf - ohne diesen Zweig wird sie nie gefunden.
    const basis = [
      worldDir,
      path.dirname(worldDir),
      path.join(path.dirname(worldDir), 'configs')
    ]
    const kandidaten = []
    for (const b of basis) {
      kandidaten.push(
        path.join(b, 'playerbots.conf'),
        path.join(b, 'playerbots.conf.dist'),
        path.join(b, 'modules', 'playerbots.conf'),
        path.join(b, 'modules', 'playerbots.conf.dist')
      )
    }
    return kandidaten
  }
  return []
}

// Erste existierende Datei oder null
function resolveTarget (file) {
  return candidates(file).find(p => p && fs.existsSync(p)) || null
}

function available () {
  return ['world', 'auth', 'playerbots'].map(key => {
    const found = resolveTarget(key)
    return { key, path: found, exists: !!found }
  })
}

// Aktuelle Werte aus einer .conf auslesen: KEY = VALUE
function parseConf (text) {
  const out = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      out.push({ type: 'comment', raw: rawLine })
      continue
    }
    const idx = line.indexOf('=')
    if (idx === -1) {
      out.push({ type: 'raw', raw: rawLine })
      continue
    }
    out.push({
      type: 'setting',
      key: line.slice(0, idx).trim(),
      value: line.slice(idx + 1).trim(),
      raw: rawLine
    })
  }
  return out
}

function targetFile (file) {
  const p = resolveTarget(file)
  if (!p) {
    throw new Error(
      `Keine Konfigurationsdatei für "${file}" gefunden. Pfad in den Einstellungen prüfen (Einstellungen → Server-Pfade).`
    )
  }
  return p
}

function readConfig (file) {
  const p = targetFile(file)
  const text = fs.readFileSync(p, 'utf8')
  return { path: p, lines: parseConf(text) }
}

/*
 * Werte gezielt setzen, ohne die ganze Datei durch den Renderer zu schleifen.
 * Vorhandene Schluessel werden ersetzt, neue werden am Ende angehaengt.
 */
function writeSettings ({ file, entries }) {
  const p = targetFile(file)
  const text = fs.readFileSync(p, 'utf8')
  const lines = parseConf(text)

  const wanted = new Map()
  for (const e of entries || []) {
    if (e && e.key) wanted.set(e.key.trim(), String(e.value ?? '').trim())
  }

  const seen = new Set()
  const out = []
  for (const l of lines) {
    if (l.type === 'setting' && wanted.has(l.key)) {
      out.push(`${l.key} = ${wanted.get(l.key)}`)
      seen.add(l.key)
    } else {
      out.push(l.raw)
    }
  }

  const missing = [...wanted.keys()].filter(k => !seen.has(k))
  if (missing.length) {
    while (out.length && out[out.length - 1].trim() === '') out.pop()
    out.push('')
    out.push('# --- vom FreakItOut Server Control Center hinzugefuegt ---')
    for (const k of missing) out.push(`${k} = ${wanted.get(k)}`)
  }

  /*
   * Sichern. Es gibt jetzt mehr als eine Stufe: die klassische ".bak"
   * (immer, sofort) und eine mit Zeitstempel im Ordner neben der Datei.
   * Bisher wurde nur die ".bak" geschrieben und dabei immer ueberschrieben
   * - nach dem zweiten Speichern war der Stand von vor dem ersten weg.
   */
  const gesichert = sicherung.sichern(p)

  fs.writeFileSync(p, out.join('\n'), 'utf8')
  // Konfig geändert -> der laufende Worldserver nutzt noch die alten Werte
  try { require('../store').write({ restartNoetig: true }) } catch (_) {}
  return {
    ok: true,
    path: p,
    backup: gesichert.alt,
    sicherungen: gesichert.neu ? [gesichert.neu] : [],
    added: missing,
    updated: [...seen]
  }
}

function saveConfig ({ file, lines }) {
  const p = targetFile(file)
  const gesichert = sicherung.sichern(p)

  const text = lines
    .map(l => {
      if (l.type === 'setting') return `${l.key} = ${l.value}`
      return l.raw
    })
    .join('\n')

  fs.writeFileSync(p, text, 'utf8')
  return {
    ok: true,
    path: p,
    backup: gesichert.alt,
    sicherungen: gesichert.neu ? [gesichert.neu] : []
  }
}

/*
 * Die Sicherungen einer Datei auflisten. Das Panel zeigt sie an, damit
 * sichtbar ist, welche Stufen es gibt - und man eine aeltere zurueckspielen
 * kann.
 */
function sicherungenListen ({ file }) {
  const p = targetFile(file)
  return {
    pfad: p,
    ordner: sicherung.sicherungsOrdner(p),
    alt: fs.existsSync(p + '.bak') ? p + '.bak' : null,
    liste: sicherung.listen(p)
  }
}

/*
 * Eine aeltere Stufe zurueckspielen. Der jetzige Stand wird vorher
 * gesichert - sonst waere der Zustand, den man gerade wiederherstellt,
 * verloren.
 */
function sicherungZurueckspielen ({ file, pfad }) {
  const p = targetFile(file)
  return sicherung.zurueckspielen(p, pfad)
}

function searchConfig ({ file, term, settingOnly = true }) {
  const data = readConfig(file)
  const t = (term || '').toLowerCase()
  const out = []
  data.lines.forEach((l, i) => {
    if (!t) {
      out.push({ index: i, ...l })
      return
    }
    if (l.type === 'setting') {
      if (l.key.toLowerCase().includes(t) || String(l.value).toLowerCase().includes(t)) {
        out.push({ index: i, ...l })
      }
    } else if (!settingOnly && l.raw.toLowerCase().includes(t)) {
      out.push({ index: i, ...l })
    }
  })
  return { path: data.path, lines: out }
}

/*
 * Einfacher Block-Diff zweier Textstaende (CRLF/LF werden normalisiert):
 * gemeinsamer Anfang und gemeinsames Ende werden uebersprungen, der mittlere
 * Bereich ergibt "entfernt" (nur im Backup) und "hinzugefuegt" (nur aktuell).
 */
function diffZeilen (backupText, aktuellText) {
  const teilen = text => {
    const s = String(text == null ? '' : text).replace(/\r\n?/g, '\n')
    return s === '' ? [] : s.split('\n')
  }
  const alt = teilen(backupText)
  const neu = teilen(aktuellText)
  let start = 0
  while (start < alt.length && start < neu.length && alt[start] === neu[start]) start++
  let endeAlt = alt.length - 1
  let endeNeu = neu.length - 1
  while (endeAlt >= start && endeNeu >= start && alt[endeAlt] === neu[endeNeu]) {
    endeAlt--
    endeNeu--
  }
  const gleich = start + Math.max(0, alt.length - 1 - endeAlt)
  return {
    entfernt: alt.slice(start, endeAlt + 1),
    hinzugefuegt: neu.slice(start, endeNeu + 1),
    gleich
  }
}

function normPfad (p) {
  const r = path.resolve(String(p || ''))
  return process.platform === 'win32' ? r.toLowerCase() : r
}

function normName (n) {
  const s = String(n || '')
  return process.platform === 'win32' ? s.toLowerCase() : s
}

function istRegulaereDatei (p) {
  try {
    const st = fs.lstatSync(p)
    return st.isFile() && !st.isSymbolicLink()
  } catch (_) {
    return false
  }
}

function realerPfad (p) {
  try { return fs.realpathSync(p) } catch (_) { return null }
}

// Nur regulaere Dateien, deren realer Pfad im realen Zielordner liegt.
function liegtInRealemOrdner (datei, ordnerReal) {
  if (!ordnerReal) return null
  const real = realerPfad(datei)
  if (!real) return null
  if (normPfad(path.dirname(real)) !== normPfad(ordnerReal)) return null
  return real
}

/*
 * Eine Sicherung mit dem aktuellen Stand der Konfigurationsdatei vergleichen.
 * Akzeptiert nur Sicherungen, die zur Sicherungsliste dieser Datei gehoeren
 * (.bak oder eine versionierte Stufe) - kein beliebiger Pfad, keine Symlinks
 * oder Junctions nach aussen. Es wird nichts veraendert.
 */
function sicherungVergleichen ({ file, pfad } = {}) {
  const p = targetFile(file)
  if (!pfad) throw new Error('Keine Sicherungsdatei angegeben.')
  const eintraege = []
  const konfigOrdnerReal = realerPfad(path.dirname(p))
  const ordnerPfad = sicherung.sicherungsOrdner(p)
  let sicherungsOrdnerReal = null
  /*
   * Der Sicherungsordner selbst darf kein Symlink/Junction/ReparsePoint sein
   * und muss als echter Ordner direkt im realen Konfigordner mit dem
   * erwarteten Namen liegen.
   */
  try {
    const lst = fs.lstatSync(ordnerPfad)
    if (lst.isDirectory() && !lst.isSymbolicLink() && konfigOrdnerReal) {
      const real = realerPfad(ordnerPfad)
      if (real &&
          normPfad(path.dirname(real)) === normPfad(konfigOrdnerReal) &&
          normName(path.basename(real)) === normName(path.basename(ordnerPfad))) {
        sicherungsOrdnerReal = real
      }
    }
  } catch (_) {}
  if (sicherungsOrdnerReal) {
    for (const e of sicherung.listen(p)) {
      if (!e || !e.pfad || !istRegulaereDatei(e.pfad)) continue
      const real = liegtInRealemOrdner(e.pfad, sicherungsOrdnerReal)
      if (!real) continue
      eintraege.push({ ...e, realPfad: real })
    }
  }
  const altPfad = p + '.bak'
  if (istRegulaereDatei(altPfad)) {
    const realAlt = liegtInRealemOrdner(altPfad, konfigOrdnerReal)
    if (realAlt && normName(path.basename(realAlt)) === normName(path.basename(p) + '.bak')) {
      try {
        const st = fs.lstatSync(altPfad)
        eintraege.push({
          name: path.basename(altPfad),
          pfad: altPfad,
          mtime: st.mtimeMs,
          groesse: st.size,
          realPfad: realAlt
        })
      } catch (_) {}
    }
  }
  const gesucht = normPfad(pfad)
  const eintrag = eintraege.find(e => normPfad(e.pfad) === gesucht)
  if (!eintrag) {
    throw new Error('Diese Datei ist keine Sicherung der gewählten Konfigurationsdatei.')
  }
  const aktuellText = fs.readFileSync(p, 'utf8')
  const backupText = fs.readFileSync(eintrag.realPfad || eintrag.pfad, 'utf8')
  const d = diffZeilen(backupText, aktuellText)
  const zeit = Number.isFinite(new Date(eintrag.mtime).getTime())
    ? new Date(eintrag.mtime).toISOString()
    : ''
  return {
    ok: true,
    name: eintrag.name,
    zeit,
    entfernt: d.entfernt,
    hinzugefuegt: d.hinzugefuegt,
    gleich: d.gleich
  }
}

module.exports = {
  available,
  resolveTarget,
  readConfig,
  saveConfig,
  searchConfig,
  writeSettings,
  sicherungenListen,
  sicherungZurueckspielen,
  sicherungVergleichen,
  parseConf,
  __intern: { diffZeilen }
}