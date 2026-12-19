'use strict'

/*
 * Prueft, ob jeder in der Oberflaeche abonnierte Ereigniskanal
 * (api.on('kanal', ...)) in der EVENTS-Whitelist von electron/preload.js
 * steht. Dynamische Aufrufe (api.on(variable, ...)) werden bewusst nicht
 * ausgewertet und erzeugen keine Fehlalarme.
 *
 * Aufruf: node scripts/check-preload-events.js
 */

const fs = require('fs')
const path = require('path')

const WURZEL = path.join(__dirname, '..')
const preloadPfad = path.join(WURZEL, 'electron', 'preload.js')
const srcDir = path.join(WURZEL, 'src')

function lauf (dir, end, treffer = []) {
  let eintraege = []
  try { eintraege = fs.readdirSync(dir, { withFileTypes: true }) } catch (_) { return treffer }
  for (const e of eintraege) {
    const voll = path.join(dir, e.name)
    if (e.isDirectory()) lauf(voll, end, treffer)
    else if (end.test(e.name)) treffer.push(voll)
  }
  return treffer
}

const preload = fs.readFileSync(preloadPfad, 'utf8')
const block = /const\s+EVENTS\s*=\s*\[([\s\S]*?)\]/.exec(preload)
if (!block) {
  console.log('  FEHLER: EVENTS-Liste in electron/preload.js nicht gefunden')
  process.exit(1)
}
const erlaubt = new Set()
for (const m of block[1].matchAll(/['"]([^'"]+)['"]/g)) erlaubt.add(m[1])
if (!erlaubt.size) {
  console.log('  FEHLER: EVENTS-Liste in electron/preload.js ist leer')
  process.exit(1)
}

const dateien = lauf(srcDir, /\.(js|jsx)$/)
const verwendet = new Map()
for (const datei of dateien) {
  const text = fs.readFileSync(datei, 'utf8')
  for (const m of text.matchAll(/\b(?:window\.)?api\.on\s*\(\s*(['"])([^'"]+)\1/g)) {
    const kanal = m[2]
    const zeile = text.slice(0, m.index).split('\n').length
    if (!verwendet.has(kanal)) verwendet.set(kanal, [])
    verwendet.get(kanal).push(`${path.relative(WURZEL, datei)}:${zeile}`)
  }
}

const fehlend = [...verwendet.keys()].filter(k => !erlaubt.has(k)).sort()
console.log(`  ${verwendet.size} verwendete Ereigniskanäle, ${erlaubt.size} in preload.js erlaubt`)
for (const kanal of fehlend) {
  console.log(`  FEHLER: Kanal "${kanal}" fehlt in EVENTS (verwendet in ${verwendet.get(kanal).join(', ')})`)
}
if (!fehlend.length) {
  console.log('  Alle verwendeten Ereigniskanäle sind in preload.js erlaubt.')
}
process.exit(fehlend.length ? 1 : 0)
