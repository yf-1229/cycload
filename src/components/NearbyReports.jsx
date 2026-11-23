import { useEffect, useMemo, useState } from 'react'
import { NEARBY_LIMIT, NEARBY_RADIUS_METERS, nearbyReports } from '../lib/nearbyReports.js'
import { distanceLabel } from '../lib/routeLimits.js'
import { formatAgeLabel } from '../lib/freshness.js'
import { difficultyInfo } from '../lib/difficulty.js'
import { INFORMATION_CATEGORIES, ROAD_CATEGORIES } from '../lib/categories.js'

// Same green the map uses for information markers: these rows borrow the
// report colours, so the list and the pins stay one vocabulary.
const INFORMATION_COLOR = '#19a47d'

// Opening this panel must not ask for location. `getCurrentPosition` would
// prompt, so the origin only moves off the map centre when the permission is
// already granted; a dismissed prompt leaves it exactly where it was.
function useGrantedLocation(open) {
  const [locatedAt, setLocatedAt] = useState(null)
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

export default function NearbyReports({ reports, mapCenter, loading = false, onSelect }) {
  const [open, setOpen] = useState(false)
  const locatedAt = useGrantedLocation(open)
  const origin = locatedAt || mapCenter
  const rows = useMemo(() => nearbyReports(reports, origin), [reports, origin])
  // Still fetching the first page of this viewport is not "nothing here"; the
  // empty sentence is only true once the fetch that would fill the list has
  // answered.
  const waiting = !origin || (loading && reports.length === 0)
  const status = !origin
    ? '地図の中心を取得しています…'
    : waiting ? '情報を読み込んでいます…'
      : rows.length === 0 ? 'この範囲に報告はありません' : ''

  return <details
    className="nearby"
    open={open}
    onToggle={(event) => setOpen(event.currentTarget.open)}
  >
    <summary>近くの報告<span className="legend-glyph" aria-hidden="true" /></summary>
    <div className="nearby-body">
      <h2 className="bh-sr-only">近くの報告</h2>
      <p className="nearby-meta">半径{NEARBY_RADIUS_METERS / 1000}km・基準: {locatedAt ? '現在地' : '地図の中心'}・最大{NEARBY_LIMIT}件</p>
      <p className="nearby-count">{origin && !waiting ? `${rows.length}件` : ''}</p>
      {/* Mounted with the panel and filled on open, so the empty state is a
          change inside an existing region rather than a region that appears
          together with its text (which screen readers drop). */}
      <p className="nearby-empty" role="status">{open ? status : ''}</p>
      <ul className="nearby-list">
        {rows.map(({ report, distance }) => {
          const information = report.report_type === 'information'
          const level = information ? null : difficultyInfo(report.average_difficulty ?? report.difficulty)
          const category = information
            ? (report.title || INFORMATION_CATEGORIES[report.category] || '便利情報')
            : (ROAD_CATEGORIES[report.category] || '道路')
          const age = formatAgeLabel(report.last_confirmed_at ?? report.source_reports?.[0]?.last_confirmed_at)
          return <li key={report.id}>
            {/* One activation from either input: a tap closes the list so the
                pin is visible, and `onSelect` flies there and opens its popup. */}
            <button type="button" className="nearby-row" onClick={() => { setOpen(false); onSelect(report) }}>
              <span className="nearby-row-level">
                <span className="legend-color" style={{ background: information ? INFORMATION_COLOR : level.color }} aria-hidden="true" />
                {information ? '便利情報' : level.label}
              </span>
              <span className="nearby-row-reason">{category}</span>
              <span className="nearby-row-meta">{age ? `最終確認 ${age}・${distanceLabel(distance)}` : distanceLabel(distance)}</span>
            </button>
          </li>
        })}
      </ul>
    </div>
  </details>
}
