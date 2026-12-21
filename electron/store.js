'use strict'

const path = require('path')
const fs = require('fs')

let baseDir = null
let filePath = path.join(__dirname, '..', 'config.json')

/*
 * Zugangsdaten auf der Platte verschluesseln (DPAPI ueber Electron
 * safeStorage). Im Speicher und in read() stehen sie immer im Klartext -
 * alle Aufrufer bleiben unveraendert. Auf der Platte tragen verschluesselte
 * Werte das Praefix "dpapi:v1:" gefolgt von Base64.
 *
 * kryptoOverride:
 *   undefined = automatisch Electron safeStorage benutzen
 *   null      = aus (Tests / reines Node)
 *   Objekt    = Fake-Krypto fuer Unit-Tests
 */
const KRYPTO_PRAEFIX = 'dpapi:v1:'
let kryptoOverride
let kryptoFehlerGemeldet = false
/*
 * Pfad -> Original-Ciphertext fuer Geheimnisse, die nicht entschluesselt
 * werden konnten (anderer Benutzer/PC oder kein Krypto). Beim Schreiben
 * bleiben diese Werte erhalten, solange der Cache-Wert unveraendert ''
 * ist - sonst wuerde jeder Panel-Schreibvorgang sie endgueltig loeschen.
 */
let originalCipher = Object.create(null)
const gehaertetePfade = new Set()
let berechtigungenWarnungGemeldet = false

function holeKrypto () {
  if (kryptoOverride !== undefined) {
    const k = kryptoOverride
    if (!k || typeof k !== 'object') return null
    if (typeof k.encryptString !== 'function' || typeof k.decryptString !== 'function') return null
    let verfuegbar = true
    if (typeof k.isEncryptionAvailable === 'function') verfuegbar = k.isEncryptionAvailable()
    else if (typeof k.available === 'function') verfuegbar = k.available()
    else if (k.available !== undefined) verfuegbar = !!k.available
    return verfuegbar ? k : null
  }
  try {
    const electron = require('electron')
    const s = electron && electron.safeStorage
    if (!s) return null
    const verfuegbar = typeof s.isEncryptionAvailable === 'function'
      ? s.isEncryptionAvailable()
      : !!s.available
    if (verfuegbar && typeof s.encryptString === 'function' && typeof s.decryptString === 'function') return s
  } catch (_) {}
  return null
}

function setzeKrypto (krypto) {
  kryptoOverride = krypto === undefined ? undefined : krypto
  kryptoFehlerGemeldet = false
}

function istGeheimSchluessel (schluessel, eltern) {
  return schluessel === 'password' || (schluessel === 'url' && eltern === 'webhook')
}

// Krypto erst holen, wenn wirklich ein Geheimnis auftaucht - so wird in
// reinen Node-Tests ohne Geheimnisse gar nicht erst Electron geladen.
function kryptoAbfrager () {
  let geprueft = false
  let krypto = null
  return () => {
    if (!geprueft) {
      geprueft = true
      krypto = holeKrypto()
    }
    return krypto
  }
}

function verschluesselnWert (wert, hole) {
  if (typeof wert !== 'string' || wert === '') return wert
  if (wert.startsWith(KRYPTO_PRAEFIX)) return wert
  const krypto = hole()
  if (!krypto) return wert
  try {
    const enc = krypto.encryptString(wert)
    const buf = Buffer.isBuffer(enc)
      ? enc
      : Buffer.from(enc instanceof Uint8Array ? enc : String(enc), 'utf8')
    return KRYPTO_PRAEFIX + buf.toString('base64')
  } catch (e) {
    console.error('[store] Zugangsdaten konnten nicht verschlüsselt werden:', e && e.message ? e.message : String(e))
    return wert
  }
}

function meldeEntschluesselungFehler () {
  if (kryptoFehlerGemeldet) return
  kryptoFehlerGemeldet = true
  // Bewusst ohne den Wert - niemals ein Geheimnis protokollieren.
  console.error('[store] Verschlüsselte Zugangsdaten konnten nicht entschlüsselt werden (anderer Benutzer oder PC).')
}

function entschluesselnWert (wert, hole) {
  if (typeof wert !== 'string' || !wert.startsWith(KRYPTO_PRAEFIX)) {
    return { wert, fehlgeschlagen: false }
  }
  const krypto = hole()
  if (!krypto) {
    meldeEntschluesselungFehler()
    return { wert: '', fehlgeschlagen: true }
  }
  try {
    const buf = Buffer.from(wert.slice(KRYPTO_PRAEFIX.length), 'base64')
    const klar = krypto.decryptString(buf)
    if (Buffer.isBuffer(klar)) return { wert: klar.toString('utf8'), fehlgeschlagen: false }
    if (klar === undefined || klar === null) throw new Error('leer')
    return { wert: String(klar), fehlgeschlagen: false }
  } catch (_) {
    meldeEntschluesselungFehler()
    return { wert: '', fehlgeschlagen: true }
  }
}

function verschluesselnWertMitErhalt (wert, pfad, hole) {
  if (wert === '' && Object.prototype.hasOwnProperty.call(originalCipher, pfad)) {
    return originalCipher[pfad]
  }
  return verschluesselnWert(wert, hole)
}

/*
 * Fuer die Platte: Kopie der Konfiguration mit verschluesselten Geheimnissen.
 * Die Konfiguration im Speicher (cache) bleibt dabei unveraendert.
 * Nicht entschluesselbare Original-Ciphertexte bleiben an ihrem Pfad erhalten.
 */
function verschluesselnFuerPlatte (config) {
  const hole = kryptoAbfrager()
  const lauf = (wert, eltern, pfad) => {
    if (Array.isArray(wert)) {
      return wert.map((x, i) => {
        const kindPfad = `${pfad}[${i}]`
        if (typeof x === 'string') {
          return eltern === 'password' ? verschluesselnWertMitErhalt(x, kindPfad, hole) : x
        }
        return lauf(x, eltern, kindPfad)
      })
    }
    if (wert && typeof wert === 'object') {
      const out = {}
      for (const k of Object.keys(wert)) {
        const v = wert[k]
        const kindPfad = pfad ? `${pfad}.${k}` : k
        if (v && typeof v === 'object') out[k] = lauf(v, k, kindPfad)
        else if (typeof v === 'string' && istGeheimSchluessel(k, eltern)) {
          out[k] = verschluesselnWertMitErhalt(v, kindPfad, hole)
        } else out[k] = v
      }
      return out
    }
    return wert
  }
  return lauf(config, '', '')
}

// Beim Lesen von der Platte: verschluesselte Werte entschluesseln.
function entschluesselnVonPlatte (config, merker = originalCipher) {
  const hole = kryptoAbfrager()
  const lauf = (wert, eltern, pfad) => {
    if (Array.isArray(wert)) {
      return wert.map((x, i) => {
        const kindPfad = `${pfad}[${i}]`
        if (typeof x === 'string') {
          if (eltern === 'password') {
            const r = entschluesselnWert(x, hole)
            if (r.fehlgeschlagen) merker[kindPfad] = x
            else delete merker[kindPfad]
            return r.wert
          }
          return x
        }
        return lauf(x, eltern, kindPfad)
      })
    }
    if (wert && typeof wert === 'object') {
      const out = {}
      for (const k of Object.keys(wert)) {
        const v = wert[k]
        const kindPfad = pfad ? `${pfad}.${k}` : k
        if (v && typeof v === 'object') out[k] = lauf(v, k, kindPfad)
        else if (typeof v === 'string' && istGeheimSchluessel(k, eltern)) {
          const r = entschluesselnWert(v, hole)
          if (r.fehlgeschlagen) merker[kindPfad] = v
          else delete merker[kindPfad]
          out[k] = r.wert
        } else out[k] = v
      }
      return out
    }
    return wert
  }
  return lauf(config, '', '')
}

/*
 * Uebergebenes Patch-Geheimnis hebt die Merkung eines unlesbaren
 * Original-Ciphertexts nur auf, wenn der Patch-Wert wirklich vom aktuellen
 * Cache-Wert abweicht. Ein vollstaendiges settings.save(cfg) mit unveraenderten
 * Leerwerten (Cache '') darf den gemerkten Ciphertext also nicht loeschen.
 */
function entferneGeaenderteGeheimnisse (patch, current) {
  const lauf = (pWert, cWert, eltern, pfad) => {
    if (Array.isArray(pWert)) {
      pWert.forEach((x, i) => {
        const kindPfad = `${pfad}[${i}]`
        const c = Array.isArray(cWert) ? cWert[i] : undefined
        if (typeof x === 'string') {
          if (eltern === 'password' && x !== c) delete originalCipher[kindPfad]
        } else if (x && typeof x === 'object') {
          lauf(x, c, eltern, kindPfad)
        } else if (eltern === 'password' && x !== c) {
          delete originalCipher[kindPfad]
        }
      })
      return
    }
    if (!pWert || typeof pWert !== 'object') return
    for (const k of Object.keys(pWert)) {
      const pv = pWert[k]
      const cv = cWert && typeof cWert === 'object' ? cWert[k] : undefined
      const kindPfad = pfad ? `${pfad}.${k}` : k
      if (pv && typeof pv === 'object') {
        lauf(pv, cv, k, kindPfad)
      } else if (istGeheimSchluessel(k, eltern) && pv !== undefined && pv !== cv) {
        delete originalCipher[kindPfad]
      }
    }
  }
  lauf(patch, current, '', '')
}

/*
 * Import-Helfer: entschluesselt dpapi:v1:-Werte rekursiv. Schlaegt das fehl
 * oder fehlt Krypto, wird ein Fehler geworfen (Import wird abgebrochen).
 */
function entschluessleImport (inhalt) {
  if (inhalt === null || typeof inhalt !== 'object') return inhalt
  const hole = kryptoAbfrager()
  const fehlerText = 'Die Datei enthält verschlüsselte Zugangsdaten eines anderen Benutzers/PCs und kann nicht importiert werden.'
  const entschluesselnStrikt = wert => {
    const krypto = hole()
    if (!krypto) throw new Error(fehlerText)
    try {
      const buf = Buffer.from(wert.slice(KRYPTO_PRAEFIX.length), 'base64')
      const klar = krypto.decryptString(buf)
      if (Buffer.isBuffer(klar)) return klar.toString('utf8')
      if (klar === undefined || klar === null) throw new Error('leer')
      return String(klar)
    } catch (_) {
      throw new Error(fehlerText)
    }
  }
  const lauf = (wert, eltern, pfad) => {
    if (Array.isArray(wert)) {
      return wert.map((x, i) => {
        const kindPfad = `${pfad}[${i}]`
        if (typeof x === 'string') {
          if (eltern === 'password' && x.startsWith(KRYPTO_PRAEFIX)) return entschluesselnStrikt(x)
          return x
        }
        return x && typeof x === 'object' ? lauf(x, eltern, kindPfad) : x
      })
    }
    if (!wert || typeof wert !== 'object') return wert
    const out = {}
    for (const k of Object.keys(wert)) {
      const v = wert[k]
      const kindPfad = pfad ? `${pfad}.${k}` : k
      if (v && typeof v === 'object') {
        out[k] = lauf(v, k, kindPfad)
      } else if (typeof v === 'string' && istGeheimSchluessel(k, eltern) && v.startsWith(KRYPTO_PRAEFIX)) {
        out[k] = entschluesselnStrikt(v)
      } else out[k] = v
    }
    return out
  }
  return lauf(inhalt, '', '')
}

// Anzahl der noch im Klartext stehenden Geheimnisse in einer Konfiguration.
function zaehleKlartextGeheimnisse (config) {
  let n = 0
  const lauf = (wert, eltern) => {
    if (Array.isArray(wert)) {
      for (const x of wert) {
        if (typeof x === 'string') {
          if (eltern === 'password' && x && !x.startsWith(KRYPTO_PRAEFIX)) n++
        } else {
          lauf(x, eltern)
        }
      }
      return
    }
    if (!wert || typeof wert !== 'object') return
    for (const k of Object.keys(wert)) {
      const v = wert[k]
      if (v && typeof v === 'object') lauf(v, k)
      else if (typeof v === 'string' && istGeheimSchluessel(k, eltern) && v && !v.startsWith(KRYPTO_PRAEFIX)) n++
    }
  }
  lauf(config, '')
  return n
}

/*
 * Kopie ohne Geheimnisse fuer den Konfigurations-Export: Passwort-Felder
 * und webhook.url werden geleert, dazu der Hinweis geheimnisseEntfernt.
 * Das Original bleibt unberuehrt.
 */
function redigiereGeheimnisse (config) {
  const kopie = JSON.parse(JSON.stringify(config || {}))
  const lauf = (wert, eltern) => {
    if (Array.isArray(wert)) {
      for (let i = 0; i < wert.length; i++) {
        const v = wert[i]
        if (typeof v === 'string' && eltern === 'password') wert[i] = ''
        else if (v && typeof v === 'object') lauf(v, eltern)
      }
      return
    }
    if (!wert || typeof wert !== 'object') return
    for (const k of Object.keys(wert)) {
      const v = wert[k]
      if (istGeheimSchluessel(k, eltern)) wert[k] = ''
      else if (v && typeof v === 'object') lauf(v, k)
    }
  }
  lauf(kopie, '')
  kopie.geheimnisseEntfernt = true
  return kopie
}

const defaults = {
  mysql: {
    host: '127.0.0.1',
    port: 3306,
    user: 'root',
    password: '',
    authDb: 'ac_auth',
    charDb: 'ac_characters',
    worldDb: 'ac_world'
  },
  server: {
    // Pfade zu den AzerothCore-Binaries
    authExe: 'C:/AzerothCore/bin/authserver/authserver.exe',
    worldExe: 'C:/AzerothCore/bin/worldserver/worldserver.exe',
    // Verzeichnisse mit worldserver.conf / authserver.conf
    authConfDir: 'C:/AzerothCore/bin/authserver',
    worldConfDir: 'C:/AzerothCore/bin/worldserver',
    autoStartAuth: false,
    autoStartWorld: false,
    // Endet ein Server von allein, ihn wieder anwerfen? (max. 3 Versuche)
    autoRestart: false,
    // Arbeitsverzeichnis der Serverprozesse. Bei Repacks weicht das vom
    // Config-Ordner ab (die EXE muss aus der Serverwurzel starten).
    workDir: '',
    rootDir: '',
    // Vom Nutzer gewaehlte Bot-Konfiguration (z. B. playerbots.conf)
    botFile: '',
    // Datenbank: entweder als Windows-Dienst oder direkt die mysqld.exe starten
    mysqlServer: {
      exe: '',
      serviceName: '',
      dataDir: '',
      extraArgs: ''
    }
  },
  /*
   * Nachts-Wartung: einmal am Tag das Server-Update automatisch laufen
   * lassen (Sicherung, Quellen, Build, Datenbank). Der Timer lebt im
   * Panel - laeuft das Programm nicht, findet keine Wartung statt.
   */
  maintenance: {
    enabled: false,
    stunde: 3,
    minute: 0,
    // Wartung nur anstoßen, wenn kein Spieler online ist (Nachts-Wartung
    // soll Freunde nicht rauswerfen). Abgelaufene Versuche laufen trotzdem.
    nurBeiLeer: false,
    warteMinuten: 15,
    warteVersuche: 8,
    // Bot-Konto-Präfixe: Konten mit diesen Namensanfängen (plus dem
    // SOAP-Konto) zählen NICHT als Spieler - sonst würde der Schutz auf
    // einem Server mit Playerbots nie zuschlagen.
    botKontoPraefixe: 'rndbot, ahbot, playerbots',
    // Täglicher Weltserver-Neustart (Speicherhygiene bei Dauerbetrieb)
    restartAktiv: false,
    restartStunde: 6,
    restartMinute: 0,
    // Vorwarnzeit in Sekunden, die der Core selbst im Spiel ansagt
    restartVorwarnSek: 60,
    // Abgelaufene Bans taeglich automatisch entfernen (nur melden oder loeschen)
    banCleanup: false,
    banCleanupStunde: 5,
    banCleanupMinute: 0,
    banCleanupNurMelden: false,
    letzteBanReinigung: null,
    // Nach der Datenbank-Wartung zusaetzlich CHECK TABLE laufen lassen
    dbCheck: false,
    letzteDbPruefung: null,
    // Geplante Ansagen im Spiel (wiederkehrend nach Tag/Uhrzeit)
    ansagen: []
  },
  /*
   * Dienst-Waechter: Ein laufender Dienst, dessen Port nicht mehr offen ist,
   * haengt - ohne dass der Prozess endet. Der Waechter prueft das im
   * Hintergrund und kann den Dienst optional neu starten.
   */
  watchdog: {
    enabled: true,
    autoRestart: false
  },
  /*
   * Discord-Webhook: optional. Ist eine URL gesetzt, wird jede
   * Desktop-Benachrichtigung zusätzlich in den Kanal gepostet - praktisch,
   * wenn Freunde im Server sitzen und wissen wollen, was los ist.
   */
  webhook: {
    url: '',
    aktiv: true
  },
  /*
   * Serverprofile: benannte Kopien von server/mysql/soap, um zwischen
   * Installationen (etwa Repack und Quell-Build) umschalten zu koennen.
   */
  profile: {
    aktiv: '',
    liste: []
  },
  /*
   * Zuletzt benutzte Assistenten-Optionen: Zielordner, Realm-Name,
   * Playerbots usw. werden beim nächsten Aufruf vorausgefüllt.
   */
  setup: {
    zuletzt: {}
  },
  /*
   * SOAP. Der Port ist 7878 und nicht 8080: 7878 ist der Wert, den der
   * Core selbst als Vorgabe in die worldserver.conf schreibt
   * ("Default: 7878"). Das Panel war vorher auf 8080 eingestellt - da
   * lauschte nichts, und die Fehlermeldung lautete "ECONNREFUSED
   * 127.0.0.1:8080", obwohl der Server auf 7878 lauschen wuerde, sobald
   * SOAP.Enabled = 1 gesetzt ist.
   */
  soap: {
    enabled: false,
    host: '127.0.0.1',
    port: 7878,
    user: 'GMNAME',
    password: 'GMPASS'
  },
  panel: {
    theme: 'dark',
    // Sprache der Panel-Oberflaeche: 'de' oder 'en'
    language: 'de',
    // Mit Windows starten (nur im gepackten Programm wirksam)
    autostart: false,
    // Fenster unsichtbar in den Tray legen, wenn das X gedrückt wird.
    // Sinnvoll, weil die Nachts-Wartung ein offenes Panel braucht.
    inTray: false,
    // Desktop-Benachrichtigungen (Update fertig, Server-Crash, Backup)
    meldungen: true
  },
  backup: {
    // Leer lassen: dann sichert das Panel neben den Server (<Wurzel>\backups)
    dir: '',
    // Automatische Sicherung. intervalHours = 0 schaltet sie ab.
    auto: {
      enabled: false,
      // 0 = aus. Sonst aller X Stunden.
      intervalHours: 6,
      // Wie viele Sicherungen (Zeitpunkte) aufheben, bevor die aelteste
      // geloescht wird. Ohne diese Grenze fuellt jede Sicherung von ueber
      // 300 MB die Platte irgendwann.
      keep: 10,
      // Komprimieren. Eine Welt-Datenbank schrumpft dadurch auf etwa ein
      // Zehntel - ohne externes Programm, ueber das eingebaute zlib.
      compress: true
    },
    // Monatslicher Wiederherstellungstest: 1. des Monats, 04:00
    verify: false,
    /*
     * Zweites Sicherungsziel (andere Platte/NAS). Nach jeder Sicherung wird
     * dorthin kopiert; keep begrenzt die Zahl der Gruppen am Ziel.
     */
    mirror: {
      dir: '',
      keep: 5
    },
    // Verschluesselte Sicherungen (AES-256-GCM, Passwort per DPAPI geschuetzt)
    encrypt: {
      enabled: false,
      password: ''
    }
  },
  // Zuletzt gesendete geplante Ansagen: { [id]: 'YYYY-MM-DD' }
  ansagenGesendet: {},
  // Interne Support-Notizen zu Konten/Charakteren (neueste zuerst, max 1000)
  supportNotes: []
}

let cache = null
let watcher = null
let eigeneSchreibvorgaenge = 0

function deepMerge (target, source) {
  const out = { ...target }
  for (const key of Object.keys(source || {})) {
    const sv = source[key]
    const tv = out[key]
    // "null" in der Datei darf ein Standardobjekt nicht ersetzen: sonst
    // stehen z. B. mysql oder soap als null im Speicher, und jeder Zugriff
    // auf cfg.mysql.port endet mit "Cannot read properties of null".
    if (sv === null && tv && typeof tv === 'object' && !Array.isArray(tv)) continue
    if (sv && typeof sv === 'object' && !Array.isArray(sv)) {
      out[key] = deepMerge(tv && typeof tv === 'object' ? tv : {}, sv)
    } else if (sv !== undefined) {
      out[key] = sv
    }
  }
  return out
}

function read () {
  if (cache) return cache
  originalCipher = Object.create(null)
  let onDisk = {}
  try {
    if (fs.existsSync(filePath)) {
      const roh = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      onDisk = entschluesselnVonPlatte(roh)
    }
  } catch (e) {
    console.error('[store] config unlesbar:', e.message)
  }
  cache = deepMerge(defaults, onDisk)
  return cache
}

function schreibeDatei () {
  if (!baseDir) baseDir = path.dirname(filePath)
  // Eigene Schreibvorgaenge kurz markieren, damit der Dateiwatcher sie
  // nicht als "externer Aenderung" zurueckmeldet.
  eigeneSchreibvorgaenge = Date.now()
  try {
    const fuerPlatte = verschluesselnFuerPlatte(cache)
    fs.writeFileSync(filePath, JSON.stringify(fuerPlatte, null, 2), 'utf8')
    haerteBerechtigungen(filePath)
  } catch (e) {
    console.error('[store] config schreiben fehlgeschlagen:', e.message)
  }
}

function write (patch) {
  const current = read()
  const p = patch || {}
  // Geaenderte Geheimnisse (im Vergleich zum aktuellen Cache) vor dem Merge
  // erkennen: unveraenderte Leerwerte aus einem vollstaendigen cfg-Objekt
  // duerfen den gemerkten Original-Ciphertext nicht loeschen.
  entferneGeaenderteGeheimnisse(p, current)
  cache = deepMerge(current, p)
  /*
   * Laufzeit-Maps wie sitzungenAktiv sind keine Einstellungsabschnitte:
   * deepMerge wuerde beendete Eintraege mit dem alten Objekt verschmelzen,
   * sodass sie nie verschwinden. Solche Felder werden komplett ersetzt.
   */
  const laufzeitMaps = ['sitzungenAktiv', 'ansagenGesendet']
  for (const feld of laufzeitMaps) {
    if (p && typeof p === 'object' && !Array.isArray(p) &&
        Object.prototype.hasOwnProperty.call(p, feld)) {
      const wert = p[feld]
      cache[feld] = wert && typeof wert === 'object'
        ? JSON.parse(JSON.stringify(wert))
        : {}
    }
  }
  schreibeDatei()
  return cache
}

/*
 * Bestehende Klartext-Geheimnisse in der Konfigurationsdatei verschluesseln.
 * Wird einmal beim Start nach initAuto() aufgerufen - nicht bei jedem Lesen.
 *
 * Gezaehlt wird die ROHE Datei auf der Platte, nicht der bereits
 * entschluesselte Cache: sonst waere jedes Passwort wieder "Klartext" und
 * die Datei wuerde bei jedem Start neu geschrieben.
 */
function migrateSecrets () {
  const krypto = holeKrypto()
  if (!krypto) return { ok: false, verschluesselt: 0 }
  let roh
  try {
    if (!fs.existsSync(filePath)) return { ok: true, verschluesselt: 0 }
    roh = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (_) {
    return { ok: false, verschluesselt: 0 }
  }
  const anzahl = zaehleKlartextGeheimnisse(roh)
  if (anzahl === 0) return { ok: true, verschluesselt: 0 }
  // Cache aus der Datei laden (falls noch nicht geschehen), dann verschluesselt schreiben.
  read()
  schreibeDatei()
  return { ok: true, verschluesselt: anzahl }
}

/*
 * Die config.json enthaelt Passwörter im Klartext. Standardmaessig darf auf
 * Windows jeder lokale Administrator und - je nach Ordner - "Benutzer" die
 * Datei lesen. Diese Funktion zieht die Berechtigungen auf den aktuellen
 * Nutzer zurueck. Misslingt das (icacls fehlt, ungewöhnliches Laufwerk),
 * bleibt es beim bisherigen Zustand - sicherer werden statt abbrechen.
 *
 * Pro Pfad nur einmal erfolgreich ausfuehren (nicht bei jedem write);
 * init()/Pfadwechsel leert die Merkliste.
 */
function normPfadSchluessel (p) {
  const r = path.resolve(String(p || ''))
  return process.platform === 'win32' ? r.toLowerCase() : r
}

function haerteBerechtigungen (zielPfad = filePath) {
  if (process.platform !== 'win32' || !zielPfad) return false
  const pfad = path.resolve(String(zielPfad))
  const schluessel = normPfadSchluessel(pfad)
  if (gehaertetePfade.has(schluessel)) return true
  const { execFileSync } = require('child_process')
  const nutzer = process.env.USERDOMAIN && process.env.USERNAME
    ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
    : process.env.USERNAME
  try {
    execFileSync('icacls', [pfad, '/inheritance:r', `/grant:r`, `${nutzer}:F`], {
      windowsHide: true,
      timeout: 10000,
      stdio: 'ignore'
    })
    gehaertetePfade.add(schluessel)
    return true
  } catch (e) {
    if (!berechtigungenWarnungGemeldet) {
      berechtigungenWarnungGemeldet = true // nur einmal meckern
      console.error('[store] Berechtigungen konnten nicht gehärtet werden:', e.message)
    }
    return false
  }
}

// Cache verwerfen, damit die naechste read() die Datei erneut einliest.
function reload () {
  cache = null
  originalCipher = Object.create(null)
  return read()
}

// Die Datei im Auge behalten und melden, wenn sie von aussen geaendert
// wurde. Dadurch wirken Handaenderungen ohne Neustart.
function watch (onChange) {
  if (watcher) return watcher
  if (!filePath) return null
  let timer = null

  const ausloesen = () => {
    // Nicht auf eigene Schreibvorgaenge reagieren
    if (Date.now() - eigeneSchreibvorgaenge < 800) return
    clearTimeout(timer)
    timer = setTimeout(async () => {
      try {
        reload()
        if (typeof onChange === 'function') onChange(read())
      } catch (e) {
        console.error('[store] config neu lesen fehlgeschlagen:', e.message)
      }
    }, 250)
  }

  try {
    watcher = fs.watch(filePath, { persistent: false }, ausloesen)
    // Manche Editoren ersetzen die Datei statt sie zu beschreiben - dann
    // feuert der Watcher auf der Datei nicht mehr. Das Verzeichnis mit
    // beobachten und den Pfad gegenpruefen.
    watcher.on('error', () => {})
  } catch (e) {
    console.error('[store] config nicht beobachtbar:', e.message)
    watcher = null
  }
  return watcher
}

function unwatch () {
  if (watcher) {
    try { watcher.close() } catch (_) {}
    watcher = null
  }
}

function filePathOf () {
  return filePath
}

function init (userDataDir) {
  /*
   * (Neu-)Initialisieren: alten Cache, gemerkte Ciphertexte und eine alte
   * Dateiueberwachung verwerfen, sonst bliebe bei einem Pfadwechsel der
   * Stand des vorherigen Pfads im Speicher haengen und die neue Datei wuerde
   * ignoriert.
   */
  cache = null
  originalCipher = Object.create(null)
  gehaertetePfade.clear()
  berechtigungenWarnungGemeldet = false
  if (watcher) {
    try { watcher.close() } catch (_) {}
    watcher = null
  }
  baseDir = userDataDir
  filePath = path.join(userDataDir, 'config.json')
  if (!fs.existsSync(filePath)) {
    // Defaults sofort persistieren, damit die Datei als Vorlage sichtbar ist
    try {
      fs.mkdirSync(userDataDir, { recursive: true })
      fs.writeFileSync(filePath, JSON.stringify(verschluesselnFuerPlatte(defaults), null, 2), 'utf8')
      cache = deepMerge({}, defaults)
    } catch (e) {
      console.error('[store] Defaults nicht schreibbar:', e.message)
    }
  }
}

/* ============================================================
   config.json neben der EXE
   ============================================================ */

/*
 * Wo liegt die Datei, die der Nutzer gestartet hat?
 *
 * Die portable EXE ist ein selbstentpackendes Archiv: sie kopiert sich beim
 * Start nach %TEMP% und startet die Anwendung von dort. process.execPath
 * zeigt in diesem Fall auf die Kopie - die Konfiguration landete also neben
 * einer Datei, die es nach dem Beenden nicht mehr gibt.
 *
 * electron-builder setzt deshalb PORTABLE_EXECUTABLE_DIR auf das Verzeichnis
 * der gestarteten EXE. Das ist die gesuchte Stelle. Im Entwicklungsbetrieb
 * gibt es die Variable nicht, dann gilt der Ordner von execPath.
 */
function ordnerDerStartdatei () {
  const ausPortabl = process.env.PORTABLE_EXECUTABLE_DIR
  if (ausPortabl && fs.existsSync(ausPortabl)) return ausPortabl
  return path.dirname(process.execPath)
}

/*
 * Kann in dieses Verzeichnis geschrieben werden? Der Desktop ist manchmal
 * gesperrt (OneDrive-Platzhalter, Fremdlaufwerk, eingeschraenkte Rechte).
 * Lieber eine Probe schreiben als spaeter festzustellen, dass sich die
 * Einstellungen nicht speichern lassen.
 */
function schreibbar (dir) {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const probe = path.join(dir, '.schreibtest-' + process.pid)
    fs.writeFileSync(probe, 'x')
    fs.unlinkSync(probe)
    return true
  } catch (_) {
    return false
  }
}

/*
 * Startet die Konfiguration "neben der EXE".
 *
 * Wird nur vom Programm selbst benutzt. Die Pruefskripte rufen weiter
 * init() mit einem eigenen Verzeichnis auf - sonst wuerde jedes davon in
 * den Projektordner schreiben.
 *
 * Reihenfolge:
 *   1. Neben der EXE, wenn dort geschrieben werden kann.
 *   2. Sonst der bisherige Ort unter %APPDATA%. Lieber am falschen Ort
 *      speichern als gar nicht.
 *   3. Liegt am alten Ort noch eine Konfiguration und neben der EXE keine,
 *      wird sie uebernommen. Sonst startet das Programm nach dem Umstieg
 *      unkonfiguriert und der Nutzer verliert Datenbankkennwort, Pfade und
 *      Zeiteinstellungen, ohne es zu merken.
 */
function initAuto ({ altesVerzeichnis = null, app = null } = {}) {
  const nebenDerExe = ordnerDerStartdatei()

  // Entwicklungsbetrieb: dort liegt keine echte EXE des Nutzers, sondern
  // electron.exe aus node_modules. Dort eine config.json abzulegen waere
  // irrefuehrend - der Entwicklungsbetrieb bleibt beim alten Ort.
  if (app && !app.isPackaged) {
    const ziel = altesVerzeichnis || nebenDerExe
    init(ziel)
    return { pfad: filePathOf(), ordner: ziel, nebenDerExe: false, grund: 'Entwicklungsbetrieb' }
  }

  const ziel = schreibbar(nebenDerExe) ? nebenDerExe : altesVerzeichnis

  if (!ziel) {
    init(nebenDerExe)
    return { pfad: filePathOf(), ordner: nebenDerExe, nebenDerExe: true, grund: 'kein Ausweichordner bekannt' }
  }

  // Uebernahme aus dem bisherigen Ort
  let uebernommen = null
  if (ziel !== altesVerzeichnis && altesVerzeichnis) {
    const alt = path.join(altesVerzeichnis, 'config.json')
    const neu = path.join(ziel, 'config.json')
    if (!fs.existsSync(neu) && fs.existsSync(alt)) {
      try {
        fs.copyFileSync(alt, neu)
        uebernommen = alt
      } catch (e) {
        console.error('[store] Konfiguration nicht uebernommen:', e.message)
      }
    }
  }

  init(ziel)
  return {
    pfad: filePathOf(),
    ordner: ziel,
    nebenDerExe: ziel === nebenDerExe,
    grund: ziel === nebenDerExe ? 'neben der EXE' : 'neben der EXE nicht schreibbar',
    uebernommen
  }
}

module.exports = {
  init,
  initAuto,
  read,
  write,
  reload,
  watch,
  unwatch,
  filePathOf,
  defaults,
  migrateSecrets,
  redigiereGeheimnisse,
  entschluessleImport,
  haerteZielBerechtigungen: haerteBerechtigungen,
  __intern: { setzeKrypto, verschluesselnFuerPlatte, entschluesselnVonPlatte, zaehleKlartextGeheimnisse }
}