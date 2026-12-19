import React, { useCallback, useEffect, useState } from 'react'
import api from '../lib/api'
import { useI18n } from '../i18n'
import { useStatus } from '../App'
import { formatDate } from '../lib/constants'

/*
 * Panel-Update: prüft, ob auf GitHub ein neueres Release liegt.
 *
 * Die schwere Prüfung (force) läuft nur auf Klick. Beim Öffnen nutzt das
 * Backend seinen Cache, damit der Start nicht an einer langsamen oder
 * fehlenden Internetverbindung hängt. Fehler bleiben dezent: auf der
 * Übersicht (compact) erscheint gar nichts, in den Einstellungen ein
 * kleiner Hinweis - kein roter Toast.
 */
const zeitText = wert => {
  if (!wert) return '—'
  if (typeof wert === 'number') return formatDate(wert < 1e11 ? wert * 1000 : wert)
  return formatDate(wert)
}

function PanelUpdateCard ({ compact = false }) {
  const { t } = useI18n()
  const { toast } = useStatus()
  const [stand, setStand] = useState(null)
  const [busy, setBusy] = useState(false)
  const [releaseBusy, setReleaseBusy] = useState(false)

  const pruefen = useCallback(async force => {
    setBusy(true)
    try {
      const r = await api.panel.updatePruefen({ force: !!force })
      setStand(r || { ok: false })
    } catch (e) {
      setStand({ ok: false, fehler: e.message })
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => { pruefen(false) }, [pruefen])

  const releaseOeffnen = async () => {
    setReleaseBusy(true)
    try {
      const r = await api.panel.releaseOeffnen()
      if (r && r.ok === false) {
        toast(r.fehler || r.error || t('panelUpdate.releaseError'), 'err')
      }
    } catch (e) {
      toast(e.message || t('panelUpdate.releaseError'), 'err')
    } finally {
      setReleaseBusy(false)
    }
  }

  const version = stand && (stand.neueste || stand.version || '')

  const hinweisBlock = stand && stand.ok === false ? (
    <div className="hint">
      {t('panelUpdate.errorShort')}
      {stand.fehler ? ` (${stand.fehler})` : ''}
    </div>
  ) : null

  const updateBlock = stand && stand.ok !== false && stand.verfuegbar ? (
    <div>
      <div className="inline" style={{ flexWrap: 'wrap' }}>
        <strong style={{ color: '#ffb3b3' }}>
          {t('panelUpdate.available', { version: version || '?' })}
        </strong>
        {stand.version ? (
          <span className="muted" style={{ fontSize: 12 }}>
            {t('panelUpdate.installed', { version: stand.version })}
          </span>
        ) : null}
        <button className="btn sm primary" onClick={releaseOeffnen} disabled={releaseBusy}>
          {t('panelUpdate.openRelease')}
        </button>
      </div>
      {stand.titel ? (
        <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{stand.titel}</div>
      ) : null}
      {stand.notizen ? (
        <details style={{ marginTop: 8 }}>
          <summary className="muted" style={{ cursor: 'pointer', fontSize: 12 }}>
            {t('panelUpdate.notes')}
          </summary>
          <div style={{ whiteSpace: 'pre-wrap', fontSize: 12, marginTop: 6, maxHeight: 220, overflowY: 'auto' }}>
            {stand.notizen}
          </div>
        </details>
      ) : null}
    </div>
  ) : null

  // Auf der Übersicht nur melden, wenn es wirklich ein Update gibt.
  // Fehler (offline, GitHub nicht erreichbar) bleiben der Settings-Karte
  // vorbehalten, damit die Übersicht ruhig bleibt.
  if (compact) {
    if (!stand) return null
    if (stand.ok === false) return null
    if (!stand.verfuegbar) return null
    return (
      <div className="card" style={{ borderColor: 'var(--brand-line)' }}>
        <div className="card-body" style={{ padding: '10px 14px' }}>
          {updateBlock}
        </div>
      </div>
    )
  }

  return (
    <div className="card">
      <div className="card-head">
        <h3>{t('panelUpdate.title')}</h3>
        <div className="inline">
          {stand && stand.geprueft ? (
            <span className="muted" style={{ fontSize: 11.5 }}>
              {t('panelUpdate.lastCheck', { zeit: zeitText(stand.geprueft) })}
            </span>
          ) : null}
          <button className="btn sm" onClick={() => pruefen(true)} disabled={busy}>
            {busy ? t('panelUpdate.checking') : t('panelUpdate.checkNow')}
          </button>
        </div>
      </div>
      <div className="card-body">
        {!stand ? (
          <div className="spinner">{t('common.loading')}</div>
        ) : hinweisBlock ? (
          hinweisBlock
        ) : stand.verfuegbar ? (
          updateBlock
        ) : (
          <div className="inline" style={{ flexWrap: 'wrap' }}>
            <span className="pill online">{t('panelUpdate.upToDate')}</span>
            {stand.version ? (
              <span className="muted" style={{ fontSize: 12 }}>
                {t('panelUpdate.installed', { version: stand.version })}
              </span>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}

export default PanelUpdateCard
