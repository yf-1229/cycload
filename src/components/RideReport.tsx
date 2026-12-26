import { useRef } from 'react'
import type { ChangeEvent } from 'react'
import FlowSteps from './FlowSteps.tsx'
import { useI18n } from './I18nProvider.tsx'
import { formatNumber } from '../lib/i18n.ts'
import { distanceLabel } from '../lib/routeLimits.ts'
import { formatDuration } from '../lib/pace.ts'
import type { FlowStep, RideReportCandidate } from '../lib/types.ts'

interface RideReportProps {
  steps?: FlowStep[]
  candidates?: RideReportCandidate[] | null
  importing?: boolean
  error?: string
  onImportFile: (file: File) => void
  onSelect: (candidate: RideReportCandidate) => void
  onClose: () => void
}

// The after-ride report sheet (#60). A ride-log GPX is read here and analyzed
// on the device (parseGpxTrackPoints + extractRideReportCandidates); the track
// itself is never sent anywhere. The slowed/stopped stretches come back as
// candidates, and picking one hands it to the existing road posting flow —
// this sheet only ever posts through that flow, with its report form and
// hCaptcha, so no new submission path exists.
//
// Same shell as PostFlow: caption, heading, step rail, one status region, one
// × to leave. The rail's second step (書いて投稿) belongs to the road flow this
// hands over to, so the rail never appears to restart when the form opens.
export default function RideReport({
  steps = [],
  candidates = null,
  importing = false,
  error = '',
  onImportFile,
  onSelect,
  onClose,
}: RideReportProps) {
  const { language, t } = useI18n()
  const fileInput = useRef<HTMLInputElement>(null)
  // candidates stays null until a file has actually been read: the hint is
  // the pre-import state, the "no candidates" sentence only makes sense after
  // one, and the two must not be shown as the same message.
  const loaded = Array.isArray(candidates)
  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) onImportFile(file)
  }
  const status = importing
    ? t('ride.importing')
    : error
      ? error
      : loaded && candidates.length === 0
        ? t('ride.noCandidates')
        : loaded
          ? t('ride.count', { count: formatNumber(candidates.length, {}, language) })
          : t('ride.hint')
  return <section className="flow-sheet ride-report" aria-label={t('ride.caption')}>
    <p className="bh-caption">{t('ride.caption')}</p>
    <h2>{t('ride.title')}</h2>
    <FlowSteps steps={steps} label={t('post.steps')} />
    <p className="flow-sheet-status" role="status" aria-live="polite">{status}</p>
    {loaded && candidates.length > 0 && <ul className="ride-candidates">
      {candidates.map((candidate, index) => <li key={index} className="ride-candidate">
        <div className="ride-candidate-info">
          <span className={`ride-kind ride-kind-${candidate.kind}`}>{candidate.kind === 'stop' ? t('ride.kindStop') : t('ride.kindSlow')}</span>
          <span className="ride-meta">{t('ride.meta', {
            distance: distanceLabel(candidate.distanceMeters, language),
            duration: formatDuration(candidate.durationSeconds, language),
            speed: formatNumber(Math.round(candidate.averageSpeedKmh * 10) / 10, {}, language),
          })}</span>
        </div>
        <button className="flow-sheet-btn primary" onClick={() => onSelect(candidate)}>{t('ride.select')}</button>
      </li>)}
    </ul>}
    <p className="ride-privacy">{t('ride.privacy')}</p>
    <div className="flow-sheet-actions">
      <button className="flow-sheet-btn primary" onClick={() => fileInput.current?.click()} disabled={importing}>{importing ? t('ride.importing') : t('ride.import')}</button>
      {/* Same hidden-input pattern as the route planner's GPX import. */}
      <input ref={fileInput} type="file" accept=".gpx,application/gpx+xml" className="route-file-input" hidden tabIndex={-1} onChange={handleFileChange} aria-hidden="true" />
    </div>
    <button className="flow-sheet-close" onClick={onClose} aria-label={t('ride.close')}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
    </button>
  </section>
}
