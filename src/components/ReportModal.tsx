import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'
import HCaptcha from '@hcaptcha/react-hcaptcha'
import { DIFFICULTY_LEVELS } from '../lib/difficulty.ts'
import { INFORMATION_CATEGORY_KEYS, ROAD_CATEGORY_KEYS } from '../lib/categories.ts'
import { getHcaptchaSiteKey, isApiConfigured } from '../lib/storage.ts'
import { pathDistanceMeters } from '../lib/distance.ts'
import { distanceLabel } from '../lib/routeLimits.ts'
import { formatCoordPair, previewShape, previewViewPoint, validLatLngs } from '../lib/previewGeometry.ts'
import FlowSteps from './FlowSteps.tsx'
import type { FlowStep, LatLng, LatLngTuple } from '../lib/types.ts'
import { useI18n } from './I18nProvider.tsx'

/** Values the form hands to App's submit handler. */
export interface ReportFormValues {
  difficulty: number | null
  reportType: string
  category: string
  title: string | null
  description: string
  hcaptchaToken: string
}

interface ReportModalProps {
  reportType: string
  steps?: FlowStep[]
  points?: LatLng[]
  geometry?: LatLngTuple[]
  onSubmit: (values: ReportFormValues) => Promise<void>
  onCancel: () => void
  returnFocusRef: RefObject<HTMLButtonElement>
}

// The category-key maps in lib/categories are object literals, so indexing them
// with the submitted slug needs the record view.
const INFORMATION_KEYS: Record<string, string> = INFORMATION_CATEGORY_KEYS
const ROAD_KEYS: Record<string, string> = ROAD_CATEGORY_KEYS

// The form is the second step of the posting flow, not a screen of its own.
// It therefore opens with the same caption and step rail as the map sheet it
// replaced, and 戻る hands the user back to that sheet. The header and the
// action row sit outside the scrolling body: the submit used to end up below
// the fold on a 667px phone, so finishing the task required scrolling past the
// whole form to find it.
export default function ReportModal({ reportType, steps = [], points = [], geometry = [], onSubmit, onCancel, returnFocusRef }: ReportModalProps) {
  const { t, language } = useI18n()
  const isInfo = reportType === 'information'
  // #65: "stretch chosen on the map" alone cannot be checked against a mis-tap,
  // so the road form also states the stretch's length and point count. The
  // snapped geometry is what gets stored and drawn, so it is the honest length;
  // the raw taps are the fallback while the route is still being resolved.
  const stretchLine = !isInfo && geometry.length >= 2 ? geometry : points
  const stretchMeters = !isInfo && stretchLine.length >= 2 ? pathDistanceMeters(stretchLine) : null
  const stretchSummary = stretchMeters === null ? null : t('form.stretchSummary', { distance: distanceLabel(stretchMeters, language), count: points.length })
  // #72: the header's confirmation card — a schematic SVG of the chosen stretch
  // or place plus its endpoints' coordinates — so a mis-tap is caught before
  // posting. The normalization is pure and tested in previewGeometry.ts.
  const PREVIEW_W = 96, PREVIEW_H = 56, PREVIEW_PAD = 8
  const previewSource = isInfo ? points : stretchLine
  const preview = previewShape(previewSource)
  const previewCoords = validLatLngs(previewSource)
  const previewStart = previewCoords[0] ?? null
  const previewEnd = previewCoords.at(-1) ?? previewStart
  const coordsText = isInfo
    ? (previewStart ? t('form.coordsPlace', { coord: formatCoordPair(previewStart.lat, previewStart.lng) }) : '')
    : (previewStart && previewEnd ? t('form.coordsStretch', { start: formatCoordPair(previewStart.lat, previewStart.lng), end: formatCoordPair(previewEnd.lat, previewEnd.lng) }) : '')
  const previewView = preview.points.map((point) => previewViewPoint(point, PREVIEW_W, PREVIEW_H, PREVIEW_PAD))
  const previewLine = previewView.map((point) => `${point.x},${point.y}`).join(' ')
  const previewStartView = preview.start ? previewViewPoint(preview.start, PREVIEW_W, PREVIEW_H, PREVIEW_PAD) : null
  const previewEndView = preview.end ? previewViewPoint(preview.end, PREVIEW_W, PREVIEW_H, PREVIEW_PAD) : null
  // The site key is remote configuration (/api/health features), not a build-time
  // constant, so a deploy without VITE_HCAPTCHA_SITE_KEY still works. It arrives
  // asynchronously: until it resolves — and when the lookup fails — siteKey stays
  // null and the form fails closed (the required check below stops the submission
  // and the captcha block renders the missing-key message instead of the widget).
  const [siteKey, setSiteKey] = useState<string | null>(null)
  const captchaRef = useRef<HCaptcha>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const [compactCaptcha, setCompactCaptcha] = useState(() => window.matchMedia('(max-width: 340px)').matches)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 340px)')
    const update = (event: MediaQueryListEvent) => setCompactCaptcha(event.matches)
    setCompactCaptcha(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const [difficulty, setDifficulty] = useState<number | null>(null)
  const [category, setCategory] = useState(isInfo ? 'bicycle_parking' : '')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [hcaptchaToken, setHcaptchaToken] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const captchaRequired = isApiConfigured
  // Demo mode (no API endpoint) skips the captcha entirely and needs no key;
  // getHcaptchaSiteKey() also resolves null there, so this is a no-op fetch.
  useEffect(() => {
    if (!captchaRequired) return
    let cancelled = false
    getHcaptchaSiteKey().then((key) => { if (!cancelled) setSiteKey(key) }).catch(() => { if (!cancelled) setSiteKey(null) })
    return () => { cancelled = true }
  }, [captchaRequired])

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
    dialog?.querySelector<HTMLElement>('button, select, input, textarea, [tabindex]:not([tabindex="-1"])')?.focus()
    function handleKeyDown(event: KeyboardEvent) {
      // A dismiss mid-submit would unmount this component and silently swallow the
      // failure, so the user would believe their report was posted.
      if (event.key === 'Escape' && !submittingRef.current) { event.preventDefault(); onCancelRef.current(); return }
      if (event.key !== 'Tab') return
      const controls = [...(dialog?.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])') || [])]
        .filter((element) => element.getClientRects().length)
      if (!controls.length) { event.preventDefault(); return }
      // .at() returns T | undefined; ?. is a no-op guard — controls.length > 0 was checked above.
      if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus() }
      else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus() }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      // The explicit target wins over the remembered element. The only way into
      // this dialog is a control on the posting sheet, and React removes that
      // sheet before it mounts the dialog — so what the browser remembers is
      // <body>, or, once Chrome's focus fallback has landed, the map container.
      // Restoring either drops the user onto the map while the step they were
      // on is still open, and the next Tab restarts from the page.
      const target = returnFocusRef?.current?.isConnected ? returnFocusRef.current : previousFocus?.isConnected ? previousFocus : null
      // Cast: document.activeElement is Element, but only focusable elements reach here.
      if (target) { (target as HTMLElement).focus?.(); return }
      // 戻る hands the user back to the posting sheet, which is mounted in the
      // same commit that removes this dialog: its button may not exist yet, and
      // focusing a node that is about to mount is a no-op. Retry on a timer (a
      // background tab gets almost no animation frames) until it is there.
      let tries = 0
      const restore = () => {
        const node = returnFocusRef?.current
        if (node?.isConnected) { node.focus?.(); return }
        if (++tries < 8) setTimeout(restore, 25)
      }
      setTimeout(restore, 0)
    }
  }, [])

  function resetCaptcha() {
    setHcaptchaToken('')
    captchaRef.current?.resetCaptcha()
  }

  async function submit() {
    setError('')
    if (!isInfo && (difficulty === null || !category)) {
      setError(t('form.chooseDifficulty'))
      return
    }
    if (captchaRequired && !siteKey) {
      setError(t('form.captchaNoKey'))
      return
    }
    if (captchaRequired && !hcaptchaToken) {
      setError(t('form.captchaRequired'))
      return
    }
    setSubmitting(true)
    try {
      await onSubmit({
        difficulty, reportType, category, title: isInfo ? title.trim() : null,
        description: description.trim(), hcaptchaToken,
      })
    } catch (submitError) {
      // Call-site cast: catch variables are unknown under strict; the lib throws Errors.
      setError((submitError as Error).message || t('form.failed'))
      resetCaptcha()
      setSubmitting(false)
    }
  }

  return <div className="modal-overlay" onClick={(event) => !submitting && event.target === event.currentTarget && onCancel()}>
    <div className="modal report-modal" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="report-modal-title">
      <div className="report-modal-head">
        <p className="bh-caption">{t('form.caption')}</p>
        <h2 id="report-modal-title">{isInfo ? t('form.placeTitle') : t('form.roadTitle')}</h2>
        <FlowSteps steps={steps} label={t('post.steps')} />
        <p className="location-info">{isInfo ? t('form.selectedPlace') : t('form.selectedStretch')}</p>
        {/* #72: the confirmation card sits right under the location line. The
            preview is a schematic (no tiles are fetched), the stats reuse the
            #65 wording, and the coordinates name the exact ends so a mis-tap
            is visible. One point or no coordinates still renders safely. */}
        {preview.points.length > 0 && <div className="selection-summary">
          <svg className="selection-preview" viewBox={`0 0 ${PREVIEW_W} ${PREVIEW_H}`} role="img" aria-label={isInfo ? t('form.previewPlace') : t('form.previewRoad')}>
            {preview.points.length > 1 && <polyline points={previewLine} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
            {preview.points.length > 1 && previewStartView && <circle cx={previewStartView.x} cy={previewStartView.y} r="3.5" fill="currentColor" />}
            {preview.points.length > 1 && previewEndView && <circle cx={previewEndView.x} cy={previewEndView.y} r="3.5" fill="none" stroke="currentColor" strokeWidth="2" />}
            {preview.points.length === 1 && previewView[0] && <circle cx={previewView[0].x} cy={previewView[0].y} r="4" fill="currentColor" />}
            {/* North indicator: decoration, the svg's aria-label carries the meaning. */}
            <g transform={`translate(${PREVIEW_W - 12} 12)`} aria-hidden="true">
              <path d="M0 6V-4M-3.5 -0.5L0 -4l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              <text x="0" y="14" textAnchor="middle" fontSize="7.5" fontWeight="600" fill="currentColor">N</text>
            </g>
          </svg>
          <div className="selection-summary-body">
            {!isInfo && stretchSummary && <p className="selection-stats">{stretchSummary}</p>}
            {coordsText && <p className="selection-coords">{coordsText}</p>}
          </div>
        </div>}
        {preview.points.length === 0 && <p className="location-info location-detail">{t('form.previewEmpty')}</p>}
      </div>
      <div className="report-form">
        {!isInfo && <div className="difficulty-section">
          <span className="field-label" id="difficulty-label">{t('form.difficulty')} <span>{t('common.required')}</span></span>
          {/* A custom widget has no native "required", so the group states it
              itself; the visual refusal in submit() is unchanged. */}
          <div className="difficulty-options" role="radiogroup" aria-labelledby="difficulty-label" aria-required="true" aria-describedby={error ? 'report-form-error' : undefined}>{DIFFICULTY_LEVELS.map((level) => <button type="button" key={level.value} role="radio" aria-checked={difficulty === level.value} className={difficulty === level.value ? 'difficulty-option selected' : 'difficulty-option'} style={{ '--difficulty-color': level.color } as CSSProperties} onClick={() => setDifficulty(level.value)}><strong>{t(level.labelKey)}</strong><small>{t(level.descriptionKey)}</small></button>)}</div>
        </div>}
        {!isInfo && <>
          <label className="field-label" htmlFor="road-category">{t('form.reason')} <span>{t('common.required')}</span></label>
          <select id="road-category" className="field" value={category} onChange={(event) => setCategory(event.target.value)} required aria-describedby={error ? 'report-form-error' : undefined}><option value="">{t('form.choose')}</option>{Object.entries(ROAD_KEYS).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}</select>
        </>}
        {isInfo && <>
          <label className="field-label" htmlFor="info-category">{t('form.kind')}</label>
          <select id="info-category" className="field" value={category} onChange={(event) => setCategory(event.target.value)}>{Object.entries(INFORMATION_KEYS).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}</select>
          <label className="field-label" htmlFor="info-title">{t('form.name')}</label>
          {/* maxLength as a number literal: identical attribute value at runtime. */}
          <input id="info-title" className="field" maxLength={80} value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t('form.namePlaceholder')}/>
        </>}
        <label className="field-label" htmlFor="report-description">{t('form.notes')}</label>
        <textarea id="report-description" className="field" maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} placeholder={isInfo ? t('form.notesInfo') : t('form.notesRoad')} />
        <p className="domestic-note">{t('form.domestic')}</p>
        {captchaRequired && <div className="captcha">
          <span className="field-label">{t('form.captcha')} <span>{t('common.required')}</span></span>
          {siteKey ? <HCaptcha ref={captchaRef} sitekey={siteKey} size={compactCaptcha ? 'compact' : 'normal'} onVerify={(token) => { setHcaptchaToken(token); setError('') }} onExpire={resetCaptcha} onError={() => { resetCaptcha(); setError(t('form.captchaFailed')) }} /> : <p className="form-error">{t('form.captchaMissing')}</p>}
        </div>}
        {error && <p id="report-form-error" className="form-error" role="alert">{error}</p>}
      </div>
      <div className="report-modal-actions">
        {/* The dialog's only exit. It had a corner × as well, doing exactly what
            this button does: two controls, one meaning, and the unlabelled one
            got the spot a user reaches for first. 戻る names where it goes —
            back to the map step, with the chosen stretch kept — and leaving the
            whole task stays the posting sheet's × behind it. */}
        <button className="btn btn-secondary" onClick={onCancel} disabled={submitting}>{t('common.back')}</button>
        <button className="btn btn-primary" onClick={submit} disabled={submitting}>{submitting ? t('form.submitting') : t('form.submit')}</button>
      </div>
    </div>
  </div>
}
