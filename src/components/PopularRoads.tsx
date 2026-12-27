import { useEffect, useMemo, useState } from 'react'
import { popularReactions, type PopularReaction, type ReactionGroup } from '../lib/reactions.ts'
import { distanceLabel } from '../lib/routeLimits.ts'
import { formatNumber } from '../lib/i18n.ts'
import type { LatLng } from '../lib/types.ts'
import { useI18n } from './I18nProvider.tsx'
import { useGrantedLocation } from './useGrantedLocation.ts'

// 「近くの人気の道」パネルの半径と件数上限。地図上に読み込み済みの 👍 グループから
// 絞り込むので追加リクエストは出ない（GET /api/reactions/popular は将来の
// ランキング用途で、このパネルでは使わない）。
const POPULAR_LIMIT = 20
const POPULAR_RADIUS_METERS = 5000

interface PopularRoadsProps {
  groups: ReactionGroup[]
  mapCenter: LatLng | null
  loading?: boolean
  onSelect: (group: PopularReaction) => void
  openSignal?: number
}

// The nearby-reports panel and this one share the legend's disclosure
// vocabulary and the same origin rule (granted location, else map centre), so
// the class names reuse the nearby panel's styles.
export default function PopularRoads({ groups, mapCenter, loading = false, onSelect, openSignal = 0 }: PopularRoadsProps) {
  const { language, t } = useI18n()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (openSignal > 0) setOpen(true)
  }, [openSignal])
  const locatedAt = useGrantedLocation(open)
  const origin = locatedAt || mapCenter
  // 人気の道は 👍（'good'）のみ。件数降順・同数なら近い順は popularReactions が担保する。
  const rows = useMemo(
    () => (origin ? popularReactions(groups, origin, POPULAR_LIMIT, POPULAR_RADIUS_METERS) : []),
    [groups, origin],
  )
  // Still fetching the first page of this viewport is not "nothing here"; the
  // empty sentence is only true once the fetch that would fill the list has
  // answered.
  const waiting = !origin || (loading && groups.length === 0)
  const status = !origin
    ? t('popular.noOrigin')
    : waiting ? t('popular.loading')
      : rows.length === 0 ? t('popular.empty')
        : ''

  return <details
    className="nearby popular"
    open={open}
    onToggle={(event) => setOpen(event.currentTarget.open)}
  >
    <summary>{t('popular.title')}<span className="legend-glyph" aria-hidden="true" /></summary>
    <div className="nearby-body">
      <h2 className="bh-sr-only">{t('popular.title')}</h2>
      <p className="nearby-meta">{t('popular.meta', {
        radius: formatNumber(POPULAR_RADIUS_METERS / 1000, {}, language),
        basis: locatedAt ? t('nearby.basisHere') : t('nearby.basisCenter'),
      })}</p>
      <p className="nearby-count">{origin && !waiting ? t('popular.count', { count: formatNumber(rows.length, {}, language) }) : ''}</p>
      <p className="nearby-empty" role="status">{open ? status : ''}</p>
      <ul className="nearby-list">
        {rows.map((group) => (
          <li key={group.segment_key}>
            {/* One activation from either input: a tap closes the list so the
                stretch is visible, and `onSelect` flies the map there. */}
            <button type="button" className="nearby-row" onClick={() => { setOpen(false); onSelect(group) }}>
              <span className="nearby-row-level">
                <span className="legend-color popular-good" aria-hidden="true" />
                {t('popular.glyph')}
              </span>
              <span className="nearby-row-reason">{t('popular.rowCount', { count: formatNumber(group.count, {}, language) })}</span>
              <span className="nearby-row-meta">
                {distanceLabel(group.distance_meters, language)}
                {group.recent_count > 0 && <small>{` ・ ${t('popular.recent', { count: formatNumber(group.recent_count, {}, language) })}`}</small>}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  </details>
}
