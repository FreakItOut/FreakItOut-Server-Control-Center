import React, { useEffect, useRef, useState } from 'react'
import api from '../lib/api'
import { useI18n } from '../i18n'

/*
 * Vollbild-Sperre des Panels. Liegt ueber allem - auch ueber dem
 * Einrichtungsassistenten - und gibt erst nach erfolgreicher PIN-Pruefung
 * wieder frei. Die Pruefung selbst macht das Backend.
 *
 * Ist `fehler` gesetzt (beschaedigte Sperrdatei oder IPC-Fehler beim
 * Status), bleibt das Panel fail-closed gesperrt; Entsperren ist dann
 * nicht moeglich und es gibt nur den Hinweis auf die Sperrdatei.
 */
function LockScreen ({ onUnlock, fehler: statusFehler = '' }) {
  const { t } = useI18n()
  const [pin, setPin] = useState('')
  const [fehler, setFehler] = useState('')
  const [busy, setBusy] = useState(false)
  const [warteSek, setWarteSek] = useState(0)
  const feldRef = useRef(null)

  const blockiert = !!statusFehler
  const warten = warteSek > 0

  useEffect(() => {
    if (blockiert) return
    if (!busy && !warten) {
      const feld = feldRef.current
      if (feld) feld.focus()
    }
  }, [busy, warten, blockiert])

  // Rate-Limit: Sekunden herunterzaehlen, solange gesperrt.
  useEffect(() => {
    if (warteSek <= 0) return undefined
    const iv = setInterval(() => {
      setWarteSek(s => Math.max(0, s - 1))
    }, 1000)
    return () => clearInterval(iv)
  }, [warten])

  const pruefen = async e => {
    if (e) e.preventDefault()
    if (busy || !pin || warten || blockiert) return
    setBusy(true)
    setFehler('')
    try {
      const r = await api.panelLock.pruefen({ pin })
      if (r && r.ok) {
        onUnlock()
      } else if (r && (r.gesperrt || Number(r.warteSekunden) > 0)) {
        setPin('')
        setFehler('')
        setWarteSek(Math.max(1, Math.ceil(Number(r.warteSekunden) || 1)))
      } else {
        setPin('')
        setFehler((r && r.fehler) || t('panelLock.wrongPin'))
      }
    } catch (err) {
      setFehler((err && err.message) || t('panelLock.unlockError'))
    } finally {
      setBusy(false)
    }
  }

  if (blockiert) {
    return (
      <div className="lock-screen" role="dialog" aria-modal="true" aria-label={t('panelLock.errorTitle')}>
        <div className="lock-box">
          <div className="lock-icon" aria-hidden="true">⚠️</div>
          <h2>{t('panelLock.errorTitle')}</h2>
          <div className="lock-sub">{t('panelLock.errorSubtitle')}</div>
          <div className="error-box lock-error">
            {t('panelLock.errorStatus')}
            <div className="mono" style={{ marginTop: 6, fontSize: 11.5, wordBreak: 'break-word' }}>
              {statusFehler}
            </div>
          </div>
          <div className="hint" style={{ marginTop: 12, textAlign: 'left' }}>
            {t('panelLock.errorHint')}
          </div>
        </div>
      </div>
    )
  }

  const angezeigterFehler = warten ? t('panelLock.tooMany', { n: warteSek }) : fehler

  return (
    <div className="lock-screen" role="dialog" aria-modal="true" aria-label={t('panelLock.lockedTitle')}>
      <form className="lock-box" onSubmit={pruefen}>
        <div className="lock-icon" aria-hidden="true">🔒</div>
        <h2>{t('panelLock.lockedTitle')}</h2>
        <div className="lock-sub">{t('panelLock.lockedSubtitle')}</div>
        <div className="field lock-field">
          <label htmlFor="panel-lock-pin">{t('panelLock.pinLabel')}</label>
          <input
            id="panel-lock-pin"
            ref={feldRef}
            type="password"
            inputMode="numeric"
            autoComplete="off"
            autoFocus
            maxLength={12}
            value={pin}
            onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
            placeholder={t('panelLock.pinPlaceholder')}
            disabled={busy || warten}
          />
        </div>
        {angezeigterFehler ? <div className="error-box lock-error">{angezeigterFehler}</div> : null}
        <button className="btn primary lock-submit" type="submit" disabled={busy || warten || !pin}>
          {busy ? t('panelLock.unlocking') : t('panelLock.unlock')}
        </button>
      </form>
    </div>
  )
}

export default LockScreen
