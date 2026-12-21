import React, { useCallback, useEffect, useState } from 'react'
import api from '../lib/api'
import { useStatus } from '../App'
import { useI18n } from '../i18n'
import { formatDate } from '../lib/constants'

/*
 * Support-Notizen zu einem Charakter oder Konto. Wird im Charakter-Detail,
 * im Konto-Dialog und (nur lesend) im Ticket-Dialog verwendet. Die Daten
 * liegen im Panel-Backend, nicht in der Spielerdatenbank.
 */
function NotizenKarte ({ typ, bezug, nurLesen = false, titel, kompakt = false }) {
  const { t } = useI18n()
  const { toast } = useStatus()
  const [liste, setListe] = useState([])
  const [laden, setLaden] = useState(true)
  const [fehler, setFehler] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [neu, setNeu] = useState(0)

  // Nicht `ref` nennen: das ist in React fuer Element-Referenzen reserviert.
  const hatBezug = bezug !== undefined && bezug !== null && bezug !== ''

  useEffect(() => {
    if (!hatBezug) {
      setListe([])
      setLaden(false)
      setFehler(false)
      return undefined
    }
    let aktiv = true
    setLaden(true)
    setFehler(false)
    setListe([])
    api.notizen.liste({ typ, ref: bezug })
      .then(r => {
        if (!aktiv) return
        if (r && r.ok === false) {
          setFehler(true)
          setListe([])
        } else {
          setListe((r && r.liste) || [])
        }
      })
      .catch(() => {
        if (!aktiv) return
        setFehler(true)
        setListe([])
      })
      .finally(() => { if (aktiv) setLaden(false) })
    return () => { aktiv = false }
  }, [typ, bezug, neu, hatBezug])

  const neuLaden = useCallback(() => setNeu(n => n + 1), [])

  const hinzufuegen = async () => {
    const inhalt = text.trim()
    if (!inhalt || busy || !hatBezug) return
    setBusy(true)
    try {
      const r = await api.notizen.hinzufuegen({ typ, ref: bezug, text: inhalt })
      if (r && r.ok === false) throw new Error(r.fehler || r.error || t('notizen.saveError'))
      setText('')
      toast(t('notizen.added'), 'ok')
      neuLaden()
    } catch (e) {
      toast(e.message || t('notizen.saveError'), 'err')
    } finally {
      setBusy(false)
    }
  }

  const loeschen = async id => {
    if (!window.confirm(t('notizen.confirmDelete'))) return
    try {
      const r = await api.notizen.loeschen({ id })
      if (r && r.ok === false) throw new Error(r.fehler || r.error)
      toast(t('notizen.deleted'), 'ok')
      neuLaden()
    } catch (e) {
      toast(e.message, 'err')
    }
  }

  return (
    <div className={`card notizen-karte${kompakt ? ' kompakt' : ''}`}>
      <div className="card-head">
        <h3>{titel || t('notizen.title')}</h3>
        {nurLesen ? <span className="pill info">{t('notizen.readOnly')}</span> : null}
      </div>
      <div className={`card-body${kompakt ? '' : ' tight'}`}>
        {laden ? (
          <div className="spinner" style={{ padding: 12 }}>{t('notizen.loading')}</div>
        ) : fehler ? (
          <div style={{ padding: kompakt ? 8 : 14 }}>
            <div className="error-box" style={{ marginBottom: 8 }}>{t('notizen.loadError')}</div>
            <button className="btn sm" onClick={neuLaden}>{t('notizen.retry')}</button>
          </div>
        ) : (
          <>
            {!liste.length ? (
              <div className="empty" style={{ padding: kompakt ? 8 : 14 }}>
                {nurLesen ? t('notizen.readOnlyEmpty') : t('notizen.empty')}
              </div>
            ) : (
              <div className="notizen-liste">
                {liste.map(n => (
                  <div className="notizen-eintrag" key={n.id}>
                    <div className="notizen-text">{n.text}</div>
                    <div className="notizen-meta">
                      <span>{formatDate(n.zeit)}</span>
                      {!nurLesen ? (
                        <button className="btn sm danger" onClick={() => loeschen(n.id)}>
                          {t('notizen.delete')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {!nurLesen ? (
              <div className="notizen-eingabe">
                <textarea
                  rows={kompakt ? 2 : 3}
                  value={text}
                  onChange={e => setText(e.target.value)}
                  placeholder={t('notizen.placeholder')}
                />
                <button
                  className="btn sm primary"
                  disabled={busy || !text.trim()}
                  onClick={hinzufuegen}
                >
                  {busy ? t('notizen.adding') : t('notizen.add')}
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}

export default NotizenKarte
