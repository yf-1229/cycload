import type { ChangeEvent, ReactNode } from 'react'
import { DIFFICULTY_LEVELS } from '../lib/difficulty.ts'
import { REFERENCE_KIND_STYLES, isOsmSource } from '../lib/cycleReference.ts'
import type { ReferenceRoute, TranslateFn } from '../lib/types.ts'
import { useI18n } from './I18nProvider.tsx'

type TFunc = TranslateFn

interface ReferenceStatusInfo {
  referenceStatus: string
  referenceRoutes: ReferenceRoute[]
  referenceDetail: string
  referenceError: string
  referenceTruncated: boolean
}

interface LegendProps {
  showReference: boolean
  onToggleReference: (event: ChangeEvent<HTMLInputElement>) => void
  showCoverage: boolean
  onToggleCoverage: (event: ChangeEvent<HTMLInputElement>) => void
  referenceStatus: string
  referenceRoutes: ReferenceRoute[]
  referenceDetail: string
  referenceError: string
  referenceTruncated: boolean
  onRetryReference: () => void
  hiddenLevels?: number[]
  onToggleLevel?: (value: number) => void
  onClearLevels?: () => void
  children?: ReactNode
}

// The legend is a map overlay, not a document. The five report colours and
// their one-word labels are always readable in one row; everything that only
// explains them (descriptions, dotted-line note, attribution, disclaimer) sits
// behind 詳しく. Both beta layers live in one 開発中 disclosure inside it, so
// they stop competing with the report colours and shipping or dropping them is
// a delete here plus the matching state in App.jsx.
function referenceStatusText(t: TFunc, { referenceStatus, referenceRoutes, referenceDetail, referenceError, referenceTruncated }: ReferenceStatusInfo) {
  if (referenceStatus === 'loading') return t('reference.loading')
  if (referenceStatus === 'ready') {
    const extra = referenceRoutes.filter((route) => !isOsmSource(route.source)).length
    const osm = referenceRoutes.length - extra
    return t('reference.showing', {
      count: referenceRoutes.length,
      osm,
      extra: extra ? t('reference.extra', { count: extra }) : '',
      detail: referenceDetail === 'full' ? t('reference.detailFull') : '',
      truncated: referenceTruncated ? t('reference.truncated') : '',
    })
  }
  // 0件は「データが無い」ではなく「この範囲はまだ取得していない」。全国投入後も
  // 未投入の地域は残るので、無言で空白にせず状態を出す。
  if (referenceStatus === 'empty') return t('reference.empty')
  if (referenceStatus === 'zoomed-out') return t('reference.zoomedOut')
  if (referenceStatus === 'too-wide') return t('reference.tooWide')
  if (referenceStatus === 'error') return t('reference.error', { detail: referenceError ? t('reference.errorDetail', { message: referenceError }) : '' })
  return t('reference.idle')
}

export default function Legend({
  showReference,
  onToggleReference,
  showCoverage,
  onToggleCoverage,
  referenceStatus,
  referenceRoutes,
  referenceDetail,
  referenceError,
  referenceTruncated,
  onRetryReference,
  hiddenLevels = [],
  onToggleLevel,
  onClearLevels,
  children,
}: LegendProps) {
  const { t } = useI18n()
  const hiddenCount = hiddenLevels.length
  return <section className="legend" aria-label={t('legend.label')}>
    {/* The keys are controls, not captions: hiding a level is the one map
        filter this product needs. Pressed=false is the hidden state, and the
        note below spells out what that does and does not mean. */}
    <ul className="legend-scale" aria-label={t('legend.scale')}>
      {DIFFICULTY_LEVELS.map((level) => {
        const shown = !hiddenLevels.includes(level.value)
        return <li className="legend-scale-item" key={level.value} data-level={level.value}>
          <button
            type="button"
            className="legend-key"
            aria-pressed={shown}
            aria-label={t(shown ? 'legend.filterShow' : 'legend.filterHide', { level: t(level.labelKey) })}
            onClick={() => onToggleLevel?.(level.value)}
          >
            <span className="legend-color" style={shown ? { background: level.color } : undefined} aria-hidden="true" />
            {t(level.labelKey)}
          </button>
        </li>
      })}
    </ul>
    {hiddenCount > 0 && <p className="legend-filter-note">
      {t('legend.filterNote', { count: hiddenCount })}
      <button type="button" className="legend-filter-clear" onClick={() => onClearLevels?.()}>{t('legend.filterClear')}</button>
    </p>}
    {/* The nearby list's toggle sits in this same row, so the map has one
        overlay vocabulary: a 44px summary that opens a paper panel. */}
    {children}
    <details className="legend-more">
      <summary>{t('legend.details')}<span className="legend-glyph" aria-hidden="true" /></summary>
      <div className="legend-detail">
        <div className="legend-keys">
          <div className="legend-item"><span className="legend-dot info" aria-hidden="true" />{t('legend.information')}</div>
          {DIFFICULTY_LEVELS.map((level) => <div className="legend-item" key={level.value} data-level={level.value}>
            <span className="legend-color" style={{ background: level.color }} aria-hidden="true" />
            {t(level.labelKey)}：{t(level.descriptionKey)}
          </div>)}
          {/* The 👍/✗ chips are a separate vocabulary from the five report
              colours, so they get their own rows plus the one gesture note. */}
          <div className="legend-item"><span className="legend-color reaction-good" aria-hidden="true" />{t('legend.reactionGood')}</div>
          <div className="legend-item"><span className="legend-color reaction-blocked" aria-hidden="true" />{t('legend.reactionBlocked')}</div>
        </div>
        <p className="legend-note">{t('legend.reactionNote')}</p>
        <p className="legend-note">{t('legend.dotted')}</p>
        <p className="legend-note">{t('legend.source')}</p>
        <details className="legend-dev">
          <summary>{t('legend.dev')}<span className="legend-beta">β</span><span className="legend-glyph" aria-hidden="true" /></summary>
          <div className="legend-detail">
            <label className="legend-reference-toggle"><input type="checkbox" checked={showReference} onChange={onToggleReference} />{t('legend.reference')}</label>
            <p className="legend-note">{t('legend.referenceNote')}</p>
            {showReference && REFERENCE_KIND_STYLES.map((group) => <div className="legend-item" key={group.labelKey}>
              <span className="legend-color reference" style={{ background: group.color, borderColor: group.color, borderStyle: group.dashed ? 'dashed' : 'solid' }} aria-hidden="true" />
              {t(group.labelKey)}
            </div>)}
            {showReference && <p className="legend-note" role="status">{referenceStatusText(t, { referenceStatus, referenceRoutes, referenceDetail, referenceError, referenceTruncated })}</p>}
            {showReference && referenceStatus === 'error' && <button className="route-text-button" onClick={onRetryReference}>{t('common.retry')}</button>}
            <label className="legend-reference-toggle"><input type="checkbox" checked={showCoverage} onChange={onToggleCoverage} />{t('legend.coverage')}</label>
            <p className="legend-note">{t('legend.coverageNote')}</p>
            <p className="legend-note">{t('legend.coverageEmpty')}</p>
          </div>
        </details>
      </div>
    </details>
  </section>
}
