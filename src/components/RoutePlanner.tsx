import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import { MAX_ROUTE_PLANNER_POINTS, pathDistanceMeters } from '../lib/distance.ts'
import { distanceLabel } from '../lib/routeLimits.ts'
import { ROUTE_PREFERENCES, arterialLabel } from '../lib/routeScoring.ts'
import type { RankedRouteCandidate } from '../lib/routeScoring.ts'
import { PACE_PROFILES, estimateSeconds, formatDuration, paceKmh } from '../lib/pace.ts'
import { decimateToPlannerPoints, parseGpxPoints } from '../lib/gpx.ts'
import { playStoreUrl } from '../lib/appLinks.ts'
import { encodeRoutePoints } from '../lib/routeShare.ts'
import { routeReportLevels, routeReportSummary } from '../lib/routeSuggest.ts'
import { formatDateTime, formatTime } from '../lib/i18n.ts'
import { computeSunTimes } from '../lib/sunTimes.ts'
import type { DetourSuggestion, FlowStep, Language, LatLng, LatLngTuple, PlaceResult, Report, RoutePoint, TranslateFn } from '../lib/types.ts'
import type { RecentRoute } from '../lib/recentRoutes.ts'
import FlowSteps from './FlowSteps.tsx'
import PlaceSearchField from './PlaceSearchField.tsx'
import { useI18n } from './I18nProvider.tsx'

/** The sheet's line summary as routeReportSummary returns it. */
type RouteSummary = ReturnType<typeof routeReportSummary>

/** The drawn line plus its measured length, as App passes it. */
interface PlannerRoute {
  points: LatLngTuple[]
  distance: number
}

interface RoutePlannerProps {
  points: RoutePoint[]
  route: PlannerRoute
  routeStatus: string
  steps?: FlowStep[]
  notice: string
  complete: boolean
  preference?: string
  alternatives?: RankedRouteCandidate[]
  alternativesStatus?: string
  summary?: RouteSummary
  detours?: DetourSuggestion[]
  hasDetourPoints?: boolean
  locating?: boolean
  recentRoutes?: RecentRoute[]
  onRestoreRecent: (createdAt: string) => void
  onDeleteRecent: (createdAt: string) => void
  onClearRecent: () => void
  onPreferenceChange: (value: string) => void
  onFetchAlternatives: () => void
  onSelectAlternative?: (rank: number) => void
  onApplyDetours: () => void
  onUseCurrentLocation?: (role: 'start' | 'end') => void
  onSetEndpoint?: (role: 'start' | 'end', result: PlaceResult) => void
  onUndo: () => void
  onRemove: (index: number) => void
  onFinish: () => void
  onResume: () => void
  onReset: () => void
  onReverse?: () => void
  onCancel: () => void
  onDownload: () => void
  onShare: () => void
  onCopyLink: () => void
  onImportPoints: (points: (LatLngTuple | LatLng)[]) => void
  onImportError: (message: string) => void
  routeReports?: Report[]
  unjudged?: boolean
}

// Each hint is its own polite live region instead of the whole sheet being one:
// the point count, the point list and the buttons change on every tap, so a
// sheet-wide region would re-announce all of them with every status change.
// They stay direct children of the section so the sheet's own spacing rules
// keep applying.
function StatusHint({ children }: { children: ReactNode }) {
  return <p className="route-compact-hint" role="status" aria-live="polite">{children}</p>
}

// The Play listing is a build-time value, not a state: unset (today, #43) keeps
// a failed handoff in 準備中 wording, set turns the same slot into a store link.
const STORE_URL = playStoreUrl()

// The history row names when a route was saved. Date and time both, because a
// rider who commutes saves two same-day routes and "11/23" twice is not a list.
function recentRouteLabel(createdAt: string, language: Language, t: TranslateFn) {
  const date = new Date(createdAt)
  return Number.isNaN(date.getTime()) ? t('route.savedRoute') : formatDateTime(date, language)
}

// An imported track arrives as hundreds of dense points; the planner works in
// waypoints (<=50, <=1km apart), so the file is thinned before it reaches App.
// Reading and parsing stay here, state stays in App.
async function readImportFile(file: File, language: Language) {
  const text = await file.text()
  return decimateToPlannerPoints(parseGpxPoints(text, language), language)
}

export default function RoutePlanner({
  points,
  route,
  routeStatus,
  steps = [],
  notice,
  complete,
  preference = 'recommended',
  alternatives = [],
  alternativesStatus = 'idle',
  summary = { total: 0, blocking: 0, levels: [] },
  detours = [],
  hasDetourPoints = false,
  locating = false,
  recentRoutes = [],
  onRestoreRecent,
  onDeleteRecent,
  onClearRecent,
  onPreferenceChange,
  onFetchAlternatives,
  onSelectAlternative,
  onApplyDetours,
  onUseCurrentLocation,
  onSetEndpoint,
  onUndo,
  onRemove,
  onFinish,
  onResume,
  onReset,
  onReverse,
  onCancel,
  onDownload,
  onShare,
  onCopyLink,
  onImportPoints,
  onImportError,
  routeReports = [],
  unjudged = false,
}: RoutePlannerProps) {
  const { language, t } = useI18n()
  const count = points.length
  const chosen = points.filter((point) => !point.auto).length
  const atLimit = count >= MAX_ROUTE_PLANNER_POINTS
  // Alternatives compare the two points the user chose, so filler waypoints do
  // not disqualify the button the way they would if they counted as points.
  const canPropose = chosen === 2 && !complete
  const routeReady = ['ready', 'fallback'].includes(routeStatus)
  // While the router is working, App's distance is the straight line between
  // the points. Printing it under 線の長さ and then silently swapping in the
  // routed figure gave two different numbers the same label, so the pending
  // state names itself instead.
  const routePending = routeStatus === 'loading'
  const [pace, setPace] = useState('normal')
  const [importing, setImporting] = useState(false)
  const [navNote, setNavNote] = useState<string | null>(null)
  const navNoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  useEffect(() => () => { if (navNoteTimer.current) clearTimeout(navNoteTimer.current) }, [])
  // The clock behind the sunset overlay (#61): both the "today's sunset" line
  // and the arrival comparison read it, so it ticks once a minute and the
  // interval is cleared on unmount. Sun times are computed on the device from
  // the route's start point — the coordinates never leave the browser.
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(id)
  }, [])
  // Cast: estimateSeconds returns null for a zero-length line, and formatDuration
  // renders null as '—' itself; the cast only silences the null in the signature.
  const duration = count > 1 ? formatDuration(estimateSeconds(route.distance, paceKmh(pace)) as number, language) : null
  // Sunset overlay (#61): sun times for the route's start point on the local
  // day of `now`, plus the arrival estimate as now + the same distance/pace
  // figure the sheet already shows. Null sun times (midnight sun / polar
  // night) simply render no line; the app never invents a sunset.
  const startPoint = points[0]
  const sun = count >= 2 && startPoint ? computeSunTimes(now, startPoint.lat, startPoint.lng) : null
  const arrivalSeconds = count > 1 ? estimateSeconds(route.distance, paceKmh(pace)) : null
  const arrival = arrivalSeconds == null ? null : new Date(now.getTime() + arrivalSeconds * 1000)
  const sunLine = sun?.sunset
    ? t('route.sunInfo', {
      sunset: formatTime(sun.sunset, language),
      civilDusk: sun.civilDusk ? formatTime(sun.civilDusk, language) : '—',
      arrival: arrival ? formatTime(arrival, language) : '—',
    })
    : null
  // Past civil dusk is the stronger advisory; neither wording claims the ride
  // is safe, it only says to prepare a light.
  const sunWarn = arrival && sun?.sunset && arrival.getTime() > sun.sunset.getTime()
    ? (sun.civilDusk && arrival.getTime() > sun.civilDusk.getTime() ? 'route.sunWarnCivil' : 'route.sunWarnSunset')
    : null
  const preferenceLabel = t(ROUTE_PREFERENCES.find((option) => option.value === preference)?.labelKey ?? 'pref.recommended')
  // The breakdown uses the same difficulty labels and colors as the map
  // legend, decided by the same helper the sheet's own summary uses; a route
  // with no overlapping reports says so instead of hiding the section.
  // Cast: routeReportLevels' untyped default makes its parameter never[]; the
  // argument is Report[], which the function handles at runtime.
  const routeReportCounts = complete ? routeReportLevels(routeReports as never[]) : []
  // The place-name endpoint fields (#64), rendered twice: directly on the
  // drawing sheet while fewer than two points are chosen, and inside the
  // settings disclosure once the line exists, so start and destination stay
  // editable by name at every step. One element, one geocoder path.
  const placeFields = <div className="route-place-fields">
    <PlaceSearchField label={t('route.placeStart')} placeholder={t('search.placeholder')} selectLabel={t('route.placeSelect')} resultsLabel={t('search.results')} onSelect={(result) => onSetEndpoint?.('start', result)} />
    <PlaceSearchField label={t('route.placeEnd')} placeholder={t('search.placeholder')} selectLabel={t('route.placeSelect')} resultsLabel={t('search.results')} disabled={chosen === 0} disabledReason={t('route.placeEndDisabled')} onSelect={(result) => onSetEndpoint?.('end', result)} />
  </div>
  // The settings disclosure's summary names the place-name fields when they
  // are inside it, so the collapsed row says what opening it reveals.
  const settingsSummary = canPropose
    ? t('route.placesSettingsSummary', { preference: preferenceLabel })
    : chosen > 2
      ? t('route.placesPaceImportSummary')
      : count > 1 ? t('route.paceImportSummary') : t('route.importSummary')
  async function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setImporting(true)
    try {
      onImportPoints?.(await readImportFile(file, language))
    } catch (error) {
      // Call-site cast: catch variables are unknown under strict; the parsers throw Errors.
      onImportError?.((error as Error)?.message || t('route.importFailed'))
    } finally {
      setImporting(false)
    }
  }
  // Handoff to the Android app: the waypoint list travels in the same
  // `points=lat,lng;…` format as the web share link, so one decoder serves both
  // entry points (cycload://route and https://…?route=). A failed scheme open
  // raises no exception in most browsers, so the visibility check is what tells
  // "an app took the foreground" from "nothing happened".
  function handleOpenApp() {
    setNavNote(null)
    try {
      location.href = `cycload://route?points=${encodeRoutePoints(points)}`
    } catch {
      setNavNote(t('route.appMissing'))
      return
    }
    if (navNoteTimer.current) clearTimeout(navNoteTimer.current)
    navNoteTimer.current = setTimeout(() => {
      navNoteTimer.current = null
      if (!document.hidden) setNavNote(STORE_URL ? t('route.appMissingInstall') : t('route.appPending'))
    }, 1500)
  }
  // `complete` marks the finished-route confirmation, which needs the full map
  // height, against the in-progress planner, which must leave map visible.
  return <section className={`route-planner${complete ? ' complete' : ''}`}>
    <button className="flow-sheet-close" onClick={onCancel} aria-label={t('route.close')}><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button>
    {/* The caption labels the task; it no longer counts panels. "02 — ルート"
        above a step "01 出発地点" was two numbering systems on one card, and the
        intro card's list, this sheet and the road instructions each counted a
        different thing. Steps are now the only numbers in the app. */}
    <p className="bh-caption">{complete ? t('route.captionComplete') : t('route.caption')}</p>
    <h2>{complete ? t('route.titleComplete') : t('route.title')}</h2>
    {/* The rail stays on screen when the route is finished, with every step
        done: dropping it made 完成 look like a different screen rather than the
        end of the three steps the user was just walked through. */}
    <FlowSteps steps={steps} label={t('route.steps')} />
    {complete && <>
      <p className="route-step">{t('route.completeNote')}</p>
      {count > 1 && <p className="route-figure">{t('route.statsDistance', { distance: distanceLabel(route.distance, language) })}・{t('route.statsEstimate', { duration })}</p>}
      {/* Sunset line (#61) directly under the distance/time row of the finished panel. */}
      {count > 1 && sunLine && <p className="route-figure">{sunLine}</p>}
      {sunWarn && <p className="route-compact-hint route-sun-warn">{t(sunWarn)}</p>}
      {/* The one answer this panel exists for, above everything the rider can
          scroll to: the actions are pinned to the bottom, and 経路上の報告 sat
          behind them. */}
      {routeReportCounts.length > 0
        ? <div className="route-stats" aria-label={t('route.reportsOnRoute')}><strong>{t('route.reportsOnRouteCount', { count: routeReports.length })}</strong>{routeReportCounts.map(({ level, count: levelCount }) => <span key={level.value}><span className="legend-dot" style={{ background: level.color }} aria-hidden="true" />{t(level.labelKey)} {levelCount}</span>)}</div>
        : <div className="route-stats" aria-label={t('route.reportsOnRoute')}><strong>{unjudged ? t('route.reportsOnRouteNoneScoped') : t('route.reportsOnRouteNone')}</strong></div>}
      <p className="route-compact-hint">{t('route.reportsOnRouteNote')}</p>
    </>}
    {!complete && chosen === 0 && <p className="route-compact-hint">{t('route.hintStart')}</p>}
    {!complete && chosen > 0 && <StatusHint>{routeStatus === 'loading' ? t('route.statusLoading') : routeStatus === 'fallback' ? t('route.statusFallback') : chosen === 1 ? t('route.statusDestination') : t('route.statusVia')}</StatusHint>}
    {!complete && routeStatus === 'too-long' && <StatusHint>{t('route.spacing')}</StatusHint>}
    {!complete && notice && <StatusHint>{notice}</StatusHint>}
    {!complete && atLimit && <StatusHint>{t('route.atLimit')}</StatusHint>}
    {/* Standing where the route starts is the most common case, and its first
        tap is the fiddliest one: this places it without hunting on the map. */}
    {!complete && chosen < 2 && <button className="route-secondary" onClick={() => onUseCurrentLocation?.(chosen === 0 ? 'start' : 'end')} disabled={locating} aria-busy={locating}>{locating ? t('mapActions.locating') : chosen === 0 ? t('route.useLocationStart') : t('route.useLocationEnd')}</button>}
    {/* Start and destination can also be set by place name (#64), through the
        same search field the PlaceSearch sheet uses — one geocoder path, no
        second implementation. While fewer than two points are chosen the fields
        stay visible; the destination needs a start first, so it is disabled
        with the reason in its own status region until then. With two or more
        points the same fields move into the settings disclosure below, so an
        endpoint stays editable by name after the line is drawn. */}
    {!complete && chosen < 2 && placeFields}
    {/* Distance and ride time sit above the report panel: while drawing, how far
        and how long the line is answers "did that land where I meant" faster than
        the report list does, and a phone shows only the top of this sheet. */}
    {/* The drawing stats belong to the drawing step. On the finished panel they
        pushed the one answer the panel exists for — what is on the line — below
        the sticky actions, so the distance and time move to a single mono line
        and the report stat takes the top. */}
    {!complete && count > 0 && <div className="route-stats"><strong>{t('route.statsPoints', { count: chosen })}</strong>{count > chosen && <span>{t('route.statsAuto', { count: count - chosen })}</span>}{count > 1 && <span>{routePending ? t('route.statsDistancePending') : t('route.statsDistance', { distance: distanceLabel(route.distance, language) })}</span>}{count > 1 && <span>{routePending ? t('route.statsEstimatePending') : t('route.statsEstimate', { duration })}</span>}{count > 1 && sunLine && <span>{sunLine}</span>}{!complete && count >= MAX_ROUTE_PLANNER_POINTS - 10 && <span>{t('route.statsLimit', { max: MAX_ROUTE_PLANNER_POINTS })}</span>}</div>}
    {!complete && sunWarn && <p className="route-compact-hint route-sun-warn">{t(sunWarn)}</p>}
    {!complete && count > 0 && <details className="route-collapsible route-suggest-details">
      <summary>{t('route.reportsSummary', { summary: summary.total > 0 ? `${t('route.reportsCount', { count: summary.total })}${summary.blocking > 0 ? t('route.reportsBlocking', { count: summary.blocking }) : ''}` : t('route.reportsNone') })}</summary>
      <div className="route-suggest">
      {summary.total === 0
        ? <p className="route-suggest-empty">{t('route.noOverlap')}</p>
        : <>
          <ul className="route-suggest-list">
            {summary.levels.map((level) => <li key={level.value}>
              <span className="legend-color" style={{ background: level.color }} aria-hidden="true" />
              <span className="route-suggest-label">{t(level.labelKey)} {t('route.reportsCount', { count: level.count })}</span>
            </li>)}
          </ul>
          {detours.length > 0 && <button className="route-secondary" onClick={onApplyDetours}>{t('route.detourMake', { count: detours.length })}</button>}
          {detours.length === 0 && summary.blocking === 0 && <p className="route-suggest-empty">{t('route.detourNotNeeded')}</p>}
          {/* Never claim the line is clear: the router can put it back on the same
              street, so the honest statement is that the detour was applied and
              the report still sits under it. */}
          {detours.length === 0 && summary.blocking > 0 && hasDetourPoints && <p className="route-suggest-empty">{t('route.detourAppliedNote')}</p>}
          {detours.length === 0 && summary.blocking > 0 && !hasDetourPoints && <p className="route-suggest-empty">{t('route.detourImpossible')}</p>}
        </>}
      <p className="route-suggest-empty">{t('route.judgedVisible')}</p>
      </div>
    </details>}
    {count > 0 && <>
      {count > 1 && <details className="route-point-details">
        <summary>{complete ? t('route.pointsConfirm') : t('route.pointsEdit')}</summary>
        <ol className="route-point-list" aria-label={t('route.pointsList')}>
          {points.map((point, index) => <li key={index}>
            <span className="route-point-number">{index + 1}</span>
            <span>{index === 0 ? t('route.pointStart') : index === count - 1 ? t('route.pointEnd') : point.auto ? t('route.pointAuto') : t('route.pointVia')}</span>
            {/* Fillers carry no decision to take back: deleting one only makes
                the expansion put an equivalent filler back. Offering the button
                read as an editing affordance that does nothing. */}
            {!complete && !point.auto && <button onClick={() => onRemove(index)} aria-label={t('route.removePoint', { number: index + 1 })}>{t('common.delete')}</button>}
          </li>)}
        </ol>
      </details>}
      {/* Riding the line home is the same geometry run backwards, so the
          planner already holds everything the swap needs: this is the reverse
          button every cycling route builder carries. */}
      <button className="route-text-button" onClick={() => onReverse?.()} disabled={!complete && count < 2}>{t('route.reverse')}</button>
    </>}
    {!complete && <div className="route-extras">
      {/* The rider's own last three routes, on this device only: the weekly
          commute is one tap instead of two map taps. It sits below the stats
          and the report summary, not above them — a returning rider's list
          pushed 線の長さ and この線の通報 under the sticky footer, so the numbers
          that answer "did that land where I meant" were invisible for exactly
          the people who use the planner most. */}
      {recentRoutes.length > 0 && <section className="route-recent" aria-label={t('route.recent')}>
        <div className="route-recent-head">
          <h3>{t('route.recent')}</h3>
          <button className="route-recent-clear" onClick={onClearRecent}>{t('route.recentClear')}</button>
        </div>
        <ul className="route-recent-list">
          {recentRoutes.map((entry) => {
            const label = recentRouteLabel(entry.createdAt, language, t)
            return <li key={entry.createdAt}>
              <button className="route-recent-open" onClick={() => onRestoreRecent?.(entry.createdAt)} aria-label={t('route.recentOpen', { label, count: entry.points.length })}>
                <span>{label}</span>
                <span className="route-recent-meta">{t('route.recentMeta', { count: entry.points.length, distance: distanceLabel(pathDistanceMeters(entry.points), language) })}</span>
              </button>
              <button className="route-recent-delete" onClick={() => onDeleteRecent?.(entry.createdAt)} aria-label={t('route.recentDelete', { label })}>{t('common.delete')}</button>
            </li>
          })}
        </ul>
      </section>}
      {/* Rare actions live behind one disclosure so the drawing sheet stays
          short: the summary still names the current preference and the import,
          and the fetch button with its results stays outside and visible. */}
      <details className="route-collapsible">
        <summary>{settingsSummary}</summary>
        {/* With the line drawn, the same place-name fields live here (#64):
            chosen >= 2 is exactly when the direct fields above disappear, so
            the disclosure is where start and destination stay changeable by
            name. They sit first — changing an endpoint is the more likely
            action — and the sheet's density above them is untouched. */}
        {chosen >= 2 && placeFields}
        {/* Pace sets only the ride-time estimate, so it is a refinement rather
            than a step: on a phone it used to sit directly above the report
            suggestions and push them out of the visible sheet. */}
        {count > 1 && <label className="route-pace">{t('route.pace')}<select value={pace} onChange={(event) => setPace(event.target.value)} aria-label={t('route.paceLabel')}>{PACE_PROFILES.map((option) => <option key={option.value} value={option.value}>{t('route.paceOption', { label: t(option.labelKey), kmh: option.kmh })}</option>)}</select></label>}
        {canPropose && <fieldset className="route-preference">
          <legend>{t('route.preference')}</legend>
          {ROUTE_PREFERENCES.map((option) => <label key={option.value} className="route-preference-option">
            <input type="radio" name="route-preference" value={option.value} checked={preference === option.value} onChange={() => onPreferenceChange?.(option.value)} />
            <span><strong>{t(option.labelKey)}</strong><small>{t(option.descriptionKey)}</small></span>
          </label>)}
        </fieldset>}
        <button className="route-text-button" onClick={() => fileInput.current?.click()} disabled={importing}>{importing ? t('route.importing') : t('route.import')}</button>
        <input ref={fileInput} type="file" accept=".gpx,application/gpx+xml" className="route-file-input" hidden tabIndex={-1} onChange={handleImportFile} aria-hidden="true" />
      </details>
    </div>}
    {!complete && canPropose && <>
      <button className="route-secondary" onClick={onFetchAlternatives} disabled={alternativesStatus === 'loading'}>{alternativesStatus === 'loading' ? t('route.alternativesLoading') : alternatives.length > 0 ? t('route.alternativesAgain') : t('route.alternatives')}</button>
      {alternativesStatus === 'error' && <StatusHint>{t('route.alternativesError')}</StatusHint>}
      {alternativesStatus === 'too-long' && <StatusHint>{t('route.alternativesTooLong')}</StatusHint>}
      {alternativesStatus === 'ready' && alternatives.length > 0 && <div className="route-alternatives">
        <p className="route-compact-hint">{t('route.alternativesNote')}</p>
        <ol className="route-alternative-list" aria-label={t('route.alternativesList')}>
          {alternatives.map((candidate) => <li key={candidate.rank} className="route-alternative">
            <div className="route-alternative-head">
              {candidate.rank === 0 && <strong className="route-recommended">{t('route.recommended')}</strong>}
              <span>{t('route.candidate', { number: candidate.rank + 1 })}</span>
              <span>{t('route.distanceLabel', { distance: distanceLabel(candidate.distance, language) })}</span>
              <span>{t('route.arterial', { ratio: arterialLabel(candidate.arterialRatio, language) })}</span>
            </div>
            <p className="route-alternative-reason" role="status">{candidate.reason}</p>
            {candidate.hasClosedOverlap && <p className="route-alternative-warn">{t('route.closedOverlap')}</p>}
            <button onClick={() => onSelectAlternative?.(candidate.rank)}>{t('route.showThis')}</button>
          </li>)}
        </ol>
      </div>}
    </>}
    {!complete ? <>
      {/* Step 01 has nothing to undo, clear or finish, so three disabled
          buttons at the bottom of the sheet were dead chrome pointing at a step
          the user had not reached yet. They appear with the first point, which
          is the moment they mean something. */}
      {count > 0 && <div className="route-edit-footer">
        <div className="route-edit-actions">
          <button onClick={onUndo} disabled={count === 0} aria-label={t('route.editUndo')}><span className="label-full">{t('route.editUndo')}</span><span className="label-short">{t('route.editUndoShort')}</span></button>
          <button onClick={onReset} disabled={count === 0} aria-label={t('route.editClear')}><span className="label-full">{t('route.editClear')}</span><span className="label-short">{t('route.editClearShort')}</span></button>
        </div>
        <button className="route-primary" onClick={onFinish} disabled={count < 2 || !routeReady}>{t('route.finish')}</button>
      </div>}
    </> : <>
      {/* One primary, and it is the artifact that works today: a GPX file the
          rider can load on any device offline. アプリでナビ is where this is
          going, but with no Play listing a tap on it ends in 準備中 — so it sits
          below as a labelled secondary, and its fallback is stated before the
          tap instead of after it. Two secondary verbs share a row; 編集を続ける
          is a text link, because "carry this route", "keep a copy of it" and
          "go back to editing" are three different intentions and were six
          buttons of equal weight. */}
      <div className="route-nav-actions">
        <button className="route-primary" onClick={onDownload}>{t('route.download')}</button>
        <div className="route-complete-row">
          <button className="route-secondary" onClick={onShare}>{t('route.share')}</button>
          <button className="route-secondary" onClick={onCopyLink}>{t('route.copyLink')}</button>
        </div>
      </div>
      {/* The handoff sits outside the pinned block: its fallback sentence is two
          lines, and while the app is unpublished it must not hold the pinned
          half of the panel. */}
      <div className="route-app-handoff">
        <button className="route-secondary route-app-link" onClick={handleOpenApp}>{STORE_URL ? t('route.openApp') : t('route.openAppPending')}</button>
        {!STORE_URL && <p className="route-compact-hint">{t('route.appPendingNote')}</p>}
        {navNote && <StatusHint>{navNote}</StatusHint>}
        {/* The store link is the actionable half of the same note, so it sits
            under it and only when a listing exists. */}
        {navNote && STORE_URL && <a className="route-text-button" href={STORE_URL} target="_blank" rel="noopener">{t('route.playStore')}</a>}
      </div>
      {notice && <StatusHint>{notice}</StatusHint>}
      <button className="route-text-button" onClick={onResume}>{t('route.resume')}</button>
      {/* The × is the way back to the map. Finishing the route already wrote it
          to 最近のルート, so the exit no longer discards anything — saying it did
          was the one place the panel contradicted its own save. */}
      <p className="route-compact-hint">{t('route.closeWarning')}</p>
    </>}
  </section>
}
