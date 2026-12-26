import type { RefObject } from 'react'
import FlowSteps from './FlowSteps.tsx'
import type { FlowStep } from '../lib/types.ts'
import { useI18n } from './I18nProvider.tsx'

type PostKind = 'road' | 'information'

interface PostFlowProps {
  kind: PostKind
  steps: FlowStep[]
  status: string
  points?: number
  placed?: boolean
  undoDisabled?: boolean
  decideDisabled?: boolean
  onAbandon: () => void
  onUndo?: () => void
  onDecide: () => void
  returnFocusRef: RefObject<HTMLButtonElement>
}

// The map-side half of posting a report.
//
// Before this, choosing 道路を投稿 replaced the whole app chrome with a floating
// hint — no task name, no steps, and the only way out was a lone キャンセル
// pill in the opposite corner. Posting now opens the same sheet shape the route
// planner uses (top-left, caption, heading, step rail, one × to leave), so
// "which task am I in, how far along am I, how do I get out" is answered the
// same way in every flow.
//
// The form (ReportModal) is this flow's second step, not a new screen: the
// sheet is unmounted while it is open, and the dialog carries the same rail.
// Closing the dialog therefore returns here, which is why the dialog's
// returnFocusRef points at this sheet's primary control.
export default function PostFlow({
  kind,
  steps,
  status,
  points = 0,
  placed = false,
  undoDisabled = false,
  decideDisabled = false,
  onAbandon,
  onUndo,
  onDecide,
  returnFocusRef,
}: PostFlowProps) {
  const { t } = useI18n()
  const isRoad = kind === 'road'
  const title = isRoad ? t('post.roadTitle') : t('post.placeTitle')
  // Both flows end their map step with one confirm, in the same place and the
  // same style. For a place that confirm is also the way back into the form
  // after 戻る — without it, returning from the form left the sheet asking for
  // a tap while the place was already chosen and the only way forward was to
  // tap somewhere else and lose it.
  const confirmLabel = isRoad ? t('post.confirmRoad') : t('post.confirmPlace')
  return <section className="flow-sheet" aria-label={title}>
    <p className="bh-caption">{t('post.caption')}</p>
    <h2>{title}</h2>
    <FlowSteps steps={steps} label={t('post.steps')} />
    <p className="flow-sheet-status" role="status" aria-live="polite">{status}</p>
    {/* Same rule as the route sheet's footer: step 01 shows only the way
        forward, so the action row appears once there is something to act on.
        Rendering it empty-handed left 最後の点を戻す and この区間で決定 on
        screen, both disabled, before the first tap. */}
    {(isRoad ? points > 0 : placed) && <div className="flow-sheet-actions">
      {/* Same wording and same order as the route sheet's footer, so the two
          drawing flows do not teach different muscle memory. */}
      {isRoad && <button className="flow-sheet-btn" onClick={onUndo} disabled={undoDisabled}>{t('post.undo')}</button>}
      <button className="flow-sheet-btn primary" onClick={onDecide} disabled={decideDisabled} ref={returnFocusRef}>{confirmLabel}</button>
    </div>}
    {/* The only exit. A second キャンセル in the bottom bar used to sit in the
        far corner and mean the same thing; one labelled exit, in the same place
        as every other sheet's, is what makes leaving predictable. */}
    <button className="flow-sheet-close" onClick={onAbandon} aria-label={isRoad ? t('post.abandonRoad') : t('post.abandonPlace')}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
    </button>
  </section>
}
