'use strict'

/*
 * Panel-Update-Pruefung: fragt bei GitHub nach der neuesten Release des
 * FreakItOut Server Control Center und vergleicht sie mit der installierten
 * Version. Das Ergebnis wird 12 Stunden in der Konfiguration zwischen-
 * gespeichert, damit die Oberflaeche nicht bei jedem Aufruf GitHub belastet.
 */

const https = require('https')

const REPO = 'FreakItOut/FreakItOut-Server-Control-Center'
const RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`
const RELEASE_PFAD = `/${REPO}/releases`
const CACHE_GUELTIG_MS = 12 * 60 * 60 * 1000
const TIMEOUT_MS = 10000
const NOTIZEN_MAX = 4000

let storeRef = null

function init (store) {
  storeRef = store
}

function holeStore () {
  if (!storeRef) {
    try { storeRef = require('../store') } catch (_) {}
  }
  return storeRef
}

function installierteVersion () {
  try {
    const app = require('electron').app
    if (app && typeof app.getVersion === 'function') {
      const v = app.getVersion()
      if (v) return String(v)
    }
  } catch (_) {}
  try {
    const pkg = require('../../package.json')
    if (pkg && pkg.version) return String(pkg.version)
  } catch (_) {}
  return '0.0.0'
}

/*
 * Semver zerlegen: v-Prefix wird toleriert, Major/Minor/Patch numerisch,
 * Pre-release-Identifier als Liste (Build-Suffix wird ignoriert).
 */
function parseSemverTeile (version) {
  const s = String(version == null ? '' : version).trim().replace(/^v/i, '')
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(s)
  if (!m) return null
  const pre = m[4] ? m[4].split('.').filter(x => x !== '') : []
  return {
    major: Number(m[1]),
    minor: Number(m[2] || 0),
    patch: Number(m[3] || 0),
    pre
  }
}

function parseSemver (version) {
  const t = parseSemverTeile(version)
  return t ? [t.major, t.minor, t.patch] : null
}

// SemVer-Praezedenz der Pre-release-Listen: leer (Release) > Pre-release;
// numerische Identifier numerisch, alphanumerische lexikalisch; kuerzere
// Liste ist bei gleichem Praefix kleiner.
function vergleichePre (a, b) {
  if (!a.length && !b.length) return 0
  if (!a.length) return 1
  if (!b.length) return -1
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const x = a[i]
    const y = b[i]
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) {
      const dx = Number(x)
      const dy = Number(y)
      if (dx !== dy) return dx > dy ? 1 : -1
    } else if (nx && !ny) {
      return -1
    } else if (!nx && ny) {
      return 1
    } else if (x !== y) {
      return x > y ? 1 : -1
    }
  }
  if (a.length === b.length) return 0
  return a.length > b.length ? 1 : -1
}

function vergleicheSemver (a, b) {
  const x = parseSemverTeile(a)
  const y = parseSemverTeile(b)
  if (!x || !y) return 0
  if (x.major !== y.major) return x.major > y.major ? 1 : -1
  if (x.minor !== y.minor) return x.minor > y.minor ? 1 : -1
  if (x.patch !== y.patch) return x.patch > y.patch ? 1 : -1
  return vergleichePre(x.pre, y.pre)
}

function istNeuer (neueste, version) {
  const a = parseSemverTeile(neueste)
  const b = parseSemverTeile(version)
  if (!a || !b) return false
  return vergleicheSemver(neueste, version) > 0
}

function istErlaubteReleaseUrl (url) {
  if (typeof url !== 'string') return false
  if (/[\u0000-\u001f\u007f]/.test(url)) return false
  // Autoritaet exakt github.com: kein Userinfo, kein Port, keine Tricks.
  const m = /^https:\/\/([^/?#]*)/i.exec(url)
  if (!m || m[1].toLowerCase() !== 'github.com') return false
  let u
  try {
    u = new URL(url)
  } catch (_) {
    return false
  }
  if (u.protocol !== 'https:') return false
  if (u.hostname !== 'github.com') return false
  if (u.username || u.password) return false
  if (u.port !== '') return false
  return u.pathname === RELEASE_PFAD || u.pathname.startsWith(`${RELEASE_PFAD}/`)
}

function holeRelease () {
  return new Promise((resolve, reject) => {
    let fertig = false
    const beende = (fn, wert) => {
      if (fertig) return
      fertig = true
      fn(wert)
    }
    const req = https.request(RELEASE_API, {
      method: 'GET',
      headers: {
        'User-Agent': `FreakItOut-Server-Control-Center/${installierteVersion()}`,
        Accept: 'application/vnd.github+json'
      },
      timeout: TIMEOUT_MS
    }, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', teil => {
        body += teil
        if (body.length > 400000) {
          req.destroy()
          beende(reject, new Error('GitHub-Antwort ist zu groß.'))
        }
      })
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) {
          beende(reject, new Error(`GitHub antwortet mit Status ${res.statusCode}.`))
          return
        }
        try {
          beende(resolve, JSON.parse(body))
        } catch (_) {
          beende(reject, new Error('GitHub-Antwort ist kein gültiges JSON.'))
        }
      })
    })
    req.on('timeout', () => {
      req.destroy()
      beende(reject, new Error('Zeitüberschreitung bei der Update-Prüfung.'))
    })
    req.on('error', err => beende(reject, err))
    req.end()
  })
}

function ergebnisAusRelease (release, version, jetztIso) {
  const rel = release && typeof release === 'object' ? release : {}
  const tag = String(rel.tag_name || '').trim()
  const neuesteRoh = tag.replace(/^v/i, '')
  const neueste = parseSemver(neuesteRoh) ? neuesteRoh : null
  const assets = Array.isArray(rel.assets) ? rel.assets : []
  const asset =
    assets.find(a => a && /\.exe$/i.test(String(a.name || ''))) ||
    assets.find(a => a && /\.zip$/i.test(String(a.name || ''))) ||
    assets[0] ||
    null
  return {
    ok: true,
    version: String(version || ''),
    neueste,
    verfuegbar: neueste ? istNeuer(neueste, version) : false,
    titel: String(rel.name || tag || ''),
    url: String(rel.html_url || ''),
    notizen: String(rel.body || '').slice(0, NOTIZEN_MAX),
    veroeffentlicht: rel.published_at || rel.created_at || null,
    assetName: asset ? String(asset.name || '') : '',
    assetUrl: asset ? String(asset.browser_download_url || '') : '',
    geprueft: jetztIso,
    ausCache: false
  }
}

function leseCache () {
  try {
    const s = holeStore()
    if (!s) return null
    const c = s.read().panelUpdateCache
    if (c && typeof c === 'object' && c.ergebnis && typeof c.ergebnis === 'object') return c
  } catch (_) {}
  return null
}

function cacheGueltig (cache, jetztMs) {
  if (!cache || !cache.zeit) return false
  const t = new Date(cache.zeit).getTime()
  if (!Number.isFinite(t)) return false
  return jetztMs - t >= 0 && jetztMs - t < CACHE_GUELTIG_MS
}

async function pruefen ({ force = false } = {}) {
  const version = installierteVersion()
  const jetzt = new Date()
  const jetztMs = jetzt.getTime()
  const jetztIso = jetzt.toISOString()
  const cache = leseCache()

  if (!force && cacheGueltig(cache, jetztMs)) {
    return {
      ...cache.ergebnis,
      version,
      verfuegbar: cache.ergebnis.neueste ? istNeuer(cache.ergebnis.neueste, version) : false,
      ausCache: true
    }
  }

  try {
    const release = await holeRelease()
    const ergebnis = ergebnisAusRelease(release, version, jetztIso)
    try {
      const s = holeStore()
      if (s) s.write({ panelUpdateCache: { zeit: jetztIso, ergebnis } })
    } catch (_) {}
    return ergebnis
  } catch (e) {
    const fehler = 'Update-Prüfung fehlgeschlagen: ' + (e && e.message ? e.message : String(e))
    if (cache) {
      return { ...cache.ergebnis, ok: false, fehler, ausCache: true }
    }
    return { ok: false, fehler, version }
  }
}

async function releaseOeffnen () {
  let url = ''
  const cache = leseCache()
  if (cache && cache.ergebnis && cache.ergebnis.url) {
    url = String(cache.ergebnis.url)
  }
  if (!url) {
    const r = await pruefen({})
    if (r && r.url) url = String(r.url)
  }
  if (!url) throw new Error('Es ist keine Release-Adresse bekannt.')
  if (!istErlaubteReleaseUrl(url)) throw new Error('Ungültige Release-Adresse.')
  const { shell } = require('electron')
  await shell.openExternal(url)
  return { ok: true, url }
}

module.exports = {
  init,
  pruefen,
  releaseOeffnen,
  __intern: {
    parseSemver,
    parseSemverTeile,
    vergleicheSemver,
    istNeuer,
    istErlaubteReleaseUrl,
    ergebnisAusRelease,
    cacheGueltig
  }
}
