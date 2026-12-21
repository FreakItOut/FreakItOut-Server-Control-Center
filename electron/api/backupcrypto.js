'use strict'

/*
 * Verschluesselte Datenbanksicherungen (AES-256-GCM mit scrypt).
 *
 * Aufbau einer Datei:
 *   MAGIC (8 Bytes) | Salt (16) | IV (12) | Chiffrat ... | Auth-Tag (16)
 *
 * Der Schluessel wird je Datei mit einem zufaelligen Salt aus dem Passwort
 * abgeleitet (scrypt). Der GCM-Tag steht am Ende und authentifiziert Kopf und
 * Chiffrat: eine manipulierte Datei oder ein falsches Passwort fallen beim
 * Entschluesseln auf, statt halbe Daten in MySQL zu spielen.
 *
 * Alles laeuft als Strom - eine Sicherung ist mehrere hundert MB gross und
 * darf nicht komplett in den Speicher geladen werden. Es entsteht auch keine
 * Klartext-Zwischendatei: entschluesseln() liefert einen lesbaren Strom, der
 * direkt in mysql gepiped wird, nachdem pruefe() den Tag bestaetigt hat.
 */

const fs = require('fs')
const crypto = require('crypto')
const { PassThrough } = require('stream')

const MAGIC = Buffer.from('WPENC001', 'latin1')
const SALT_LEN = 16
const IV_LEN = 12
const TAG_LEN = 16
const KEY_LEN = 32
const KOPF_LEN = MAGIC.length + SALT_LEN + IV_LEN
const SCRYPT_OPTIONEN = { N: 16384, r: 8, p: 1 }

const FEHLER_PASSWORT = 'Kein Passwort für die verschlüsselte Sicherungsdatei angegeben.'
const FEHLER_PRUEFUNG = 'Falsches Passwort oder die Sicherungsdatei wurde verändert.'
const FEHLER_FORMAT = 'Die Datei hat kein gültiges Verschlüsselungsformat.'

function schluessel (passwort, salt) {
  return crypto.scryptSync(Buffer.from(String(passwort), 'utf8'), salt, KEY_LEN, SCRYPT_OPTIONEN)
}

function verschluesseln (inputStream, zielDatei, passwort) {
  return new Promise((resolve, reject) => {
    if (typeof passwort !== 'string' || passwort === '') {
      reject(new Error('Kein Passwort für die Verschlüsselung angegeben.'))
      return
    }
    let salt
    let iv
    let cipher
    let aus
    try {
      salt = crypto.randomBytes(SALT_LEN)
      iv = crypto.randomBytes(IV_LEN)
      const key = schluessel(passwort, salt)
      cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LEN })
      aus = fs.createWriteStream(zielDatei)
    } catch (e) {
      reject(e)
      return
    }

    let erledigt = false
    let geschrieben = false
    const zerstoereAlles = () => {
      try { if (inputStream && typeof inputStream.destroy === 'function') inputStream.destroy() } catch (_) {}
      try { if (cipher && typeof cipher.destroy === 'function') cipher.destroy() } catch (_) {}
      try { if (aus && typeof aus.destroy === 'function') aus.destroy() } catch (_) {}
    }
    /*
     * Fehler erst melden, wenn der interne WriteStream wirklich geschlossen
     * ist - der Aufrufer loescht danach die Zieldatei (Windows laesst ein
     * unlink auf einem noch offenen Handle scheitern).
     */
    const scheitern = e => {
      if (erledigt) return
      erledigt = true
      const fehler = e instanceof Error ? e : new Error(String(e))
      zerstoereAlles()
      if (!aus || aus.closed) {
        reject(fehler)
        return
      }
      let fertig = false
      const abschluss = () => {
        if (fertig) return
        fertig = true
        clearTimeout(timer)
        reject(fehler)
      }
      let timer = setTimeout(abschluss, 600)
      if (timer.unref) timer.unref()
      try {
        aus.once('close', abschluss)
      } catch (_) {
        abschluss()
      }
    }

    aus.on('error', scheitern)
    cipher.on('error', scheitern)
    if (inputStream && typeof inputStream.on === 'function') {
      inputStream.on('error', scheitern)
      let eingabeBeendet = false
      inputStream.on('end', () => { eingabeBeendet = true })
      inputStream.on('close', () => {
        if (!eingabeBeendet && !erledigt) scheitern(new Error('Verschlüsselung abgebrochen.'))
      })
    }
    aus.on('finish', () => { geschrieben = true })
    /*
     * Erst 'close' loest auf: dann ist auch der Dateideskriptor zu. Wird die
     * Datei vor dem fertigen Schreiben geschlossen (Abbruch), ist das ein
     * Fehler und kein gueltiges Chiffrat.
     */
    aus.on('close', () => {
      if (erledigt) return
      if (geschrieben) {
        erledigt = true
        resolve()
        return
      }
      erledigt = true
      const fehler = new Error('Verschlüsselung abgebrochen.')
      zerstoereAlles()
      reject(fehler)
    })

    if (!inputStream || inputStream.destroyed) {
      scheitern(new Error('Verschlüsselung abgebrochen.'))
      return
    }

    // Kopf zuerst schreiben, danach fliesst das Chiffrat direkt in die Datei.
    aus.write(Buffer.concat([MAGIC, salt, iv]))
    cipher.pipe(aus, { end: false })
    cipher.on('end', () => {
      if (erledigt) return
      try {
        const tag = cipher.getAuthTag()
        aus.end(tag)
      } catch (e) {
        scheitern(e)
      }
    })
    inputStream.pipe(cipher)
  })
}

function pruefe (datei, passwort) {
  return new Promise((resolve, reject) => {
    if (typeof passwort !== 'string' || passwort === '') {
      reject(new Error(FEHLER_PASSWORT))
      return
    }
    const roh = fs.createReadStream(datei)
    let erledigt = false
    let kopf = Buffer.alloc(0)
    let puffer = Buffer.alloc(0)
    let decipher = null

    const scheitern = e => {
      if (erledigt) return
      erledigt = true
      try { roh.destroy() } catch (_) {}
      reject(e instanceof Error ? e : new Error(String(e)))
    }

    roh.on('error', e => scheitern(new Error(`Sicherungsdatei nicht lesbar: ${e.message}`)))
    roh.on('data', chunk => {
      if (erledigt) return
      try {
        if (!decipher) {
          kopf = Buffer.concat([kopf, chunk])
          if (kopf.length < KOPF_LEN) return
          if (!kopf.subarray(0, MAGIC.length).equals(MAGIC)) {
            scheitern(new Error(FEHLER_FORMAT))
            return
          }
          const salt = kopf.subarray(MAGIC.length, MAGIC.length + SALT_LEN)
          const iv = kopf.subarray(MAGIC.length + SALT_LEN, KOPF_LEN)
          decipher = crypto.createDecipheriv('aes-256-gcm', schluessel(passwort, salt), iv, { authTagLength: TAG_LEN })
          chunk = kopf.subarray(KOPF_LEN)
          kopf = null
          if (!chunk.length) return
        }
        puffer = puffer.length ? Buffer.concat([puffer, chunk]) : chunk
        if (puffer.length > TAG_LEN) {
          const daten = puffer.subarray(0, puffer.length - TAG_LEN)
          puffer = Buffer.from(puffer.subarray(puffer.length - TAG_LEN))
          decipher.update(daten)
        }
      } catch (e) {
        scheitern(new Error(FEHLER_PRUEFUNG))
      }
    })
    roh.on('end', () => {
      if (erledigt) return
      try {
        if (!decipher) {
          scheitern(new Error(FEHLER_FORMAT))
          return
        }
        if (puffer.length !== TAG_LEN) {
          scheitern(new Error('Die Sicherungsdatei ist unvollständig.'))
          return
        }
        decipher.setAuthTag(puffer)
        decipher.final()
        erledigt = true
        resolve({ ok: true })
      } catch (e) {
        scheitern(new Error(FEHLER_PRUEFUNG))
      }
    })
  })
}

function entschluesseln (datei, passwort) {
  const aus = new PassThrough()
  if (typeof passwort !== 'string' || passwort === '') {
    process.nextTick(() => aus.destroy(new Error(FEHLER_PASSWORT)))
    return aus
  }
  const roh = fs.createReadStream(datei)
  let kopf = Buffer.alloc(0)
  let puffer = Buffer.alloc(0)
  let decipher = null
  let erledigt = false

  const scheitern = e => {
    if (erledigt) return
    erledigt = true
    try { roh.destroy() } catch (_) {}
    aus.destroy(e instanceof Error ? e : new Error(String(e)))
  }

  roh.on('error', e => scheitern(new Error(`Sicherungsdatei nicht lesbar: ${e.message}`)))
  aus.on('close', () => {
    try { roh.destroy() } catch (_) {}
  })
  roh.on('data', chunk => {
    if (erledigt) return
    try {
      if (!decipher) {
        kopf = Buffer.concat([kopf, chunk])
        if (kopf.length < KOPF_LEN) return
        if (!kopf.subarray(0, MAGIC.length).equals(MAGIC)) {
          scheitern(new Error(FEHLER_FORMAT))
          return
        }
        const salt = kopf.subarray(MAGIC.length, MAGIC.length + SALT_LEN)
        const iv = kopf.subarray(MAGIC.length + SALT_LEN, KOPF_LEN)
        decipher = crypto.createDecipheriv('aes-256-gcm', schluessel(passwort, salt), iv, { authTagLength: TAG_LEN })
        chunk = kopf.subarray(KOPF_LEN)
        kopf = null
        if (!chunk.length) return
      }
      puffer = puffer.length ? Buffer.concat([puffer, chunk]) : chunk
      if (puffer.length > TAG_LEN) {
        const daten = puffer.subarray(0, puffer.length - TAG_LEN)
        puffer = Buffer.from(puffer.subarray(puffer.length - TAG_LEN))
        const klar = decipher.update(daten)
        if (klar && klar.length) {
          if (!aus.write(klar)) {
            roh.pause()
            aus.once('drain', () => { if (!erledigt) roh.resume() })
          }
        }
      }
    } catch (e) {
      scheitern(new Error(FEHLER_PRUEFUNG))
    }
  })
  roh.on('end', () => {
    if (erledigt) return
    try {
      if (!decipher) {
        scheitern(new Error(FEHLER_FORMAT))
        return
      }
      if (puffer.length !== TAG_LEN) {
        scheitern(new Error('Die Sicherungsdatei ist unvollständig.'))
        return
      }
      decipher.setAuthTag(puffer)
      const rest = decipher.final()
      if (rest && rest.length) aus.write(rest)
      erledigt = true
      aus.end()
    } catch (e) {
      scheitern(new Error(FEHLER_PRUEFUNG))
    }
  })
  return aus
}

// Hilfsfunktion fuer Tests und kleine Dateien: ganzen Klartext als Buffer holen.
function entschluesselnInPuffer (datei, passwort) {
  return new Promise((resolve, reject) => {
    const teile = []
    const strom = entschluesseln(datei, passwort)
    strom.on('data', d => teile.push(d))
    strom.on('error', reject)
    strom.on('end', () => resolve(Buffer.concat(teile)))
  })
}

module.exports = {
  verschluesseln,
  entschluesseln,
  entschluesselnInPuffer,
  pruefe,
  MAGIC,
  __intern: { schluessel, SCRYPT_OPTIONEN }
}
