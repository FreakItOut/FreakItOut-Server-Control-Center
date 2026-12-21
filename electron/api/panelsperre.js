'use strict'

/*
 * Panel-Sperre (PIN): schuetzt die Oberflaeche beim Start bzw. nach
 * Inaktivitaet. Die Sperre liegt NICHT in der config.json, sondern in einer
 * eigenen Datei panel-lock.json im selben Ordner - so wird beim Teilen oder
 * Exportieren der Konfiguration kein PIN-Hash mitgegeben.
 *
 * Gespeichert werden nur Salt und scrypt-Hash (32 Bytes), nie die PIN.
 * Vergleiche laufen ueber timingSafeEqual.
 *
 * Fail-closed: Eine vorhandene, aber unlesbare oder ungueltige Sperrdatei
 * gilt NICHT als "deaktiviert", sondern als beschaedigte aktive Sperre. So
 * kann niemand die Sperre durch eine kaputte Datei umgehen. Geschrieben wird
 * atomar (Temp-Datei im selben Ordner, ACL haerten, rename).
 *
 * PIN-Fehlversuche werden im Prozess gedrosselt: nach 5 Fehlversuchen ist
 * 30 Sekunden gesperrt (ohne scrypt-Lauf). Kein Loggen von PIN/Hash/Salt.
 */

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

let store = null
let fehlversuche = 0
let gesperrtBis = 0
let zeitOverride = null

const STANDARD_AUTO_LOCK = 15
const PIN_MUSTER = /^\d{4,12}$/
const MAX_FEHLVERSUCHE = 5
const SPERRE_MS = 30 * 1000

function init (storeRef) {
  store = storeRef
  fehlversuche = 0
  gesperrtBis = 0
}

function holeStore () {
  return store || require('../store')
}

function jetztMs () {
  if (typeof zeitOverride === 'function') {
    const n = Number(zeitOverride())
    if (Number.isFinite(n)) return n
  }
  return Date.now()
}

function dateiPfad () {
  const s = holeStore()
  const configPfad = typeof s.filePathOf === 'function' ? s.filePathOf() : path.join(__dirname, '..', '..', 'config.json')
  return path.join(path.dirname(configPfad), 'panel-lock.json')
}

function autoLockZahl (wert, fallback = STANDARD_AUTO_LOCK) {
  if (wert === undefined || wert === null || wert === '') return fallback
  const n = Number(wert)
  if (!Number.isFinite(n)) return fallback
  return Math.min(240, Math.max(0, Math.trunc(n)))
}

function beschaedigt (fehler) {
  return {
    enabled: true,
    salt: '',
    hash: '',
    autoLockMinutes: STANDARD_AUTO_LOCK,
    beschaedigt: true,
    fehler
  }
}

function lesen () {
  const datei = dateiPfad()
  let text
  try {
    text = fs.readFileSync(datei, 'utf8')
  } catch (e) {
    if (e && e.code === 'ENOENT') {
      return {
        enabled: false,
        salt: '',
        hash: '',
        autoLockMinutes: STANDARD_AUTO_LOCK,
        beschaedigt: false,
        fehler: ''
      }
    }
    return beschaedigt('Die Sperrdatei ist nicht lesbar.')
  }
  let roh
  try {
    roh = JSON.parse(text)
  } catch (_) {
    return beschaedigt('Die Sperrdatei ist beschädigt (ungültige JSON-Datei).')
  }
  if (!roh || typeof roh !== 'object' || Array.isArray(roh) ||
      typeof roh.enabled !== 'boolean' ||
      (roh.salt !== undefined && typeof roh.salt !== 'string') ||
      (roh.hash !== undefined && typeof roh.hash !== 'string')) {
    return beschaedigt('Die Sperrdatei ist beschädigt (ungültiger Inhalt).')
  }
  const salt = typeof roh.salt === 'string' ? roh.salt : ''
  const hash = typeof roh.hash === 'string' ? roh.hash : ''
  if (roh.enabled === true && (!salt || !hash)) {
    return beschaedigt('Die Sperrdatei ist beschädigt (PIN-Daten fehlen).')
  }
  return {
    enabled: roh.enabled === true,
    salt,
    hash,
    autoLockMinutes: autoLockZahl(roh.autoLockMinutes),
    beschaedigt: false,
    fehler: ''
  }
}

function schreiben (daten) {
  const datei = dateiPfad()
  const ordner = path.dirname(datei)
  const temp = path.join(
    ordner,
    `.panel-lock-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`
  )
  try {
    fs.mkdirSync(ordner, { recursive: true })
    fs.writeFileSync(temp, JSON.stringify(daten, null, 2), { encoding: 'utf8', mode: 0o600 })
    try {
      const s = holeStore()
      if (typeof s.haerteZielBerechtigungen === 'function') s.haerteZielBerechtigungen(temp)
    } catch (_) {}
    fs.renameSync(temp, datei)
  } catch (e) {
    try { if (fs.existsSync(temp)) fs.unlinkSync(temp) } catch (_) {}
    throw e
  }
}

function status () {
  const d = lesen()
  if (d.beschaedigt) {
    return { enabled: true, autoLockMinutes: d.autoLockMinutes, fehler: d.fehler }
  }
  return {
    enabled: d.enabled && !!d.hash && !!d.salt,
    autoLockMinutes: d.autoLockMinutes
  }
}

function pinPasst (pin, d) {
  if (!d.salt || !d.hash) return false
  const eingabe = String(pin == null ? '' : pin)
  if (!PIN_MUSTER.test(eingabe)) return false
  try {
    const berechnet = crypto.scryptSync(eingabe, d.salt, 32)
    const gespeichert = Buffer.from(d.hash, 'hex')
    if (gespeichert.length !== berechnet.length) return false
    return crypto.timingSafeEqual(berechnet, gespeichert)
  } catch (_) {
    return false
  }
}

function drosselWartezeit (jetzt) {
  if (gesperrtBis > 0 && jetzt >= gesperrtBis) {
    gesperrtBis = 0
    fehlversuche = 0
  }
  if (gesperrtBis > jetzt) {
    return Math.max(1, Math.ceil((gesperrtBis - jetzt) / 1000))
  }
  return 0
}

function fehlschlag (jetzt) {
  fehlversuche++
  if (fehlversuche >= MAX_FEHLVERSUCHE) {
    gesperrtBis = jetzt + SPERRE_MS
    return { ok: false, gesperrt: true, warteSekunden: Math.ceil(SPERRE_MS / 1000) }
  }
  return { ok: false }
}

function pruefen ({ pin } = {}) {
  const d = lesen()
  if (d.beschaedigt) return { ok: false, fehler: d.fehler }
  if (!(d.enabled && d.hash && d.salt)) return { ok: false }
  const jetzt = jetztMs()
  const warte = drosselWartezeit(jetzt)
  if (warte > 0) return { ok: false, gesperrt: true, warteSekunden: warte }
  if (pinPasst(pin, d)) {
    fehlversuche = 0
    gesperrtBis = 0
    return { ok: true }
  }
  return fehlschlag(jetzt)
}

function setzen ({ enabled, pin, currentPin, autoLockMinutes } = {}) {
  const alt = lesen()
  if (alt.beschaedigt) {
    throw new Error(`${alt.fehler} Die Sperre kann erst geändert werden, wenn die Datei repariert oder gelöscht wurde.`)
  }
  const istAktiv = alt.enabled === true && !!alt.hash && !!alt.salt

  if (istAktiv) {
    const jetzt = jetztMs()
    const warte = drosselWartezeit(jetzt)
    if (warte > 0) {
      throw new Error(`Zu viele Fehlversuche. Bitte noch ${warte} Sekunden warten.`)
    }
    if (!pinPasst(currentPin, alt)) {
      const r = fehlschlag(jetzt)
      throw new Error(r.gesperrt
        ? `Die aktuelle PIN ist falsch. Zu viele Fehlversuche - bitte ${r.warteSekunden} Sekunden warten.`
        : 'Die aktuelle PIN ist falsch.')
    }
    fehlversuche = 0
    gesperrtBis = 0
  }

  const neuerPinRoh = pin === undefined || pin === null ? '' : String(pin)
  const neuerPin = neuerPinRoh.trim()
  if (neuerPinRoh !== '' && !PIN_MUSTER.test(neuerPin)) {
    throw new Error('Die PIN muss aus 4 bis 12 Ziffern bestehen.')
  }

  const aktiv = enabled === true
  if (aktiv && !alt.hash && !neuerPin) {
    throw new Error('Zum Aktivieren muss eine PIN aus 4 bis 12 Ziffern gesetzt werden.')
  }

  const neueAutoLock = autoLockZahl(
    autoLockMinutes !== undefined ? autoLockMinutes : alt.autoLockMinutes,
    alt.autoLockMinutes
  )

  let salt = alt.salt
  let hash = alt.hash
  if (neuerPin) {
    salt = crypto.randomBytes(16).toString('hex')
    hash = crypto.scryptSync(neuerPin, salt, 32).toString('hex')
  }
  if (!aktiv) {
    // Deaktivieren loescht Hash und Salt vollstaendig.
    salt = ''
    hash = ''
  }

  schreiben({ enabled: aktiv, salt, hash, autoLockMinutes: neueAutoLock })
  return { ok: true, status: status() }
}

module.exports = {
  init,
  status,
  pruefen,
  setzen,
  __intern: {
    dateiPfad,
    lesen,
    setzeZeit: fn => { zeitOverride = typeof fn === 'function' ? fn : null },
    setzeDrosselZurueck: () => { fehlversuche = 0; gesperrtBis = 0 }
  }
}
