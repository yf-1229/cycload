import { useEffect, useMemo, useState } from 'react'
import { NEARBY_LIMIT, NEARBY_RADIUS_METERS, nearestReport, nearbyReports } from '../lib/nearbyReports.ts'
import { distanceLabel } from '../lib/routeLimits.ts'
import { formatAgeLabel } from '../lib/freshness.ts'
import { DIFFICULTY_LEVELS, difficultyInfo } from '../lib/difficulty.ts'
import { INFORMATION_CATEGORY_KEYS, ROAD_CATEGORY_KEYS } from '../lib/categories.ts'
import { formatNumber } from '../lib/i18n.ts'
import type { LatLng, Report } from '../lib/types.ts'
import { useI18n } from './I18nProvider.tsx'

// Same green the map uses for information markers: these rows borrow the
// report colours, so the list and the pins stay one vocabulary.
const INFORMATION_COLOR = '#19a47d'

/** A report as App holds it: aggregateReports() output (Report already carries the aggregated fields). */
export type AggregatedReport = Report

/** One nearby row as lib/nearbyReports returns it. */
interface NearbyRow {
  report: Report
  distance: number
}

// The category-key maps in lib/categories are object literals, so indexing them
// with an arbitrary slug needs the record view; the keys are exactly the slugs.
const INFORMATION_KEYS: Record<string, string> = INFORMATION_CATEGORY_KEYS
const ROAD_KEYS: Record<string, string> = ROAD_CATEGORY_KEYS

interface NearbyReportsProps {
  reports: AggregatedReport[]
  mapCenter: LatLng | null
  loading?: boolean
  onSelect: (report: AggregatedReport) => void
  openSignal?: number
}

// Opening this panel must not ask for location. `getCurrentPosition` would
// prompt, so the origin only moves off the map centre when the permission is
// already granted; a dismissed prompt leaves it exactly where it was.
function useGrantedLocation(open: boolean) {
  const [locatedAt, setLocatedAt] = useState<LatLng | null>(null)
  useEffect(() => {
    if (!open) return
    const permissions = navigator.permissions
    if (!permissions?.query || !navigator.geolocation) return
    let cancelled = false
    permissions.query({ name: 'geolocation' }).then((status) => {
      if (cancelled || status.state !== 'granted') return
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => { if (!cancelled) setLocatedAt({ lat: coords.latitude, lng: coords.longitude }) },
        () => { /* Keep the map centre; the list is still useful from here. */ },
        { enableHighAccuracy: true, timeout: 5000, maximumAge: 60000 },
      )
    }).catch(() => { /* Permissions API unavailable; use the map centre. */ })
    return () => { cancelled = true }
  }, [open])
  return locatedAt
}

export default function NearbyReports({ reports, mapCenter, loading = false, onSelect, openSignal = 0 }: NearbyReportsProps) {
  const { language, t } = useI18n()
  const [open, setOpen] = useState(false)
  // The first-visit guide's 近くの報告を見る raises this counter after the
  // intro card closes; the legend (and this list) mount at that moment, so the
  // effect also fires on mount with the already-raised value.
  useEffect(() => {
    if (openSignal > 0) setOpen(true)
  }, [openSignal])
  const locatedAt = useGrantedLocation(open)
  const origin = locatedAt || mapCenter
  const rows = useMemo<NearbyRow[]>(() => nearbyReports(reports, origin), [reports, origin])
  // Still fetching the first page of this viewport is not "nothing here"; the
  // empty sentence is only true once the fetch that would fill the list has
  // answered.
  const waiting = !origin || (loading && reports.length === 0)
  // Nothing inside the radius is not the end of the story: the closest report
  // already fetched (possibly outside it) is the next best thing, so the empty
  // state can still point somewhere. No extra request — same fetched list.
  const nearest = useMemo(
    () => (origin && !waiting && rows.length === 0 ? nearestReport(reports, origin) : null),
    [reports, origin, waiting, rows.length],
  )
  const status = !origin
    ? t('nearby.noOrigin')
    : waiting ? t('nearby.loading')
      : rows.length === 0
        ? nearest
          ? t('nearby.emptyNearest', { distance: distanceLabel(nearest.distance, language) })
          : t('nearby.empty')
        : ''

  return <details
    className="nearby"
    open={open}
    onToggle={(event) => setOpen(event.currentTarget.open)}
  >
    <summary>{t('nearby.title')}<span className="legend-glyph" aria-hidden="true" /></summary>
    <div className="nearby-body">
      <h2 className="bh-sr-only">{t('nearby.title')}</h2>
      <p className="nearby-meta">{t('nearby.meta', {
        radius: formatNumber(NEARBY_RADIUS_METERS / 1000, {}, language),
        basis: locatedAt ? t('nearby.basisHere') : t('nearby.basisCenter'),
        limit: formatNumber(NEARBY_LIMIT, {}, language),
      })}</p>
      <p className="nearby-count">{origin && !waiting ? t('nearby.count', { count: formatNumber(rows.length, {}, language) }) : ''}</p>
      {/* Mounted with the panel and filled on open, so the empty state is a
          change inside an existing region rather than a region that appears
          together with its text (which screen readers drop). */}
      <p className="nearby-empty" role="status">{open ? status : ''}</p>
      {/* Same activation as a list row: a tap closes the list so the pin is
          visible, and `onSelect` flies there and opens its popup. */}
      {open && nearest && <button type="button" className="nearby-empty-action" onClick={() => { setOpen(false); onSelect(nearest.report) }}>
        {t('nearby.emptyNearestGo')}
      </button>}
      {/* The five colours travel with the sheet: open, it covers the legend, and
          a list of levels without their key is a list of words. */}
      <ul className="nearby-scale" aria-label={t('legend.scale')}>
        {DIFFICULTY_LEVELS.map((level) => <li key={level.value}>
          <span className="legend-color" style={{ background: level.color }} data-level={level.value} aria-hidden="true" />
          {t(level.labelKey)}
        </li>)}
      </ul>
      <ul className="nearby-list">
        {rows.map(({ report, distance }) => {
          const information = report.report_type === 'information'
          const level = information ? null : difficultyInfo(report.average_difficulty ?? report.difficulty)
          const informationKey = report.category ? INFORMATION_KEYS[report.category] : undefined
          const roadKey = report.category ? ROAD_KEYS[report.category] : undefined
          const category = information
            ? (report.title || (informationKey ? t(informationKey) : t('nearby.infoFallback')))
            : (roadKey ? t(roadKey) : t('nearby.roadFallback'))
          // A report whose reason is 「その他」, or an information row with no
          // title, has nothing to add on its own line: the level already said it.
          const generic = information
            ? !report.title && !informationKey
            : !roadKey || report.category === 'other'
          const age = formatAgeLabel(report.last_confirmed_at ?? report.source_reports?.[0]?.last_confirmed_at, undefined, language)
          const nearHere = distance < 25
          const meta = nearHere
            ? (age ? t('nearby.lastConfirmedHere', { age }) : t('nearby.here'))
            : (age ? t('nearby.lastConfirmed', { age, distance: distanceLabel(distance, language) }) : distanceLabel(distance, language))
          return <li key={report.id}>
            {/* One activation from either input: a tap closes the list so the
                pin is visible, and `onSelect` flies there and opens its popup. */}
            <button type="button" className="nearby-row" onClick={() => { setOpen(false); onSelect(report) }}>
              <span className="nearby-row-level">
                {/* level is non-null exactly when !information; ?. only satisfies the compiler. */}
                <span className="legend-color" style={{ background: information ? INFORMATION_COLOR : level?.color }} aria-hidden="true" />
                {information ? t('nearby.infoFallback') : level ? t(level.labelKey) : ''}
              </span>
              {!generic && <span className="nearby-row-reason">{category}</span>}
              <span className="nearby-row-meta">{meta}</span>
            </button>
          </li>
        })}
      </ul>
    </div>
  </details>
}
