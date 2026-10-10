import { useEffect, useRef, useState } from 'react'
import HCaptcha from '@hcaptcha/react-hcaptcha'
import { DIFFICULTY_LEVELS } from '../lib/difficulty.js'
import { INFORMATION_CATEGORIES, ROAD_CATEGORIES } from '../lib/categories.js'
import { isApiConfigured } from '../lib/storage.js'

export default function ReportModal({ reportType, onSubmit, onCancel, returnFocusRef }) {
  const isInfo = reportType === 'information'
  const siteKey = import.meta.env.VITE_HCAPTCHA_SITE_KEY
  const captchaRef = useRef(null)
  const dialogRef = useRef(null)
  const [compactCaptcha, setCompactCaptcha] = useState(() => window.matchMedia('(max-width: 340px)').matches)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 340px)')
    const update = (event) => setCompactCaptcha(event.matches)
    setCompactCaptcha(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const [difficulty, setDifficulty] = useState(null)
  const [category, setCategory] = useState(isInfo ? 'bicycle_parking' : '')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [hcaptchaToken, setHcaptchaToken] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const captchaRequired = isApiConfigured

  // aria-modal="true" is only true if focus cannot leave the dialog, so trap it
  // and close on Escape. onCancel is a fresh closure on
  // every parent render, so keep it in a ref and run this effect only on mount —
  // depending on it directly would restore focus on every re-render.
  const onCancelRef = useRef(onCancel)
  const submittingRef = useRef(submitting)
  onCancelRef.current = onCancel
  submittingRef.current = submitting
  useEffect(() => {
    // The overlay holding the button that opened this dialog is unmounted in the
    // same commit, so by the time this runs the browser has already moved focus
    // to <body> and the element to return to is gone. <body> therefore counts as
    // "nothing was focused" rather than as a target.
    const previousFocus = document.activeElement === document.body ? null : document.activeElement
    const dialog = dialogRef.current
    dialog?.querySelector('button, select, input, textarea, [tabindex]:not([tabindex="-1"])')?.focus()
    function handleKeyDown(event) {
      // A dismiss mid-submit would unmount this component and silently swallow the
      // failure, so the user would believe their report was posted.
      if (event.key === 'Escape' && !submittingRef.current) { event.preventDefault(); onCancelRef.current(); return }
      if (event.key !== 'Tab') return
      const controls = [...(dialog?.querySelectorAll('button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])') || [])]
        .filter((element) => element.getClientRects().length)
      if (!controls.length) { event.preventDefault(); return }
      if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1).focus() }
      else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0].focus() }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      // Focus goes back to whatever held it before the dialog, and to the map's
      // matching action button when that element no longer exists — focusing a
      // detached node is a no-op, which is how focus used to end up on <body>.
      const target = previousFocus?.isConnected ? previousFocus : returnFocusRef?.current
      target?.focus?.()
    }
  }, [])

  function resetCaptcha() {
    setHcaptchaToken('')
    captchaRef.current?.resetCaptcha()
  }

  async function submit() {
    setError('')
    if (!isInfo && (difficulty === null || !category)) {
      setError('走りにくさと理由を選んでください。')
      return
    }
    if (captchaRequired && !siteKey) {
      setError('hCaptcha のサイトキーが未設定のため投稿できません。管理者にお問い合わせください。')
      return
    }
    if (captchaRequired && !hcaptchaToken) {
      setError('hCaptcha 認証を完了してください。')
      return
    }
    setSubmitting(true)
    try {
      await onSubmit({
        difficulty, reportType, category, title: isInfo ? title.trim() : null,
        description: description.trim(), hcaptchaToken,
      })
    } catch (submitError) {
      setError(submitError.message || '送信に失敗しました。')
      resetCaptcha()
      setSubmitting(false)
    }
  }

  return <div className="modal-overlay" onClick={(event) => !submitting && event.target === event.currentTarget && onCancel()}>
    <div className="modal report-modal" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="report-modal-title">
      <h2 id="report-modal-title">{isInfo ? '場所の情報を投稿' : '道路の走りにくさを投稿'}</h2>
      <p className="location-info">{isInfo ? '地図で選んだ場所' : '地図で選んだ区間'}</p>
      {!isInfo && <>
        <div className="difficulty-section">
          <span className="field-label" id="difficulty-label">走りにくさ <span>必須</span></span>
          {/* A custom widget has no native "required", so the group states it
              itself; the visual refusal in submit() is unchanged. */}
          <div className="difficulty-options" role="radiogroup" aria-labelledby="difficulty-label" aria-required="true" aria-describedby={error ? 'report-form-error' : undefined}>{DIFFICULTY_LEVELS.map((level) => <button type="button" key={level.value} role="radio" aria-checked={difficulty === level.value} className={difficulty === level.value ? 'difficulty-option selected' : 'difficulty-option'} style={{ '--difficulty-color': level.color }} onClick={() => setDifficulty(level.value)}><strong>{level.label}</strong><small>{level.description}</small></button>)}</div>
        </div>
        <label className="field-label" htmlFor="road-category">気になる理由 <span>必須</span></label>
        <select id="road-category" className="field" value={category} onChange={(event) => setCategory(event.target.value)} required aria-describedby={error ? 'report-form-error' : undefined}><option value="">選んでください</option>{Object.entries(ROAD_CATEGORIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
      </>}
      {isInfo && <>
        <label className="field-label" htmlFor="info-category">種類</label>
        <select id="info-category" className="field" value={category} onChange={(event) => setCategory(event.target.value)}>{Object.entries(INFORMATION_CATEGORIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        <label className="field-label" htmlFor="info-title">名称（任意）</label>
        <input id="info-title" className="field" maxLength="80" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="例：駅前屋根付き駐輪場"/>
      </>}
      <label className="field-label" htmlFor="report-description">補足（任意）</label>
      <textarea id="report-description" className="field" maxLength="500" value={description} onChange={(event) => setDescription(event.target.value)} placeholder={isInfo ? '利用時間、料金など' : 'どこが危ないか、時間帯など'} />
      <p className="domestic-note">投稿できるのは日本国内からです。位置情報は地図の表示位置移動にのみ使用し、投稿・確認資格の判定には使いません。</p>
      {captchaRequired && <div className="captcha">
        <span className="field-label">hCaptcha 認証 <span>必須</span></span>
        {siteKey ? <HCaptcha ref={captchaRef} sitekey={siteKey} size={compactCaptcha ? 'compact' : 'normal'} onVerify={(token) => { setHcaptchaToken(token); setError('') }} onExpire={resetCaptcha} onError={() => { resetCaptcha(); setError('hCaptcha 認証に失敗しました。もう一度お試しください。') }} /> : <p className="form-error">サイトキーが未設定のため、投稿できません。</p>}
      </div>}
      {error && <p id="report-form-error" className="form-error" role="alert">{error}</p>}
      <div className="btn-row"><button className="btn btn-secondary" onClick={onCancel} disabled={submitting}>キャンセル</button><button className="btn btn-primary" onClick={submit} disabled={submitting}>{submitting ? '投稿中…' : '投稿する'}</button></div>
    </div>
  </div>
}
