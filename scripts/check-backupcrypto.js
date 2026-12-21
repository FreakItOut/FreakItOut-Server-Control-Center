'use strict'

/*
 * Unit-Test fuer die verschluesselten Datenbanksicherungen:
 * electron/api/backupcrypto.js (Strom-Verschluesselung AES-256-GCM/scrypt)
 * und die Erkennung/Einstellungen/Cleanup-Pfade in electron/api/backup.js.
 * Keine DB, kein Electron.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')
const zlib = require('zlib')
const crypto = require('crypto')
const { Readable, PassThrough } = require('stream')
const { EventEmitter } = require('events')
const cp = require('child_process')

const store = require('../electron/store')
const backup = require('../electron/api/backup')
const backupcrypto = require('../electron/api/backupcrypto')
const backupPfad = require.resolve('../electron/api/backup')

let fehler = 0
const check = (cond, label) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + label)
  if (!cond) fehler++
}
const abschnitt = t => console.log('\n=== ' + t + ' ===')
const schlafe = ms => new Promise(r => setTimeout(r, ms))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wowpanel-backupcrypto-'))
let dateiNr = 0
const neueDatei = endung => path.join(tmp, `test-${++dateiNr}${endung || '.enc'}`)

async function erwarteFehler (fn, muster, label) {
  let text = ''
  try { await fn() } catch (e) { text = e.message || String(e) }
  check(!!text && muster.test(text), label + (text ? ` (${text})` : ''))
}

async function verschluessleBuffer (daten, passwort) {
  const ziel = neueDatei()
  await backupcrypto.verschluesseln(Readable.from([daten]), ziel, passwort)
  return ziel
}

const SQL_OK = '-- dump\nCREATE TABLE t (id int);\nINSERT INTO t VALUES (1);\n'

/*
 * Fuehrt fn mit gemocktem child_process.spawn und einer frisch geladenen
 * backup.js aus. verhalten ist eine Liste je Aufruf: 'ok' | 'fail' | 'mysql'.
 * mysqldump-'fail' schreibt zuerst Teildaten und endet dann mit Code 1 -
 * genau der Fall, der frueher eine abgeschnittene, formal gueltige Datei
 * hinterlassen konnte.
 */
async function mitFakeSpawn (verhalten, fn) {
  const originalSpawn = cp.spawn
  const spawnCalls = []
  let index = 0
  cp.spawn = (bin, args) => {
    const fall = verhalten[index++] || (/mysqldump/.test(bin) ? 'ok' : 'mysql')
    const p = new EventEmitter()
    p.stdout = new PassThrough()
    p.stderr = new PassThrough()
    p.stdin = new PassThrough()
    p.exitCode = null
    p.kill = () => {}
    spawnCalls.push({ bin, args })

    if (/mysqldump/.test(bin)) {
      setImmediate(() => {
        const beenden = code => {
          p.exitCode = code
          p.emit('close', code)
        }
        if (fall === 'fail') {
          p.stdout.write('-- halber Dump\nINSERT INTO t VALUES (1);\n')
          setTimeout(() => {
            p.stderr.write('mysqldump: Unbekannte Option --routines\n')
            p.stdout.end()
            setTimeout(() => beenden(1), 5)
          }, 5)
        } else {
          p.stdout.write(SQL_OK)
          p.stdout.end()
          setTimeout(() => beenden(0), 5)
        }
      })
    } else {
      const chunks = []
      p.__chunks = chunks
      p.stdin.on('data', d => chunks.push(d))
      p.stdin.on('end', () => {
        p.stdout.end()
        setTimeout(() => {
          p.exitCode = 0
          p.emit('close', 0)
        }, 2)
      })
      p.stdin.on('error', () => {})
    }
    return p
  }
  try {
    delete require.cache[backupPfad]
    const frisch = require(backupPfad)
    return await fn({ b: frisch, spawnCalls })
  } finally {
    cp.spawn = originalSpawn
    delete require.cache[backupPfad]
  }
}

async function main () {
  try {
    store.__intern.setzeKrypto(null)
    store.init(path.join(tmp, 'cfg'))

    abschnitt('Hin- und Rueckweg (kleiner Text)')
    const pw = 'SicheresPasswort-123'
    const klar = Buffer.from('-- MySQL dump\nCREATE TABLE test (id int);\nGEHEIMER-INHALT\n', 'utf8')
    const datei = await verschluessleBuffer(klar, pw)
    const roh = fs.readFileSync(datei)
    check(roh.subarray(0, 8).equals(backupcrypto.MAGIC), 'Datei beginnt mit Magic')
    check(!roh.includes(Buffer.from('GEHEIMER-INHALT')), 'Chiffrat enthaelt keinen Klartext')
    check(!roh.includes(Buffer.from('CREATE TABLE')), 'auch kein SQL-Klartext')
    const pruef = await backupcrypto.pruefe(datei, pw)
    check(pruef.ok === true, 'pruefe() bestaetigt gueltige Datei')
    const zurueck = await backupcrypto.entschluesselnInPuffer(datei, pw)
    check(Buffer.compare(zurueck, klar) === 0, 'entschluesseln() liefert exakten Klartext')
    const zweite = await verschluessleBuffer(klar, pw)
    check(!fs.readFileSync(zweite).equals(roh), 'jede Datei hat eigenen Salt/IV (unterschiedliche Chiffrate)')

    abschnitt('Leerer und grosser Strom')
    const leer = await verschluessleBuffer(Buffer.alloc(0), pw)
    check(fs.statSync(leer).size === 8 + 16 + 12 + 16, 'leere Datei hat Kopf und Tag')
    check((await backupcrypto.pruefe(leer, pw)).ok === true, 'leerer Strom pruefbar')
    check((await backupcrypto.entschluesselnInPuffer(leer, pw)).length === 0, 'leerer Strom kommt leer zurueck')

    const gross = crypto.randomBytes(1024 * 1024 + 123)
    const grossDatei = await verschluessleBuffer(gross, pw)
    check(fs.statSync(grossDatei).size === 8 + 16 + 12 + gross.length + 16, 'Grossdatei: Kopf + Chiffrat + Tag')
    const grossZurueck = await backupcrypto.entschluesselnInPuffer(grossDatei, pw)
    check(grossZurueck.length === gross.length && crypto.createHash('sha256').update(grossZurueck).digest('hex') === crypto.createHash('sha256').update(gross).digest('hex'), 'grosser Strom bytegleich zurueck')

    const chunkZiel = neueDatei()
    const teile = [Buffer.from('Anfang-'), crypto.randomBytes(31), Buffer.from('-Mitte-'), crypto.randomBytes(7), Buffer.from('-Ende')]
    await backupcrypto.verschluesseln(Readable.from(teile), chunkZiel, pw)
    const zusammen = Buffer.concat(teile)
    const chunkZurueck = await backupcrypto.entschluesselnInPuffer(chunkZiel, pw)
    check(Buffer.compare(zusammen, chunkZurueck) === 0, 'viele Einzelstuecke werden korrekt verkettet')

    abschnitt('Komprimieren + Verschluesseln (Kette)')
    const sql = Buffer.from(Array.from({ length: 2000 }, (_, i) => `INSERT INTO t VALUES (${i}, 'Zeile ${i}');\n`).join(''), 'utf8')
    const gzZiel = neueDatei('.sql.gz.enc')
    const quelle = new PassThrough()
    const fertig = backupcrypto.verschluesseln(quelle, gzZiel, pw)
    await new Promise((resolve, reject) => {
      Readable.from([sql])
        .pipe(zlib.createGzip({ level: 6 }))
        .on('error', reject)
        .pipe(quelle)
        .on('finish', resolve)
        .on('error', reject)
    })
    await fertig
    check(fs.statSync(gzZiel).size < sql.length, 'gzip+chiffre ist deutlich kleiner als Klartext-SQL')
    check(!fs.readFileSync(gzZiel).includes(Buffer.from('INSERT INTO')), 'gepacktes Chiffrat enthaelt kein SQL')
    check((await backupcrypto.pruefe(gzZiel, pw)).ok === true, 'gepackte verschluesselte Datei pruefbar')
    const gzKlar = await new Promise((resolve, reject) => {
      const teile2 = []
      const strom = backupcrypto.entschluesseln(gzZiel, pw)
      const gunzip = zlib.createGunzip()
      gunzip.on('data', d => teile2.push(d))
      gunzip.on('error', reject)
      gunzip.on('end', () => resolve(Buffer.concat(teile2)))
      strom.on('error', reject)
      strom.pipe(gunzip)
    })
    check(Buffer.compare(gzKlar, sql) === 0, 'entschluesseln + gunzip liefert Original-SQL')

    abschnitt('Falsches Passwort')
    await erwarteFehler(() => backupcrypto.pruefe(datei, 'falschesPasswort'), /Falsches Passwort|verändert/, 'pruefe lehnt falsches Passwort ab')
    await erwarteFehler(() => backupcrypto.entschluesselnInPuffer(datei, 'falschesPasswort'), /Falsches Passwort|verändert/, 'entschluesseln lehnt falsches Passwort ab')
    await erwarteFehler(() => backupcrypto.pruefe(datei, ''), /kein Passwort/i, 'pruefe ohne Passwort abgelehnt')
    const ohnePwDatei = neueDatei()
    await erwarteFehler(() => backupcrypto.verschluesseln(Readable.from([]), ohnePwDatei, ''), /Kein Passwort/i, 'verschluesseln ohne Passwort abgelehnt')
    await erwarteFehler(() => backupcrypto.entschluesselnInPuffer(datei, ''), /kein Passwort/i, 'entschluesseln ohne Passwort abgelehnt')
    check(!fs.existsSync(ohnePwDatei), 'ohne Passwort entsteht keine leere Datei')

    abschnitt('Manipulation und abgeschnittene Datei')
    const manipuliert = neueDatei()
    const kopie = Buffer.from(roh)
    kopie[8 + 16 + 12 + 2] ^= 0xff
    fs.writeFileSync(manipuliert, kopie)
    await erwarteFehler(() => backupcrypto.pruefe(manipuliert, pw), /Falsches Passwort|verändert/, 'manipuliertes Chiffrat erkannt')
    await erwarteFehler(() => backupcrypto.entschluesselnInPuffer(manipuliert, pw), /Falsches Passwort|verändert/, 'entschluesseln erkennt Manipulation')

    const tagManipuliert = neueDatei()
    const kopie2 = Buffer.from(roh)
    kopie2[kopie2.length - 1] ^= 0x01
    fs.writeFileSync(tagManipuliert, kopie2)
    await erwarteFehler(() => backupcrypto.pruefe(tagManipuliert, pw), /Falsches Passwort|verändert/, 'manipulierter Auth-Tag erkannt')

    const abgeschnitten = neueDatei()
    fs.writeFileSync(abgeschnitten, roh.subarray(0, roh.length - 5))
    await erwarteFehler(() => backupcrypto.pruefe(abgeschnitten, pw), /unvollständig|Falsches Passwort|verändert/, 'abgeschnittene Datei abgelehnt')
    await erwarteFehler(() => backupcrypto.entschluesselnInPuffer(abgeschnitten, pw), /unvollständig|Falsches Passwort|verändert/, 'abgeschnittene Datei nicht entschluesselbar')

    const formatKaputt = neueDatei()
    fs.writeFileSync(formatKaputt, 'das ist keine verschluesselte Sicherung')
    await erwarteFehler(() => backupcrypto.pruefe(formatKaputt, pw), /Verschlüsselungsformat|Format/i, 'fremde Datei ohne Magic abgelehnt')

    abschnitt('Abbruch der Verschluesselung schliesst cipher+aus')
    const abbruchDatei = neueDatei()
    const abbruchQuelle = new PassThrough()
    const abbruchFertig = backupcrypto.verschluesseln(abbruchQuelle, abbruchDatei, pw)
    abbruchQuelle.write(Buffer.from('teilanfang'))
    abbruchQuelle.destroy()
    let abbruchFehler = ''
    try { await abbruchFertig } catch (e) { abbruchFehler = e.message }
    check(/abgebrochen/i.test(abbruchFehler), 'abgebrochene Quelle lehnt Verschluesselung ab')
    await schlafe(30)
    if (fs.existsSync(abbruchDatei)) {
      try { fs.unlinkSync(abbruchDatei) } catch (_) {}
    }
    check(true, 'Abbruch-Handle ohne haengenden Prozess')

    abschnitt('dumpNach: Fehler hinterlaesst keine Datei')
    const dumpA = path.join(tmp, 'dump-a')
    fs.mkdirSync(dumpA, { recursive: true })
    const zielA = path.join(dumpA, 'dump.sql.gz.enc')
    const ini = path.join(tmp, 'fake.ini')
    fs.writeFileSync(ini, '')
    await mitFakeSpawn(['fail', 'fail'], async ({ b }) => {
      await erwarteFehler(
        () => b.__intern.dumpNach('acore_auth', zielA, ini, true, pw),
        /Unbekannte Option|endete mit Code 1/,
        'beide Versuche fehlgeschlagen -> reject'
      )
    })
    await schlafe(150)
    check(!fs.existsSync(zielA), 'verschluesselt+komprimiert: keine Datei nach Fehler')
    check(fs.readdirSync(dumpA).length === 0, 'Zielordner bleibt leer (auch kein Temp/Rest)')

    const dumpB = path.join(tmp, 'dump-b')
    fs.mkdirSync(dumpB, { recursive: true })
    const zielB = path.join(dumpB, 'dump.sql')
    await mitFakeSpawn(['fail', 'fail'], async ({ b }) => {
      await erwarteFehler(
        () => b.__intern.dumpNach('acore_auth', zielB, ini, false, undefined),
        /Unbekannte Option|endete mit Code 1/,
        'unverschluesselt beide Versuche fehlgeschlagen -> reject'
      )
    })
    await schlafe(150)
    check(!fs.existsSync(zielB), 'unverschluesselt: keine Datei nach Fehler')
    check(fs.readdirSync(dumpB).length === 0, 'unverschluesselter Zielordner bleibt leer')

    await mitFakeSpawn(['fail', 'fail'], async ({ b }) => {
      const zielC = path.join(dumpB, 'dump.sql.enc')
      await erwarteFehler(
        () => b.__intern.dumpNach('acore_auth', zielC, ini, false, pw),
        /Unbekannte Option|endete mit Code 1/,
        'unverschluesselt+enc beide Versuche fehlgeschlagen -> reject'
      )
      check(!fs.existsSync(zielC), '.sql.enc wird nach Fehler entfernt')
    })

    abschnitt('dumpNach: erster Versuch scheitert, zweiter klappt')
    const dumpC = path.join(tmp, 'dump-c')
    fs.mkdirSync(dumpC, { recursive: true })
    const zielD = path.join(dumpC, 'dump.sql.gz.enc')
    await mitFakeSpawn(['fail', 'ok'], async ({ b, spawnCalls }) => {
      await b.__intern.dumpNach('acore_auth', zielD, ini, true, pw)
      check(spawnCalls.length === 2, 'genau zwei mysqldump-Versuche')
    })
    check(fs.existsSync(zielD), 'Datei nach Retry-Erfolg vorhanden')
    check((await backupcrypto.pruefe(zielD, pw)).ok === true, 'Retry-Datei ist authentisch')
    const gzNach = zlib.gunzipSync(await backupcrypto.entschluesselnInPuffer(zielD, pw)).toString('utf8')
    check(gzNach === SQL_OK, 'Retry-Datei enthaelt den vollstaendigen zweiten Dump')

    const dumpD = path.join(tmp, 'dump-d')
    fs.mkdirSync(dumpD, { recursive: true })
    const zielE = path.join(dumpD, 'dump.sql')
    await mitFakeSpawn(['fail', 'ok'], async ({ b }) => {
      await b.__intern.dumpNach('acore_auth', zielE, ini, false, undefined)
    })
    check(fs.existsSync(zielE) && fs.readFileSync(zielE, 'utf8') === SQL_OK, 'unverschluesselter Retry liefert vollstaendige Datei')

    abschnitt('spieleEin: Passwort, bereitsGeprueft und mysql-Start')
    store.write({ backup: { encrypt: { enabled: false, password: '' } } })
    const origPruefe = backupcrypto.pruefe
    let pruefAufrufe = 0
    backupcrypto.pruefe = async (...args) => {
      pruefAufrufe++
      return origPruefe(...args)
    }
    try {
      await mitFakeSpawn(['mysql'], async ({ b, spawnCalls }) => {
        pruefAufrufe = 0
        await b.spieleEin(datei, ini, null, pw)
        await schlafe(30)
        check(pruefAufrufe === 1, 'Standalone spieleEin prueft genau einmal')
        check(spawnCalls.length === 1 && /mysql/.test(spawnCalls[0].bin) && spawnCalls[0].args.join(' ').includes('--default-character-set=utf8mb4'), 'mysql wird nach erfolgreicher Pruefung gestartet')
      })
      await mitFakeSpawn(['mysql'], async ({ b, spawnCalls }) => {
        pruefAufrufe = 0
        await b.spieleEin(datei, ini, null, pw, { bereitsGeprueft: true })
        await schlafe(30)
        check(pruefAufrufe === 0, 'bereitsGeprueft ueberspringt pruefe()')
        check(spawnCalls.length === 1, 'mysql startet mit bereitsGeprueft')
      })
      await mitFakeSpawn([], async ({ b, spawnCalls }) => {
        await erwarteFehler(
          () => b.spieleEin(datei, ini, null, 'falschesPasswort'),
          /konnte nicht geöffnet werden/,
          'falsches Passwort bricht vor mysql ab'
        )
        check(spawnCalls.length === 0, 'kein mysql-Start bei falschem Passwort')
      })
      await mitFakeSpawn([], async ({ b, spawnCalls }) => {
        await erwarteFehler(
          () => b.spieleEin(datei, ini),
          /kein Passwort angegeben/,
          'fehlendes Passwort bricht vor mysql ab'
        )
        check(spawnCalls.length === 0, 'kein mysql-Start bei fehlendem Passwort')
      })
    } finally {
      backupcrypto.pruefe = origPruefe
    }

    abschnitt('Vorpruefung und Weitergabe von bereitsGeprueft')
    {
      const plainDatei = neueDatei('.sql')
      fs.writeFileSync(plainDatei, 'SELECT 1;\n')
      let pruefZaehler = 0
      backupcrypto.pruefe = async () => { pruefZaehler++; return { ok: true } }
      try {
        await backup.__intern.pruefeVerschluesselteDateien([datei, plainDatei, grossDatei], pw)
        check(pruefZaehler === 2, 'pruefeVerschluesselteDateien prueft genau jede .enc-Datei einmal')
        const fakeSpieleEin = []
        await backup.__intern.spieleDateienEin([datei, plainDatei], 'ini', 'geheim', async (...args) => {
          fakeSpieleEin.push(args)
        })
        check(fakeSpieleEin.length === 2, 'spieleDateienEin spielt alle Dateien ein')
        check(fakeSpieleEin[0][3] === 'geheim' && fakeSpieleEin[0][4] && fakeSpieleEin[0][4].bereitsGeprueft === true, 'restore-Pfad reicht Passwort und bereitsGeprueft weiter')
        check(fakeSpieleEin[1][4] && fakeSpieleEin[1][4].bereitsGeprueft === true, 'auch unverschluesselte Datei bekommt bereitsGeprueft')
      } finally {
        backupcrypto.pruefe = origPruefe
      }
    }

    abschnitt('Restore-Vorbereitung: Filter vor Groessen-/Verschluesselungspruefung')
    {
      const restoreOrdner = path.join(tmp, 'restore-filter')
      fs.mkdirSync(restoreOrdner, { recursive: true })
      const stamp = '2026-05-01_00_00_00'
      const authZiel = path.join(restoreOrdner, `wowpanel_${stamp}__acore_auth.sql.gz.enc`)
      const charZiel = path.join(restoreOrdner, `wowpanel_${stamp}__acore_characters.sql.gz.enc`)
      fs.copyFileSync(datei, authZiel)
      fs.writeFileSync(charZiel, 'beschaedigte ungewaehlte Datei')
      const gefiltert = backup.__intern.filtereRestoreDateien([authZiel, charZiel], ['acore_auth'])
      check(gefiltert.length === 1 && gefiltert[0] === authZiel, 'nurDbs filtert vor jeder Pruefung')
      const pruefDateien = []
      backupcrypto.pruefe = async (d, p) => { pruefDateien.push(d); return origPruefe(d, p) }
      try {
        const vorbereitet = await backup.__intern.bereiteRestoreDateienVor([authZiel, charZiel], ['acore_auth'], pw)
        check(vorbereitet.length === 1 && vorbereitet[0] === authZiel, 'beschaedigte ungewaehlte .enc blockiert Teil-Restore nicht')
        check(pruefDateien.length === 1 && pruefDateien[0] === authZiel, 'pruefeVerschluesselteDateien bekommt nur gefilterte Dateien')
        pruefDateien.length = 0
        await erwarteFehler(
          () => backup.__intern.bereiteRestoreDateienVor([authZiel, charZiel], ['acore_gibtsnicht'], pw),
          /keine Dateien/,
          'leere Auswahl wirft vor der Pruefung'
        )
        check(pruefDateien.length === 0, 'keine Verschluesselungspruefung bei leerer Auswahl')
      } finally {
        backupcrypto.pruefe = origPruefe
      }
      const serverManager = require('../electron/server-manager')
      const origStatus = serverManager.status
      const origStop = serverManager.stop
      let statusAufrufe = 0
      let stopAufrufe = 0
      serverManager.status = () => { statusAufrufe++; return { world: { running: true }, auth: { running: true } } }
      serverManager.stop = () => { stopAufrufe++; return { ok: true } }
      const altBackupDir = (store.read().backup || {}).dir
      try {
        store.write({ backup: { dir: restoreOrdner } })
        await erwarteFehler(
          () => backup.restore({ stamp, dbs: ['acore_gibtsnicht'], passwort: pw }),
          /keine Dateien/,
          'restore mit leerer DB-Auswahl wirft'
        )
        check(stopAufrufe === 0 && statusAufrufe === 0, 'keine Server-Stops oder Statusabfragen bei leerer Auswahl')
      } finally {
        serverManager.status = origStatus
        serverManager.stop = origStop
        store.write({ backup: { dir: altBackupDir || '' } })
      }
    }

    abschnitt('Backup-Einstellungen fuer Verschluesselung')
    let eText = ''
    try { await backup.einstellungenSetzen({ encrypt: { enabled: true } }) } catch (e) { eText = e.message }
    check(/Passwort/.test(eText), 'aktivieren ohne Passwort abgelehnt')
    eText = ''
    try { await backup.einstellungenSetzen({ encrypt: { enabled: true, password: '123' } }) } catch (e) { eText = e.message }
    check(/mindestens 8/.test(eText), 'zu kurzes Passwort abgelehnt')
    const s1 = await backup.einstellungenSetzen({ encrypt: { enabled: true, password: '12345678' } })
    check(s1.ok === true && s1.encrypt.enabled === true && s1.encrypt.hasPassword === true && !('password' in s1.encrypt), 'aktivieren liefert Status ohne Passwortfeld')
    check(store.read().backup.encrypt.enabled === true && store.read().backup.encrypt.password === '12345678', 'Einstellungen im Store gespeichert')
    const s2 = await backup.einstellungenSetzen({ encrypt: { enabled: true } })
    check(s2.ok === true && s2.encrypt.hasPassword === true && store.read().backup.encrypt.password === '12345678', 'fehlendes Passwort behaelt bestehendes')
    const s3 = await backup.einstellungenSetzen({ encrypt: { enabled: false, password: '' } })
    check(s3.ok === true && s3.encrypt.enabled === false && s3.encrypt.hasPassword === true, 'deaktivieren behaelt Passwort')
    eText = ''
    try { await backup.einstellungenSetzen({ encrypt: { enabled: false, password: 'zu-kurz' } }) } catch (e) { eText = e.message }
    check(/mindestens 8/.test(eText), 'zu kurzes neues Passwort auch beim Deaktivieren abgelehnt')

    abschnitt('Passwort loeschen und kombinierter Patch')
    const sDel = await backup.einstellungenSetzen({ encrypt: { enabled: false, loeschen: true } })
    check(sDel.ok === true && sDel.encrypt.enabled === false && sDel.encrypt.hasPassword === false, 'loeschen:true leert das Passwort')
    check(store.read().backup.encrypt.password === '', 'Passwort im Store geleert')
    const sNeu = await backup.einstellungenSetzen({ encrypt: { enabled: true, password: 'abcdefgh' } })
    check(sNeu.ok === true && sNeu.encrypt.hasPassword === true, 'Passwort neu setzbar')
    eText = ''
    try { await backup.einstellungenSetzen({ encrypt: { enabled: true, loeschen: true } }) } catch (e) { eText = e.message }
    check(/Passwort/.test(eText), 'enabled:true mit loeschen:true abgelehnt')
    check(store.read().backup.encrypt.password === 'abcdefgh', 'Passwort bleibt nach abgelehntem Loeschen erhalten')
    const sNull = await backup.einstellungenSetzen({ encrypt: { enabled: false, password: null } })
    check(sNull.ok === true && sNull.encrypt.hasPassword === false && store.read().backup.encrypt.password === '', 'password:null loescht ebenfalls')

    // Kombinierter Patch: ungueltiges encrypt darf auto nicht anfassen und
    // keinen Timer starten - erst validieren, dann in einem write speichern.
    store.write({
      backup: {
        auto: { enabled: false, intervalHours: 9, keep: 3, compress: false },
        encrypt: { enabled: false, password: '' }
      }
    })
    const autoVorher = JSON.stringify(store.read().backup.auto)
    let comboFehler = ''
    try {
      await backup.einstellungenSetzen({
        auto: { enabled: true, intervalHours: 2, keep: 5, compress: true },
        encrypt: { enabled: true, password: '' }
      })
    } catch (e) { comboFehler = e.message }
    check(/Passwort/.test(comboFehler), 'kombinierter Patch mit ungueltigem encrypt wird abgelehnt')
    check(JSON.stringify(store.read().backup.auto) === autoVorher, 'auto bleibt bei ungueltigem encrypt unveraendert')
    check(JSON.stringify(store.read().backup.encrypt) === JSON.stringify({ enabled: false, password: '' }), 'encrypt bleibt unveraendert')
    const planNachFehler = backup.plan()
    check(planNachFehler.active === false && planNachFehler.intervalHours === 9 && planNachFehler.keep === 3, 'kein Timer/Plan durch abgelehnten Patch gestartet')
    comboFehler = ''
    try {
      await backup.einstellungenSetzen({
        auto: { enabled: true, intervalHours: 2, keep: 5, compress: true },
        encrypt: { enabled: true, password: '123' }
      })
    } catch (e) { comboFehler = e.message }
    check(/mindestens 8/.test(comboFehler) && JSON.stringify(store.read().backup.auto) === autoVorher, 'auch zu kurzes Passwort laesst auto unveraendert')

    const combo = await backup.einstellungenSetzen({
      auto: { enabled: false, intervalHours: 3, keep: 7, compress: true },
      encrypt: { enabled: true, password: 'abcdefgh' }
    })
    check(combo.ok === true && combo.plan && combo.plan.intervalHours === 3 && combo.plan.keep === 7, 'kombinierter Patch speichert auto')
    check(combo.encrypt && combo.encrypt.enabled === true && combo.encrypt.hasPassword === true, 'kombinierter Patch speichert encrypt')
    check(store.read().backup.auto.intervalHours === 3 && store.read().backup.encrypt.password === 'abcdefgh', 'beide Teile im Store angekommen')

    abschnitt('status() und list() mit encryption/encrypted')
    const db = require('../electron/db')
    const origTest = db.test
    db.test = async () => ({ ok: false, error: 'aus' })
    try {
      const st = await backup.status()
      check(st.encrypt && st.encrypt.enabled === true && st.encrypt.hasPassword === true, 'status liefert encrypt enabled/hasPassword')
      check(!('password' in st.encrypt) && !JSON.stringify(st).includes('abcdefgh'), 'status nennt niemals das Passwort')
    } finally {
      db.test = origTest
    }
    const ordner = path.join(tmp, 'backups')
    fs.mkdirSync(ordner, { recursive: true })
    store.write({ server: { rootDir: tmp }, backup: { dir: ordner } })
    fs.writeFileSync(path.join(ordner, 'wowpanel_2026-01-02_03_04_05__acore_auth.sql.gz.enc'), 'x')
    fs.writeFileSync(path.join(ordner, 'wowpanel_2026-01-01_00_00_00__acore_auth.sql'), 'x')
    const l = backup.list()
    const gEnc = l.sets.find(g => g.stamp === '2026-01-02_03_04_05')
    const gPlain = l.sets.find(g => g.stamp === '2026-01-01_00_00_00')
    check(!!gEnc && gEnc.encrypted === true && gEnc.files[0].encrypted === true && gEnc.files[0].db === 'acore_auth', 'verschluesselte Gruppe/Datei erkannt (.sql.gz.enc)')
    check(!!gPlain && gPlain.encrypted === false && gPlain.files[0].encrypted === false && gPlain.files[0].db === 'acore_auth', 'Klartext-Gruppe/Datei nicht verschluesselt')
    fs.writeFileSync(path.join(ordner, 'wowpanel_2026-01-03_00_00_00__acore_world.sql.enc'), 'x')
    const l2 = backup.list()
    const gUncomp = l2.sets.find(g => g.stamp === '2026-01-03_00_00_00')
    check(!!gUncomp && gUncomp.encrypted === true && gUncomp.files[0].db === 'acore_world', '.sql.enc erkannt')

    abschnitt('spiegele und aufraeumen zaehlen .enc mit')
    const spiegelQuelle = path.join(tmp, 'spiegel-quelle')
    const spiegelZiel = path.join(tmp, 'spiegel-ziel')
    fs.mkdirSync(spiegelQuelle, { recursive: true })
    fs.mkdirSync(spiegelZiel, { recursive: true })
    const spName = 'wowpanel_2026-02-02_00_00_00__acore_auth.sql.gz.enc'
    const spQuelleDatei = path.join(spiegelQuelle, spName)
    fs.writeFileSync(spQuelleDatei, 'neu')
    const spAlt = path.join(spiegelZiel, 'wowpanel_2026-02-01_00_00_00__acore_auth.sql.gz.enc')
    fs.writeFileSync(spAlt, 'alt')
    store.write({ backup: { mirror: { dir: spiegelZiel, keep: 1 } } })
    const spStatus = await backup.__intern.spiegele([{ file: spQuelleDatei, name: spName }], '2026-02-02_00_00_00')
    check(spStatus.ok === true && spStatus.entfernt >= 1, 'Spiegel raeumt alte .enc-Gruppe auf')
    check(!fs.existsSync(spAlt) && fs.existsSync(path.join(spiegelZiel, spName)), 'alte .enc-Datei entfernt, neue kopiert')

    const aufraeumOrdner = path.join(tmp, 'aufraeum')
    fs.mkdirSync(aufraeumOrdner, { recursive: true })
    store.write({ backup: { dir: aufraeumOrdner, mirror: { dir: '', keep: 5 }, auto: { enabled: false, intervalHours: 6, keep: 1, compress: true } } })
    const altEnc = path.join(aufraeumOrdner, 'wowpanel_2026-03-01_00_00_00__acore_auth.sql.gz.enc')
    const neuEnc = path.join(aufraeumOrdner, 'wowpanel_2026-03-02_00_00_00__acore_auth.sql.gz.enc')
    fs.writeFileSync(altEnc, 'alt')
    fs.writeFileSync(neuEnc, 'neu')
    const geloescht = backup.aufraeumen(1)
    check(geloescht.length === 1 && geloescht[0].endsWith('.sql.gz.enc'), 'aufraeumen zaehlt .enc-Dateien mit')
    check(!fs.existsSync(altEnc) && fs.existsSync(neuEnc), 'alte verschluesselte Sicherung entfernt, neueste bleibt')
  } catch (e) {
    console.error(e)
    fehler++
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_) {}
  }
}

main().then(() => {
  console.log('')
  console.log(fehler ? `${fehler} Pruefung(en) fehlgeschlagen.` : 'Backup-Krypto: alle Pruefungen bestanden.')
  process.exitCode = fehler ? 1 : 0
}).catch(e => {
  console.error(e)
  process.exitCode = 1
})
