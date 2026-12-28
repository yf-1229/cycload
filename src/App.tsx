import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import type { MutableRefObject } from 'react'
import type { PaddingOptions } from 'maplibre-gl'
import MapView from './components/MapView.tsx'
import Legend from './components/Legend.tsx'
import NearbyReports from './components/NearbyReports.tsx'
import PopularRoads from './components/PopularRoads.tsx'
import PostFlow from './components/PostFlow.tsx'
import ReportModal from './components/ReportModal.tsx'
import RoutePlanner from './components/RoutePlanner.tsx'
import PlaceSearch from './components/PlaceSearch.tsx'
import RideReport from './components/RideReport.tsx'
import AdSlot from './components/AdSlot.tsx'
import ErrorBoundary from './components/ErrorBoundary.tsx'
import { I18nProvider, useI18n } from './components/I18nProvider.tsx'
import { detectLanguage, setLanguage, translate, writeLanguage } from './lib/i18n.ts'
import { FEEDBACK_URL, USAGE_URL } from './lib/links.ts'
import { resolveHomeAdSlots } from './lib/adsense.ts'
import { markFirstVisitGuideSeen, shouldShowFirstVisitGuide } from './lib/firstVisitGuide.ts'
import { informationPostFlowSteps, rideReportFlowSteps, roadPostFlowSteps, routeFlowSteps } from './lib/flowSteps.ts'
import { getReports, addReport, flagReport, markHelpful, confirmReport, isApiConfigured, fetchReactions, postReaction, deleteReaction, type ReactionPostResult } from './lib/storage.ts'
import type { ReactionEmoji, ReactionGroup } from './lib/reactions.ts'
import { aggregateReports } from './lib/reportAggregation.ts'
import { fetchBicycleRoute, fetchBicycleRouteCandidates, snapPointToRoad } from './lib/bicycleRouting.ts'
import { rankCandidates } from './lib/routeScoring.ts'
import { MAX_ROUTE_PLANNER_POINTS, distanceMeters, pathDistanceMeters } from './lib/distance.ts'
// Two-waypoint taps are enough to draw a route: the run between them is filled
// with waypoints (routeFill) and the reports on the line are turned into detour
// suggestions (routeSuggest). Both are pure and tested without a browser.
import { appendPendingDestination, deleteRoutePoint, expandRoutePoints, insertRoutePoint, insertTapIntoRoute, replaceRoutePoint, reverseRoutePoints, routeEndpointFromSearch, sampleRoutePoints } from './lib/routeFill.ts'
import { extractRideReportCandidates } from './lib/rideLog.ts'
import { detourSuggestions, reportsOnRoute, routeReportSummary } from './lib/routeSuggest.ts'
import { createDebouncer } from './lib/debounce.ts'
import { expandBounds, pointsOutsideBounds } from './lib/mapBounds.ts'
import { canAddRoadPoint, distanceLabel, isRoadReportTooLong } from './lib/routeLimits.ts'
import { parseGpxTrackPoints, routeToGpx } from './lib/gpx.ts'
import { buildShareUrl, decodeRouteParam, encodeRoutePoints } from './lib/routeShare.ts'
import { clearRecentRoutes, readRecentRoutes, removeRecentRoute, saveRecentRoute } from './lib/recentRoutes.ts'
import { copyTextToClipboard, shareRoute } from './lib/share.ts'
import { fetchCycleReference, isReferenceBoundsAllowed, referenceBlockReason } from './lib/cycleReference.ts'
import { fetchStaticReference } from './lib/staticReference.ts'
import type { AnyPoint, Bounds, FlowStep, KeyValueStorage, Language, LatLng, LatLngTuple, PlaceResult, ReferenceRoute, Report, ReportType, RideReportCandidate, RoutePoint, TranslateFn } from './lib/types.ts'
import type { RankedRouteCandidate } from './lib/routeScoring.ts'
import type { RecentRoute } from './lib/recentRoutes.ts'
import type { ReportFormValues } from './components/ReportModal.tsx'

/** The task modes the bottom bar / menu / intro card can open. */
type AppMode = 'road' | 'information' | 'route' | 'ride'

/** What MapView reports through onBoundsChange: padded bounds plus view info. */
type BoundsPayload = Bounds & { zoom: number; center: LatLng }

/** The map operations MapView exposes through mapRef (mirrors MapView's MapFacade). */
interface MapFacade {
  fitBounds: (points: unknown, options?: { maxZoom?: number; animate?: boolean; padding?: PaddingOptions | null }) => void
  flyTo: (point: [number, number], zoom: number) => void
  getZoom: () => number
}

/** The popup operations MapView exposes through mapApiRef (mirrors MapView's MapApi). */
interface MapApi {
  closePopup: () => void
  focusReport: (id: string | number) => boolean
}

/** One entry of the route placement history (see undoRoutePoint). */
type PlacedAction = { kind: 'point'; lat: number; lng: number } | { kind: 'reverse' }

/** A refused placement's reason, as the routeFill helpers return it. */
interface EditRefusal {
  ok: false
  reason?: string
  required?: number
}

/** The options addRouteWaypoint accepts alongside the tapped point. */
interface AddWaypointOptions {
  near?: LatLng
  successNotice?: string
}

// Pausing this long after the last edit is enough to skip requests for edits the
// user immediately undid, without making the line feel stale.
const ROUTE_PLANNER_DEBOUNCE_MS = 400
// First view only: when the initial viewport has no report, widen it this many
// times (×2 each) before accepting that the pilot has nothing nearby. Four
// requests once per page load, never under a user who is panning.
const INITIAL_SEARCH_DEPTH = 3
// A scroll-wheel zoom or a momentum drag ends several times in quick succession.
// Waiting for it to settle keeps one pan to one request and one re-aggregation.
const BOUNDS_DEBOUNCE_MS = 250

// Placement, drag, delete and share all repair their own spacing with fillers,
// so the 1km rule never refuses an edit the rider is halfway through: the
// 50-point budget is the only refusal left, and every refusal names what it
// would have taken and what to do instead. Point numbers are 1-based, matching
// the labels in the planner's point list.
const routeTooLongNotice = (required: number | undefined, t: TranslateFn) => t('route.tooLong', { required, max: MAX_ROUTE_PLANNER_POINTS })
// A suggestion this close to a waypoint the user already has is the same detour
// asked twice, which is how one press turned into a stack of points.
const DETOUR_DUPLICATE_METERS = 60
// Errors the user has to notice stay on screen longer than the success toast.

// Storage can throw during the first render (blocked partitions, embedded
// webviews) and there is no error boundary, so a throw here means a white screen.
function readPreference(key: string, fallback: string | null): string | null {
  try { return localStorage.getItem(key) ?? fallback } catch { return fallback }
}

function writePreference(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* Ignore unavailable storage. */ }
}

// The first-visit guide's decision lives in src/lib/firstVisitGuide.js so the
// tests can pin it; here it just gets the real (possibly blocked) storage.
function getLocalStorage(): KeyValueStorage | null {
  try { return localStorage } catch { return null }
}

// The empty-viewport card is an introduction, not chrome. Its dismissal lasts
// for the tab (a reload included), and a new visit gets the introduction back:
// sessionStorage is the one store with exactly that lifetime, and it throws in
// the same places localStorage does, so both helpers swallow it.
const EMPTY_HIDDEN_KEY = 'cycload_empty_hidden'

function readSessionFlag(key: string) {
  try { return sessionStorage.getItem(key) === '1' } catch { return false }
}

function writeSessionFlag(key: string) {
  try { sessionStorage.setItem(key, '1') } catch { /* Ignore unavailable storage. */ }
}

interface LanguageSwitchProps {
  language: Language
  onChange: (next: Language) => void
  t: TranslateFn
  className?: string
}

function LanguageSwitch({ language, onChange, t, className = '' }: LanguageSwitchProps) {
  return <div className={`lang-switch ${className}`.trim()} role="group" aria-label={t('lang.group')}>
    <button type="button" aria-pressed={language === 'ja'} aria-label={t('lang.switchJa')} onClick={() => onChange('ja')}>JA</button>
    <button type="button" aria-pressed={language === 'en'} aria-label={t('lang.switchEn')} onClick={() => onChange('en')}>EN</button>
  </div>
}

/**
 * Language lives here, above the provider, so the whole app re-renders from
 * one switch. The initial value follows the URL, then the saved choice, then
 * the system language; `setLanguage` also seeds the pure helpers (storage,
 * gpx, routeShare) that cannot read React context.
 */
export default function App() {
  const [language, setLanguageState] = useState<Language>(() => {
    const detected = detectLanguage()
    setLanguage(detected)
    return detected
  })
  useEffect(() => {
    setLanguage(language)
    document.documentElement.lang = language
    document.title = translate('meta.title', {}, language)
  }, [language])
  function changeLanguage(next: Language) {
    writeLanguage(next)
    setLanguageState(next)
  }
  return <I18nProvider language={language}>
    <AppInner language={language} onLanguageChange={changeLanguage} />
  </I18nProvider>
}

interface AppInnerProps {
  language: Language
  onLanguageChange: (next: Language) => void
}

function AppInner({ language, onLanguageChange }: AppInnerProps) {
  const { t } = useI18n()
  const [locating, setLocating] = useState(false)
  const [reports, setReports] = useState<Report[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [viewBounds, setViewBounds] = useState<Bounds | null>(null)
  const [viewCenter, setViewCenter] = useState<LatLng | null>(null)
  // 道のリアクション（👍/✗）の集計グループ。App が握って MapView に渡す
  // （MapView は渡されない場合だけ自分で取得する設計）。
  const [reactionGroups, setReactionGroups] = useState<ReactionGroup[]>([])
  const [reactionsLoading, setReactionsLoading] = useState(false)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [mode, setMode] = useState<AppMode | null>(null)
  // Place search is a task like the others: one sheet, one exit.
  const [searchOpen, setSearchOpen] = useState(false)
  const [selectedPoints, setSelectedPoints] = useState<LatLng[]>([])
  const [roadGeometry, setRoadGeometry] = useState<LatLngTuple[]>([])
  const [routeStatus, setRouteStatus] = useState('idle')
  const [plannerRoute, setPlannerRoute] = useState<LatLngTuple[]>([])
  const [plannerRouteStatus, setPlannerRouteStatus] = useState('idle')
  const [plannerPoints, setPlannerPoints] = useState<RoutePoint[]>([])
  const [routeComplete, setRouteComplete] = useState(false)
  const [plannerPreference, setPlannerPreference] = useState('recommended')
  const [plannerAlternatives, setPlannerAlternatives] = useState<RankedRouteCandidate[]>([])
  const [alternativesStatus, setAlternativesStatus] = useState('idle')
  const [reportType, setReportType] = useState<ReportType>('road')
  const [showModal, setShowModal] = useState(false)
  const [showThanks, setShowThanks] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [plannerNotice, setPlannerNotice] = useState('')
  // A destination picked from the search sheet before any start exists (#77):
  // held until a start is set, then appended to the route's end.
  const [pendingDestination, setPendingDestination] = useState<PlaceResult | null>(null)
  // The rider's last three routes, kept on this device only. Read once on
  // mount; the module tolerates storage being unavailable.
  const [recentRoutes, setRecentRoutes] = useState(() => readRecentRoutes())
  const [snapping, setSnapping] = useState(false)
  const [alertMessage, setAlertMessage] = useState('')
  const [initialSearched, setInitialSearched] = useState(false)
  const [showIntro, setShowIntro] = useState(() => shouldShowFirstVisitGuide(getLocalStorage()))
  // Bumped when the guide's 近くの報告を見る is used: the legend (and with it
  // the nearby list) only mounts once the intro closes, so the request is a
  // counter the list reacts to rather than a direct call into its state.
  const [nearbyOpenSignal, setNearbyOpenSignal] = useState(0)
  const [emptyDismissed, setEmptyDismissed] = useState(() => readSessionFlag(EMPTY_HIDDEN_KEY))
  // After-ride report (#67): the ride-log candidates stay on the device; only
  // the candidate the user picks is posted through the road flow. `null` means
  // no file has been read yet, `[]` means a file was read and had no candidates.
  const [rideCandidates, setRideCandidates] = useState<RideReportCandidate[] | null>(null)
  const [rideImporting, setRideImporting] = useState(false)
  const [rideError, setRideError] = useState('')
  const [darkMode, setDarkMode] = useState(() => readPreference('cycload_theme', null) === 'dark' || (readPreference('cycload_theme', null) === null && matchMedia('(prefers-color-scheme: dark)').matches))
  // Manual AdSense slots for the home page (docs/adsense.md), resolved once from
  // the build-time env: a null slot renders the PR fallback instead of an ad.
  const homeAdSlots = useMemo(() => resolveHomeAdSlots(), [])
  // The theme class belongs on <html>, not on a wrapper: the tokens must resolve
  // for body too, or text that only inherits (the brand pill's h1) stays ink on
  // a dark chip. index.html applies the same class before first paint.
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', darkMode ? '#0a0a0a' : '#f5f5f5')
  }, [darkMode])
  // OSM参照レイヤー(テスト用)。reportsとは完全分離:集約・採点・投稿に混ぜない。
  // デフォルトONだと初回表示からOverpassへ飛ぶため、OFF開始にして
  // 利用者が「狭い範囲で試す」ときだけ取得する。
  const [showReference, setShowReference] = useState(false)
  const [showCoverage, setShowCoverage] = useState(false)
  // Level filters are a reading aid, not a data claim: hiding a level hides
  // nothing from the loaded reports, and the legend says so in words.
  const [hiddenLevels, setHiddenLevels] = useState<number[]>([])
  const toggleLevel = (value: number) => setHiddenLevels((hidden) => (hidden.includes(value)
    ? hidden.filter((entry) => entry !== value)
    : [...hidden, value]))
  const [referenceRoutes, setReferenceRoutes] = useState<ReferenceRoute[]>([])
  const [referenceStatus, setReferenceStatus] = useState('idle')
  const [referenceError, setReferenceError] = useState('')
  const [referenceDetail, setReferenceDetail] = useState('standard')
  const [referenceFetchedAt, setReferenceFetchedAt] = useState<number | null>(null)
  const [referenceTruncated, setReferenceTruncated] = useState(false)
  const [viewZoom, setViewZoom] = useState<number | null>(null)
  const routeRequest = useRef(0)
  const roadAbort = useRef<AbortController | null>(null)
  const plannerRouteRequest = useRef(0)
  const plannerRoadAbort = useRef<AbortController | null>(null)
  const alternativesRequest = useRef(0)
  const alternativesAbort = useRef<AbortController | null>(null)
  // Set when an adopted candidate already is the route, so the waypoint change
  // it caused does not spend a request re-deriving a different line.
  const adoptedPlannerLine = useRef(false)
  const reportRequest = useRef(0)
  const reactionRequest = useRef(0)
  // Cleared once the first view has settled (with or without reports): only that
  // first lookup widens itself, so a later pan keeps the bounds the user chose.
  const initialLookup = useRef(true)
  const informationRequest = useRef(0)
  const referenceRequest = useRef(0)
  const referenceAbort = useRef<AbortController | null>(null)
  const mapRef = useRef<MapFacade | null>(null) as MutableRefObject<MapFacade | null>
  // MapView exposes the one operation the nearby list needs (fly to a report
  // and open its popup) through this ref, so App never reaches into the map
  // engine.
  const mapApiRef = useRef<MapApi | null>(null) as MutableRefObject<MapApi | null>
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const firstMenuItemRef = useRef<HTMLButtonElement>(null)
  // The top-bar search button (#68) and where the search sheet was opened from:
  // 'bar' when the top-bar button did, so closeSearch can return focus to it.
  const searchButtonRef = useRef<HTMLButtonElement>(null)
  const searchOpenerRef = useRef<'bar' | null>(null)
  const searchOpenedRef = useRef(false)
  // The control the report form returns focus to: この区間で決定 for a road (the
  // form is that flow's second step), the sheet's close button for a place
  // (there is no other control to land on).
  const postSheetRef = useRef<HTMLButtonElement>(null)
  // Where each task begins. The sheet and the bar are different mounts, so a
  // task that ends by unmounting its sheet leaves focus inside a vanished
  // subtree and the next Tab restarts at the skip link — which reads as "the app
  // went home" rather than "the task closed". Ending a task therefore hands
  // focus back to the button that started it.
  const modeTriggers = useRef<Partial<Record<AppMode, HTMLButtonElement | null>>>({})
  const pendingTrigger = useRef<AppMode | null>(null)
  const informationButton = useRef<HTMLButtonElement>(null)
  const roadButton = useRef<HTMLButtonElement>(null)
  // The route's action history, newest last: either a placement
  // ({ kind: 'point', lat, lng }) or a direction swap ({ kind: 'reverse' }).
  // Undo reverts the newest action it can still apply — the point it placed,
  // wherever it landed, or the swap by swapping back — and falls back to the
  // historical tail-drop once the history is stale or empty. Editing flows
  // that move or remove existing waypoints clear it, because positions no
  // longer name the same intent.
  const placedStack = useRef<PlacedAction[]>([])
  const displayedRoute = useMemo(
    () => plannerRouteStatus === 'ready' ? plannerRoute : plannerPoints.map(({ lat, lng }): LatLngTuple => [lat, lng]),
    [plannerPoints, plannerRoute, plannerRouteStatus],
  )
  const manualRoute = useMemo(() => ({    points: displayedRoute,
    distance: pathDistanceMeters(displayedRoute),
  }), [displayedRoute])
  // Road reports that stay on the drawn route, judged with the same corridor
  // test the suggestion panel uses, so the finished panel and the live sheet can
  // never disagree about what sits on the line. The planner line itself is not
  // report-penalized (the bicycle router has no report data), so this count is
  // what tells the rider what awaits on the line — and what the アプリでナビ
  // handoff recalculates around through the Worker.
  // Coverage note: reports are fetched by the visible map bounds, so a route
  // disappearing past the viewport edge is judged only for the visible part.
  const routeReports = useMemo(() => {
    if (mode !== 'route' || !routeComplete || displayedRoute.length < 2) return []
    return reportsOnRoute(displayedRoute, reports, { minDifficulty: 0 }).map((item) => item.report)
  }, [mode, routeComplete, displayedRoute, reports])
  // Whether the finished panel's "reports on the route" answer is partial: a
  // route whose line leaves the loaded viewport was only judged where it was
  // visible, and 「経路上の報告 なし」 over an unjudged half is the one sentence
  // this product must never get wrong. The stat names its own scope instead.
  const routeUnjudged = useMemo(() => {
    if (displayedRoute.length < 2) return false
    return pointsOutsideBounds(displayedRoute, viewBounds)
  }, [displayedRoute, viewBounds])
  // The settled-empty state: searched, finished loading, no error, nothing here,
  // and no task or intro covering the card. Named so the card and its actions
  // can never disagree about whether they are showing. Coverage is sparse, so
  // panning into unreported ground raises this card again and again; a rider who
  // has read it once can dismiss it for the rest of the session rather than
  // paying for the introduction at every pan. An alert outranks it: the message
  // is transient and must be read, and on a 320px-tall landscape phone the two
  // together do not fit above the legend.
  const emptyVisible = initialSearched && !loading && !loadError && reports.length === 0 && !showIntro && !mode && !emptyDismissed && !alertMessage
  // The waypoints the user actually chose. Filler points inserted by the tap
  // expander or by an adopted alternative are the router's business, not
  // decisions, so the two-point features (alternatives, preference) key off
  // this list: they compare the chosen start and goal.
  const userPoints = useMemo(() => plannerPoints.filter((point) => !point.auto), [plannerPoints])
  // What the reports already loaded for this viewport say about the drawn line,
  // and where a detour could go. Same overlap test as the map, no request.
  const routeSummary = useMemo(() => routeReportSummary(displayedRoute, reports), [displayedRoute, reports])
  // A suggestion that already has a waypoint on it is not re-offered: the router
  // answered the request and put the line back on the same street, so pressing
  // よける案を作る again would stack another pair of points on the same spot
  // until the 50-point cap, which is the opposite of an easy route. The panel
  // says so instead of going quiet.
  const detours = useMemo(() => {
    if (mode !== 'route' || routeComplete) return []
    return detourSuggestions(displayedRoute, reports)
      .filter((suggestion) => plannerPoints.every((point) => distanceMeters(point, suggestion.point) > DETOUR_DUPLICATE_METERS))
  }, [mode, routeComplete, displayedRoute, reports, plannerPoints])
  const hasDetourPoints = useMemo(() => plannerPoints.some((point) => point.detour), [plannerPoints])
  // Coarse pointers (phones, tablets) now place with a tap, same as fine
  // pointers; only the wording differs, because touch also needs to be told
  // that dragging still moves the map.
  const coarsePointer = useMemo(
    () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches,
    [],
  )
  // The step rail is derived from state that already exists, so the sheet and
  // the form can never disagree about where the user is. Kept in one place:
  // the rail is the app's only progress indicator, and two computations of it
  // would drift the moment one of them gained a case.
  const roadSteps = useMemo(
    () => roadPostFlowSteps({ points: selectedPoints.length, ready: ['ready', 'fallback'].includes(routeStatus) }, t),
    [selectedPoints.length, routeStatus, t],
  )
  const informationSteps = useMemo(
    () => informationPostFlowSteps({ placed: selectedPoints.length > 0 }, t),
    [selectedPoints.length, t],
  )
  const routeSteps = useMemo(
    () => routeFlowSteps({ chosen: plannerPoints.filter((point) => !point.auto).length, ready: ['ready', 'fallback'].includes(plannerRouteStatus), complete: routeComplete }, t),
    [plannerPoints, plannerRouteStatus, routeComplete, t],
  )
  // The ride-log rail covers only the candidate list; picking a candidate hands
  // over to the road posting flow, whose rail takes over from there.
  const rideSteps = useMemo(() => rideReportFlowSteps(t), [t])

  // onAnimationEnd never fires when animations are disabled, which would leave a
  // full-screen overlay covering the map.
  useEffect(() => {
    if (!showThanks) return
    const timer = setTimeout(() => setShowThanks(false), 2400)
    return () => clearTimeout(timer)
  }, [showThanks])


  // The menu is a lightweight popover: focus the first item on open, Escape
  // closes and returns focus to the trigger. Outside taps are caught by the
  // transparent scrim (pointer-only; keyboard users use Escape).
  useEffect(() => {
    if (!menuOpen) return
    firstMenuItemRef.current?.focus()
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') { setMenuOpen(false); menuButtonRef.current?.focus() }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [menuOpen])

  // Shared route links (?route=lat,lng;...) open straight into the planner.
  // Snapped geometry is re-derived, so the link only carries waypoints.
  // A refused link still leaves the map usable, but it says why: silently
  // doing nothing is indistinguishable from a link that carried no route, and
  // the visitor's only cue would be that the planner never opened.
  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get('route')
    if (!raw) return
    try {
      setPlannerPoints(decodeRouteParam(raw, language))
      setMode('route')
      setShowIntro(false)
    } catch (error) {
      // RangeError carries a message written for the visitor; anything else is
      // a real fault and stays out of the UI.
      if (error instanceof RangeError) setAlertMessage(error.message)
    }
  }, [])

  const loadReports = useCallback(async (bounds: Bounds | null, cursor: string | null = null, depth = 0) => {
    if (!bounds) return
    const requestId = ++reportRequest.current
    setLoading(true)
    setLoadError(false)
    try {
      // Cast: getReports' untyped destructured parameter only admits `limit`;
      // bounds/cursor are accepted at runtime (its tests pin that).
      const data = await getReports({ bounds, cursor } as { limit?: number })
      if (requestId !== reportRequest.current) return
      // The first view is the one place that looks past what the map shows: an
      // empty viewport on arrival would read as an empty product. Each miss
      // doubles the box, and the found reports are fitted into view afterwards,
      // so the widening ends with them on screen rather than loaded off-screen.
      if (!cursor && initialLookup.current && depth < INITIAL_SEARCH_DEPTH && data.reports.length === 0) {
        return loadReports(expandBounds(bounds, 2), null, depth + 1)
      }
      if (initialLookup.current) {
        initialLookup.current = false
        setInitialSearched(true)
      }
      // The found reports are fitted into view, so the widening ends with them
      // on screen rather than loaded off-screen.
      if (depth > 0 && !cursor && data.reports.length > 0) {
        const found = data.reports
          .map((report: Report): LatLngTuple => [Number(report.start_lat ?? report.lat), Number(report.start_lng ?? report.lng)])
          .filter(([lat, lng]: LatLngTuple) => Number.isFinite(lat) && Number.isFinite(lng))
        if (found.length > 0) mapRef.current?.fitBounds(found, { maxZoom: 15, animate: false })
      }
      setReports((current) => aggregateReports(cursor ? [...current.flatMap((report) => report.source_reports || [report]), ...data.reports] : data.reports).aggregatedReports)
      setNextCursor(data.next_cursor)
    } catch (err) {
      console.error('レポートの読み込みに失敗しました:', err)
      setLoadError(true)
      // A failed first lookup settles here too: otherwise every later pan would
      // retry the whole widening sequence against a broken API.
      if (initialLookup.current) { initialLookup.current = false; setInitialSearched(true) }
    }
    finally { if (requestId === reportRequest.current) setLoading(false) }
  }, [])
  const moveEnd = useMemo(() => createDebouncer(BOUNDS_DEBOUNCE_MS), [])
  useEffect(() => () => moveEnd.cancel(), [moveEnd])

  // 道のリアクション（👍/✗）の取得。報告取得と同じく表示範囲パンのデバウンスに乗せ、
  // リクエスト番号で古い応答を捨てる（loadReports と同じ流儀）。失敗時は次のパンで拾う。
  const viewBoundsRef = useRef<Bounds | null>(null)
  const loadReactions = useCallback(async (bounds: Bounds | null) => {
    if (!bounds) return
    const requestId = ++reactionRequest.current
    setReactionsLoading(true)
    try {
      const page = await fetchReactions(bounds)
      if (requestId !== reactionRequest.current) return
      setReactionGroups(page.reactions)
    } catch (err) {
      console.error('リアクションの読み込みに失敗しました:', err)
    } finally {
      if (requestId === reactionRequest.current) setReactionsLoading(false)
    }
  }, [])
  // MapView の投稿/取り消し後に呼ばれる再取得導線。最新の表示範囲を ref から読む
  // （state を依存に入れるとコールバックが作り直されてしまうため）。
  const handleReactionsMutated = useCallback(() => { void loadReactions(viewBoundsRef.current) }, [loadReactions])
  // ピッカー/ポップアップからの投稿・取り消しはそのまま storage 層へ流す。
  // 成功後の再取得は MapView が onReactionsMutated 経由で App に依頼する。
  const handlePostReaction = useCallback(async (emoji: ReactionEmoji, geometry: LatLngTuple[], hcaptchaToken = ''): Promise<ReactionPostResult> => {
    return postReaction(emoji, geometry, hcaptchaToken)
  }, [])
  const handleDeleteReaction = useCallback(async (segmentKey: string) => {
    await deleteReaction(segmentKey)
  }, [])
  // 「近くの人気の道」パネルのタップ: 区間の中心へ地図を移動する。
  const focusReaction = useCallback((group: ReactionGroup) => {
    mapRef.current?.flyTo([group.center_lng, group.center_lat], Math.max(mapRef.current.getZoom(), 16))
  }, [])

  const loadReference = useCallback(async (bounds: Bounds | null, zoom: number | null, enabled: boolean) => {
    if (!enabled) return
    if (!bounds) return
    // ズーム不足・広域はリクエスト自体出さない。Overpass保護のため。
    // 静的データ(public/data/bike-extra.geojson)も同じゲートに従う。
    // zoom は null もあり得るが、lib 側は Number.isFinite で null を弾く前提のためキャストで通す。
    if (!isReferenceBoundsAllowed(bounds, zoom as number)) {
      referenceAbort.current?.abort()
      setReferenceRoutes([])
      setReferenceError('')
      setReferenceDetail('standard')
      setReferenceFetchedAt(null)
      setReferenceTruncated(false)
      setReferenceStatus(referenceBlockReason(bounds, zoom as number))
      return
    }
    const requestId = ++referenceRequest.current
    referenceAbort.current?.abort()
    const controller = new AbortController()
    referenceAbort.current = controller
    setReferenceStatus('loading')
    setReferenceError('')
    // 先に静的データ(ローカル・数十KB)を即描画し、遅いOverpassを待たせない。
    // 以前はPromise.allでOSM待ちが静的表示をブロックしていた。
    let staticRoutes: ReferenceRoute[] = []
    try {
      staticRoutes = await fetchStaticReference(bounds, { signal: controller.signal })
    } catch (error) {
      // Call-site cast: catch variables are unknown under strict; aborts carry .name.
      if ((error as Error)?.name === 'AbortError') return
      staticRoutes = []
    }
    if (requestId !== referenceRequest.current || controller.signal.aborted) return
    if (staticRoutes.length) {
      setReferenceRoutes(staticRoutes)
      setReferenceFetchedAt(Date.now())
      // OSM取得中も静的は見せたままにする。statusはloadingのまま。
    }
    try {
      const osmResult = await fetchCycleReference(bounds, { signal: controller.signal, zoom: zoom as number })
      if (requestId !== referenceRequest.current || controller.signal.aborted) return
      const merged = [...staticRoutes, ...osmResult.routes]
      setReferenceRoutes(merged)
      setReferenceError('')
      setReferenceDetail(osmResult.detail || 'standard')
      setReferenceFetchedAt(Date.now())
      // D1 が上限で切った場合、黙って欠けさせない（凡例に「一部のみ」を出す）。
      setReferenceTruncated(osmResult.truncated === true)
      setReferenceStatus(merged.length ? 'ready' : 'empty')
    } catch (error) {
      if (requestId !== referenceRequest.current || controller.signal.aborted) return
      if (error instanceof RangeError) {
        setReferenceRoutes([])
        setReferenceError('')
        setReferenceDetail('standard')
        setReferenceFetchedAt(null)
        setReferenceTruncated(false)
        setReferenceStatus(referenceBlockReason(bounds, zoom as number))
        return
      }
      if ((error as Error)?.name === 'AbortError') return
      console.error('自転車参照の取得に失敗しました:', error)
      // OSM失敗時も静的は残す。静的があればready扱いで線を消さない。
      if (staticRoutes.length) {
        setReferenceRoutes(staticRoutes)
        setReferenceError(`${(error as Error)?.message || ''}${t('reference.osmFailedStatic')}`)
        setReferenceDetail('standard')
        setReferenceFetchedAt(Date.now())
        setReferenceTruncated(false)
        setReferenceStatus('ready')
        return
      }
      setReferenceRoutes([])
      setReferenceDetail('standard')
      setReferenceFetchedAt(null)
      setReferenceTruncated(false)
      setReferenceError((error as Error)?.message || '')
      setReferenceStatus('error')
    }
  }, [])

  // showReferenceの最新値をdebouncedコールバックから読むためのref。
  // stateを直接依存に入れるとdebouncerが作り直されてパン毎に逃すため。
  const showReferenceRef = useRef(showReference)
  useEffect(() => { showReferenceRef.current = showReference }, [showReference])

  // MapViewは {south,west,north,east,zoom} を1オブジェクトで渡す。
  // reports取得は従来通りboundsで動き、参照レイヤーだけzoomも使う。
  const handleBoundsChange = useCallback((next: BoundsPayload | null) => {
    const { zoom, center, ...bounds } = (next || {}) as BoundsPayload
    viewBoundsRef.current = bounds
    moveEnd.schedule(() => { setViewBounds(bounds); setViewZoom(zoom ?? null); setViewCenter(center ?? null); loadReports(bounds); loadReactions(bounds); loadReference(bounds, zoom, showReferenceRef.current) })
  }, [loadReports, loadReactions, loadReference, moveEnd])
  const focusReport = useCallback((report: Report) => mapApiRef.current?.focusReport(report.id), [])

  function toggleReference() {
    const next = !showReference
    setShowReference(next)
    showReferenceRef.current = next
    if (!next) {
      referenceRequest.current++
      referenceAbort.current?.abort()
      setReferenceRoutes([])
      setReferenceError('')
      setReferenceDetail('standard')
      setReferenceFetchedAt(null)
      setReferenceStatus('idle')
      return
    }
    // ONにした直後に現在の表示範囲で取得する。ズーム不足なら案内だけ出す。
    if (viewBounds) loadReference(viewBounds, viewZoom, true)
  }

  async function updateRoadRoute(points: LatLng[]) {
    const requestId = ++routeRequest.current
    roadAbort.current?.abort()
    if (points.length < 2) { setRoadGeometry([]); setRouteStatus('idle'); return }
    const controller = new AbortController()
    roadAbort.current = controller
    setRouteStatus('loading')
    try {
      const route = await fetchBicycleRoute(points, { signal: controller.signal })
      if (requestId !== routeRequest.current || controller.signal.aborted) return
      if (!route) throw new Error('route not found')
      setRoadGeometry(route)
      // The Worker caps the geometry it stores, so a road that bends further than
      // its waypoints suggest has to be refused here, not after the user confirms.
      setRouteStatus(isRoadReportTooLong(route) ? 'too-long' : 'ready')
    } catch (error) {
      if (requestId !== routeRequest.current || controller.signal.aborted) return
      if (error instanceof RangeError) {
        setRoadGeometry([])
        setRouteStatus('too-long')
      } else {
        console.error('道路ルートの取得に失敗しました:', error)
        setRoadGeometry(points.map(({ lat, lng }: LatLng): LatLngTuple => [lat, lng]))
        setRouteStatus('fallback')
      }
    }
  }

  async function updatePlannerRoute(points: LatLng[]) {
    const requestId = ++plannerRouteRequest.current
    plannerRoadAbort.current?.abort()
    if (points.length < 2) { setPlannerRoute([]); setPlannerRouteStatus('idle'); return }
    const controller = new AbortController()
    plannerRoadAbort.current = controller
    setPlannerRouteStatus('loading')
    try {
      // The planned line is drawn by routing the waypoints the user actually
      // chose. The filler points that keep the share payload inside 1km are a
      // property of the stored list, not of the shape: routing through them made
      // the router visit each filler in turn, snapping every one to the nearest
      // street and turning an 8.3km line into a 15km zig-zag that left and
      // returned to the same road. `allowSparse` is what lets two taps on
      // opposite sides of town reach the router as one straight intent.
      const route = await fetchBicycleRoute(points, { signal: controller.signal, allowSparse: true })
      if (requestId !== plannerRouteRequest.current || controller.signal.aborted) return
      if (!route) throw new Error('route not found')
      setPlannerRoute(route)
      setPlannerRouteStatus('ready')
    } catch (error) {
      if (requestId !== plannerRouteRequest.current || controller.signal.aborted) return
      if (error instanceof RangeError) {
        setPlannerRoute([])
        setPlannerRouteStatus('too-long')
      } else {
        console.error('描画ルートの取得に失敗しました:', error)
        setPlannerRoute(points.map(({ lat, lng }: LatLng): LatLngTuple => [lat, lng]))
        setPlannerRouteStatus('fallback')
      }
    }
  }

  useEffect(() => {
    if (mode !== 'route') {
      plannerRouteRequest.current++
      plannerRoadAbort.current?.abort()
      alternativesRequest.current++
      alternativesAbort.current?.abort()
      setPlannerRoute([])
      setPlannerRouteStatus('idle')
      setPlannerAlternatives([])
      setAlternativesStatus('idle')
      return
    }
    if (adoptedPlannerLine.current) {
      adoptedPlannerLine.current = false
      return
    }
    // Placing or dragging several points in a row only needs the final shape, so
    // wait for the user to pause instead of firing a request per change, and stop
    // any request already in flight the moment the shape changes again.
    const timer = setTimeout(() => updatePlannerRoute(userPoints), ROUTE_PLANNER_DEBOUNCE_MS)
    return () => { clearTimeout(timer); plannerRoadAbort.current?.abort() }
  }, [mode, userPoints])

  // Auto-proposal is button-triggered, not per-keystroke: one proxy request
  // returns both shapes and counts as one rate-limit row. Re-ranking on
  // preference change or newly loaded reports needs no new request.
  async function fetchPlannerAlternatives() {
    // OSRM only answers with alternatives for a two-coordinate request, so this
    // asks about the start and goal the user chose. The pair may be more than
    // 1km apart on a real trip, which is why allowSparse is set: the reply is
    // geometry, and adopting it re-samples legal waypoints.
    if (userPoints.length !== 2 || routeComplete) return
    const requestId = ++alternativesRequest.current
    alternativesAbort.current?.abort()
    const controller = new AbortController()
    alternativesAbort.current = controller
    setAlternativesStatus('loading')
    try {
      const candidates = await fetchBicycleRouteCandidates([userPoints[0], userPoints[1]], { signal: controller.signal, allowSparse: true })
      if (requestId !== alternativesRequest.current || controller.signal.aborted) return
      if (candidates.length === 0) throw new Error('no alternative route')
      setPlannerAlternatives(rankCandidates(candidates, reports, plannerPreference, referenceRoutes, language))
      setAlternativesStatus('ready')
    } catch (error) {
      if (requestId !== alternativesRequest.current || controller.signal.aborted) return
      if (error instanceof RangeError) {
        setPlannerAlternatives([])
        setAlternativesStatus('too-long')
      } else {
        console.error('代替ルートの取得に失敗しました:', error)
        setPlannerAlternatives([])
        setAlternativesStatus('error')
      }
    }
  }

  function changePlannerPreference(next: string) {
    setPlannerPreference(next)
    // Re-rank locally when candidates are already on screen; no new request.
    setPlannerAlternatives((current) => {
      if (!current || current.length === 0) return current
      const plain = current.map(({ overlaps, avoidCount, closedCount, penalty, distance, arterialRatio, hasClosedOverlap, referenceBonus, referenceMeters, rank, reason, ...rest }) => rest)
      // rankCandidates re-scores from reports, so pass the stored plain shapes.
      // The stored items already carry points/steps/summary; re-scoring keeps
      // overlap counts consistent with the latest viewport reports.
      return rankCandidates(plain, reports, next, referenceRoutes, language)
    })
  }

  // Newly loaded viewport reports or reference lines change what "overlaps"
  // means, so re-score the on-screen pair locally instead of spending another
  // router request.
  useEffect(() => {
    if (alternativesStatus !== 'ready' || plannerAlternatives.length === 0) return
    setPlannerAlternatives((current) => {
      if (!current || current.length === 0) return current
      const plain = current.map(({ overlaps, avoidCount, closedCount, penalty, distance, arterialRatio, hasClosedOverlap, referenceBonus, referenceMeters, rank, reason, ...rest }) => rest)
      return rankCandidates(plain, reports, plannerPreference, referenceRoutes, language)
    })
    // Re-score only: plannerAlternatives itself is the output, not an input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reports, referenceRoutes])

  function selectPlannerAlternative(rank: number) {
    const chosen = plannerAlternatives.find((item) => item.rank === rank) || plannerAlternatives[rank]
    if (!chosen) return
    // The candidate is resolved geometry, so adopting it means turning it back
    // into planner waypoints: the two ends stay the user's own points and the
    // rest are filler. Without that, editing, sharing and the app handoff would
    // keep working on the two endpoint points while the sheet showed a shape
    // they no longer describe.
    const sampled = sampleRoutePoints(chosen.points)
    if (!sampled.ok) {
      setPlannerNotice(t('route.sampleTooLong'))
      return
    }
    const adopted = sampled.points.map((point, index) => ({ ...point, auto: index !== 0 && index !== sampled.points.length - 1 }))
    plannerRouteRequest.current++
    plannerRoadAbort.current?.abort()
    // The chosen shape is already the answer, so the re-route the waypoint
    // change would trigger is skipped: routing through 40 sampled points can
    // land on a different road than the one the user just picked.
    adoptedPlannerLine.current = true
    placedStack.current.length = 0
    setPlannerPoints(adopted)
    setPlannerRoute(chosen.points)
    setPlannerRouteStatus('ready')
    setPlannerNotice('')
  }

  // A tap or a dropped line-handle becomes a waypoint at its cheapest place in
  // the existing line, so the user can build via-points mid-route the way
  // Komoot/RideWithGPS-style planners do — tap (or pull the line) onto the
  // stretch they mean. The 50-point cap still decides whether it fits, and
  // re-expansion keeps every gap legal however far it sat from its new
  // neighbours.
  function addRouteWaypoint(latlng: LatLng, { near, successNotice = '' }: { near?: LatLng; successNotice?: string } = {}) {
    if (routeComplete) return
    // A tap that creates the first user waypoint while a searched destination
    // is pending is the start being set, so the pending destination follows it (#77).
    const createdStart = pendingDestination !== null && !plannerPoints.some((point) => !point.auto)
    const inserted = insertTapIntoRoute(plannerPoints, { lat: latlng.lat, lng: latlng.lng }, { near })
    if (!inserted.ok) {
      // A refused placement changes nothing about the route already drawn, so
      // it is reported on its own instead of overwriting the route's status.
      // A near-duplicate tap says what it hit: silence would read as the map
      // ignoring the tap, which is the stress this exists to remove.
      setPlannerNotice(inserted.reason === 'duplicate'
        ? t('route.duplicateTap')
        : routeTooLongNotice(inserted.required, t))
      return
    }
    setPlannerNotice(successNotice)
    setPlannerRouteStatus('idle')
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    placedStack.current.push({ kind: 'point', lat: latlng.lat, lng: latlng.lng })
    setPlannerPoints(createdStart ? consumePendingDestination(inserted.points) : inserted.points)
  }
  // Dropping a line handle is the same placement a tap makes, narrowed to the
  // stretch the handle was grabbed on: the bend the rider asked for is local,
  // and the debounced re-route snaps the line through the new point.
  function handleRouteHandleDrop(latlng: LatLng, near: LatLng) {
    addRouteWaypoint(latlng, { near, successNotice: t('route.handleAdded') })
  }

  function handleMapClick(latlng: LatLng) {
    if (!mode) return
    // The ride-log sheet places nothing on the map; taps stay map pans there.
    if (mode === 'ride') return
    if (mode === 'route') { addRouteWaypoint(latlng); return }
    if (mode === 'information') {
      setReportType('information')
      placeInformationReport(latlng)
      return
    }
    setReportType('road')
    const next = [...selectedPoints, latlng]
    if (!canAddRoadPoint(selectedPoints, latlng).ok) {
      routeRequest.current++
      roadAbort.current?.abort()
      setRoadGeometry([])
      setRouteStatus('too-long')
      return
    }
    setSelectedPoints(next)
    updateRoadRoute(next)
  }

  async function placeInformationReport(latlng: LatLng) {
    // A tap costs a router round trip, so the modal waits for the snapped point.
    // Any failure keeps the user's own point: an information report is already
    // a valid submission, and a dead router must not cost it.
    const requestId = ++informationRequest.current
    setSnapping(true)
    let point = null
    try {
      point = await snapPointToRoad(latlng)
    } catch (error) {
      // An abort means a newer tap or a cancel already owns this interaction.
      if ((error as Error)?.name === 'AbortError') return
      point = null
    }
    if (requestId !== informationRequest.current) return
    setSnapping(false)
    // `mode` stays: the form is this flow's second step, so the idle chrome
    // must not reappear behind it (a place report has no 決定 button, so this
    // tap is the handover that a road report does through handleFinishSelection).
    setSelectedPoints([point ?? latlng]); setShowModal(true)
  }

  function resetSelection() {
    setMenuOpen(false)
    informationRequest.current++
    placedStack.current.length = 0
    setSnapping(false)
    routeRequest.current++
    roadAbort.current?.abort()
    plannerRouteRequest.current++
    plannerRoadAbort.current?.abort()
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    setMode(null)
    setShowModal(false)
    setSelectedPoints([])
    setRoadGeometry([])
    setRouteStatus('idle')
    setPlannerPoints([])
    setPlannerRoute([])
    setPlannerRouteStatus('idle')
    setRouteComplete(false)
    setPlannerNotice('')
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    // 白紙化では保持中の目的地も解除する (#77): 古い目的地が後から勝手に入らないように。
    setPendingDestination(null)
    setRideCandidates(null)
    setRideImporting(false)
    setRideError('')
  }
  // Opening a task dismisses whatever report popup was on screen: two modes'
  // controls live at once otherwise, with 「今もこの情報どおり」 floating over a
  // sheet that is asking for a different decision.
  function closeReportPopup() { mapApiRef.current?.closePopup?.() }
  function startAdding(nextMode: ReportType) { closeReportPopup(); resetSelection(); setReportType(nextMode); setMode(nextMode) }
  function openSearch(fromBar = false) { closeReportPopup(); resetSelection(); searchOpenerRef.current = fromBar ? 'bar' : null; searchOpenedRef.current = true; setSearchOpen(true) }
  function closeSearch() { setSearchOpen(false) }
  // Closing the search returns focus to the control that opened it (#68: the
  // top-bar button when it did, otherwise the menu button, whose menu item is
  // unmounted with the menu). The float-bar unmounts while the sheet is open,
  // so the focus happens in this effect, after the bar has remounted with fresh
  // nodes — the same remount-then-focus pattern as pendingTrigger above.
  useEffect(() => {
    if (searchOpen || !searchOpenedRef.current) return
    searchOpenedRef.current = false
    const fromBar = searchOpenerRef.current === 'bar'
    searchOpenerRef.current = null
    const target = fromBar ? searchButtonRef.current : menuButtonRef.current
    target?.focus()
  }, [searchOpen])
  function goToPlace(result: PlaceResult) {
    mapRef.current?.flyTo([result.lat, result.lng], 15)
    closeSearch()
  }
  function startRoutePlanner() { closeReportPopup(); resetSelection(); setMode('route') }
  // The after-ride report opens from the menu; ending the task hands focus back
  // to the menu button, the same target the search sheet returns to, because the
  // menu item that opened it unmounts with the popover. The button node is not
  // saved here: while mode='ride' the whole float-bar (menu button included) is
  // unmounted, so a node saved now would already be detached when the sheet closes.
  function startRideReport() { closeReportPopup(); resetSelection(); setMode('ride') }
  // The ride log is parsed and analyzed here, on the device. Nothing in the
  // track is stored or sent — only the candidate the user later picks is
  // posted, through the existing road report flow.
  async function handleRideLogFile(file: File) {
    setRideImporting(true)
    setRideError('')
    try {
      const text = await file.text()
      setRideCandidates(extractRideReportCandidates(parseGpxTrackPoints(text, language)))
    } catch (error) {
      setRideCandidates(null)
      // Call-site cast: catch variables are unknown under strict; the parsers throw Errors.
      setRideError((error as Error)?.message || t('gpx.notGpx'))
    } finally {
      setRideImporting(false)
    }
  }
  // Picking a candidate hands it to the existing road posting flow: the span
  // becomes the selected stretch (its recorded points included when it is
  // longer than the 1km posting spacing) and the router derives the stored
  // geometry exactly as for a hand-tapped stretch. The report form and its
  // hCaptcha are the road flow's own — no new submission path.
  function handleSelectRideCandidate(candidate: RideReportCandidate) {
    const span = candidate.points?.length >= 2 ? candidate.points : [candidate.start, candidate.end]
    const points: LatLng[] = []
    for (const point of span) {
      if (points.length === 0 || canAddRoadPoint(points, point).ok) points.push({ lat: point.lat, lng: point.lng })
    }
    if (points.length < 2) points.push({ lat: candidate.end.lat, lng: candidate.end.lng })
    setReportType('road')
    setSelectedPoints(points)
    setRideCandidates(null)
    setRideError('')
    setMode('road')
    updateRoadRoute(points)
  }
  // A place-search result becomes the route's start or destination (#64, and
  // #77 when it comes straight from the search sheet). The endpoint semantics
  // (add vs replace, filler expansion, caps, duplicates) are pure in
  // routeFill.routeEndpointFromSearch, which is routeFill.setRouteEndpoint plus
  // a notice classification; here they only land in state the same way a tap
  // does: alternatives are dropped and the debounced re-route runs.
  function applyRouteEndpoint(role: 'start' | 'end', result: PlaceResult, points: RoutePoint[]) {
    const outcome = routeEndpointFromSearch(points, role, result)
    if (!outcome.ok) {
      // Refusals say so through the planner notice, the same channel a refused
      // tap uses: 30m duplicate, no-start (the destination field's own wording),
      // and the 50-point cap.
      setPlannerNotice(outcome.notice === 'duplicate'
        ? t('route.duplicateTap')
        : outcome.notice === 'no-start'
          ? t('route.placeEndDisabled')
          : routeTooLongNotice(outcome.required, t))
      return
    }
    setPlannerRouteStatus('idle')
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    // Undo treats an added endpoint like a placed point; a replacement is an
    // edit of an existing waypoint, so it clears the placement history the same
    // way a drag or delete does.
    if (outcome.changed === 'added') placedStack.current.push({ kind: 'point', lat: result.lat, lng: result.lng })
    else placedStack.current.length = 0
    // A start set while a searched destination is still pending lands that
    // destination at the end of the route in the same step (#77); the pending
    // notice (or its refusal) replaces the start notice.
    if (role === 'start' && pendingDestination) {
      setPlannerPoints(consumePendingDestination(outcome.points))
    } else {
      setPlannerNotice(t(role === 'start' ? 'route.placeStartSet' : 'route.placeEndSet', { name: result.name }))
      setPlannerPoints(outcome.points)
    }
    // Center on the placed endpoint without forcing a deep zoom: at the planning
    // zoom (11–13) a jump to 15 would push the rest of the route off screen.
    mapRef.current?.flyTo([result.lat, result.lng], mapRef.current?.getZoom() ?? 15)
  }
  // A destination held from the search sheet is appended the moment a start
  // exists (#77). The endpoint rules (30m duplicate, 50-point cap, filler
  // expansion) are reused as-is through the pure appendPendingDestination; a
  // refusal keeps the destination pending and says so through the existing
  // notice wording, so the rider can pick the start again.
  function consumePendingDestination(next: RoutePoint[]): RoutePoint[] {
    const { points, appended } = appendPendingDestination(next, pendingDestination)
    if (!appended) return points
    if (!appended.ok) {
      setPlannerNotice(appended.notice === 'duplicate'
        ? t('route.duplicateTap')
        : routeTooLongNotice(appended.required, t))
      return points
    }
    setPendingDestination(null)
    setPlannerNotice(t('route.placeEndSet', { name: appended.name }))
    return points
  }
  function setRouteEndpointFromPlace(role: 'start' | 'end', result: PlaceResult) {
    if (routeComplete || mode !== 'route') return
    applyRouteEndpoint(role, result, plannerPoints)
  }
  // The search sheet's "route from/to here" (#77): open the route planner with
  // the searched place already set as the endpoint. The search sheet only opens
  // while idle, so the planner starts from an empty list. A start goes straight
  // in through the usual endpoint rules; a destination has no start to end at yet
  // (setRouteEndpoint would refuse it as no-start), so it is held as pending —
  // the planner opens, the notice says to pick a start, and the map flies there.
  function startRouteFromSearchResult(role: 'start' | 'end', result: PlaceResult) {
    closeSearch()
    setMode('route')
    if (role === 'end') {
      setPendingDestination(result)
      setPlannerPoints([])
      setPlannerRoute([])
      setPlannerRouteStatus('idle')
      setPlannerNotice(t('route.pendingDestinationSet', { name: result.name }))
      mapRef.current?.flyTo([result.lat, result.lng], mapRef.current?.getZoom() ?? 15)
      return
    }
    setPendingDestination(null)
    applyRouteEndpoint(role, result, [])
  }
  function resetRoutePlanner() {
    plannerRouteRequest.current++
    plannerRoadAbort.current?.abort()
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    placedStack.current.length = 0
    setPlannerPoints([])
    setPlannerRoute([])
    setPlannerRouteStatus('idle')
    setRouteComplete(false)
    setPlannerNotice('')
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    // リセットでも保持中の目的地を解除する (#77)。
    setPendingDestination(null)
  }
  // One landing place for every exit. The sheet's ×, a finished submission and
  // closing the route sheet all end the same task, so they must not each leave
  // focus somewhere different (or nowhere).
  function endTask() { pendingTrigger.current = mode; resetSelection() }
  useEffect(() => {
    const from = pendingTrigger.current
    if (mode || !from) return
    pendingTrigger.current = null
    // ride's trigger is the menu button, but mode='ride' unmounts the float-bar
    // hosting it, so any node captured at start is detached by now and focus()
    // on it would be a no-op — use the freshly remounted menuButtonRef.current
    // (this effect runs after the float-bar's commit). Other modes' trigger
    // buttons stay mounted for their whole task, so their saved node is valid.
    if (from === 'ride') menuButtonRef.current?.focus()
    else modeTriggers.current[from]?.focus?.()
  }, [mode])
  function undoRoutePoint() {
    const record = placedStack.current.at(-1)
    // A swap is undone by swapping back — the same zero-request operation,
    // reported with its own wording so undo and the button stay tellable
    // apart. The record is popped first so the undo's swap does not chain.
    if (record?.kind === 'reverse') {
      placedStack.current.pop()
      reverseRoute({ undoing: true })
      return
    }
    setPlannerRouteStatus('idle')
    setPlannerNotice('')
    // The waypoint shape changed, so a previously fetched pair of shapes no
    // longer answers the current question.
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    // Everything that mutates placedStack happens here in the event handler,
    // never inside the setPlannerPoints updater: React.StrictMode replays state
    // updaters to prove they are pure, so a pop inside one consumed the newest
    // placement on the first pass and left the second pass to fall through to
    // the historical tail-drop — undo of a mid-route tap deleted the goal
    // instead. This handler runs once per click, so the bookkeeping below is
    // safe, and the updater itself stays pure.
    const placed = record?.kind === 'point' ? record : null
    const index = placed ? plannerPoints.findIndex((point) => point.lat === placed.lat && point.lng === placed.lng) : -1
    if (index >= 0) {
      placedStack.current.pop()
      // Restoring the point's neighbourhood may leave its neighbours further
      // apart than the cap, and that is exactly what the placement expand
      // knows how to repair — the fillers it produces here are the ones the
      // placement replaced, so undo truly reverts the tap.
      const without = plannerPoints.filter((_, position) => position !== index)
      const expanded = expandRoutePoints(without)
      setPlannerPoints(expanded.ok ? expanded.points : without)
      return
    }
    // The newest recorded placement is no longer in the list (it was dragged,
    // deleted or replaced), so the placement history is stale: drop it and fall
    // back rather than removing an older point by accident. The fallback keeps
    // the list legal because dropping the tail of a legal list is still legal.
    if (record) placedStack.current.length = 0
    setPlannerPoints((current) => current.slice(0, -1))
  }
  function removeRoutePoint(index: number) {
    // Deleting a point joins its neighbours, which the expansion repairs with
    // fillers — the same repair a drag gets, so both edit gestures behave the
    // same way. The 50-point budget is the only refusal left.
    const removed = deleteRoutePoint(plannerPoints, index)
    if (!removed.ok) {
      setPlannerNotice(removed.reason === 'too-many'
        ? t('route.deleteTooMany', { required: removed.required, max: MAX_ROUTE_PLANNER_POINTS })
        : t('route.removeFailed'))
      return
    }
    setPlannerRouteStatus('idle')
    setPlannerNotice('')
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    // A delete invalidates the placement history: undo could otherwise remove
    // a remaining tap whose recorded position no longer names the same intent.
    placedStack.current.length = 0
    setPlannerPoints(removed.points)
  }
  function moveRoutePoint(index: number, latlng: LatLng, marker: { setLatLng: (point: LatLng) => void }) {
    // A waypoint can now be dragged any distance: the same expansion that
    // fills a far tap repairs the gaps the drag creates, so the 1km rule no
    // longer refuses an edit the rider is midway through. The 50-point budget
    // is the only refusal left, and it keeps both the list and the marker
    // where they were, so nothing is lost by trying.
    const moved = replaceRoutePoint(plannerPoints, index, { lat: latlng.lat, lng: latlng.lng })
    if (!moved.ok) {
      setPlannerNotice(moved.reason === 'too-many'
        ? t('route.moveTooMany', { required: moved.required, max: MAX_ROUTE_PLANNER_POINTS })
        : t('route.moveFailed'))
      marker?.setLatLng?.(plannerPoints[index])
      return
    }
    setPlannerRouteStatus('idle')
    setPlannerNotice('')
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    // A drag edits an existing waypoint, so any recorded placement at its old
    // position is stale: undo must fall back instead of matching by position.
    placedStack.current.length = 0
    setPlannerPoints(moved.points)
  }
  // One tap turns the reports on the line into a route around them: each
  // suggestion is inserted on the stretch it belongs to, then the usual spacing
  // expansion and the debounced re-route do the rest. Nothing is hidden — the
  // notice says how many reports were bypassed and the points stay draggable.
  function applyDetourSuggestions() {
    if (routeComplete || plannerPoints.length < 2) return
    const proposals = detourSuggestions(displayedRoute, reports)
    if (proposals.length === 0) { setPlannerNotice(t('route.detourNone')); return }
    let next = plannerPoints
    // `detour` is kept alongside `auto` so the sheet can tell "already routed
    // around this" apart from "the filler that pads the share list".
    for (const proposal of proposals) next = insertRoutePoint(next, { ...proposal.point, auto: true, detour: true } as RoutePoint)
    const expanded = expandRoutePoints(next)
    if (!expanded.ok) {
      setPlannerNotice(t('route.detourTooLong', { required: expanded.required, max: MAX_ROUTE_PLANNER_POINTS }))
      return
    }
    const bypassed = proposals.reduce((total, proposal) => total + proposal.reportIds.length, 0)
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    adoptedPlannerLine.current = false
    placedStack.current.length = 0
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    setPlannerRouteStatus('idle')
    setPlannerPoints(expanded.points)
    setPlannerNotice(t('route.detourApplied', { count: bypassed }))
  }

  // Starting from where the rider is standing removes the first and often the
  // fiddliest tap. A refusal leaves the route untouched and says why.
  function addCurrentLocationPoint(role = 'start') {
    if (locating) return
    if (!navigator.geolocation) { setAlertMessage(t('route.geoUnavailable')); return }
    setLocating(true)
    const place = (lat: number, lng: number) => {
      const point = { lat, lng }
      const next = role === 'start' ? [point, ...plannerPoints] : [...plannerPoints, point]
      const expanded = expandRoutePoints(next)
      if (!expanded.ok) { setPlannerNotice(routeTooLongNotice(expanded.required, t)); return }
      // Kept out of the state updater: React replays updaters to prove they are
      // pure, and a push inside one recorded the same placement twice.
      placedStack.current.push({ kind: 'point', lat, lng })
      setPlannerNotice('')
      setPlannerRouteStatus('idle')
      // 現在地が出発地として入った場合も、保持中の目的地を末尾へ入れる (#77)。
      setPlannerPoints(role === 'start' && pendingDestination ? consumePendingDestination(expanded.points) : expanded.points)
    }
    try {
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => { place(coords.latitude, coords.longitude); setLocating(false) },
        () => { setAlertMessage(t('route.geoDenied')); setLocating(false) },
        { enableHighAccuracy: true, timeout: 10000 },
      )
    } catch {
      setAlertMessage(t('route.geoDenied'))
      setLocating(false)
    }
  }

  function finishRoute() {
    if (plannerPoints.length >= 2 && ['ready', 'fallback'].includes(plannerRouteStatus)) {
      // The drawing sheet's hints talk about dragging and adding points, which the
      // finished panel no longer offers; carrying one over would contradict it.
      setRouteComplete(true)
      // The finished panel is capped so it stops covering the line it asks the
      // rider to confirm; fitting the route into what is left is what makes that
      // cap useful. Padding follows the sheet: down for the panel on a phone,
      // right for it on a desktop, where it sits in the top-left corner.
      const phone = typeof window !== 'undefined' && window.matchMedia('(max-width: 600px)').matches
      const viewportHeight = typeof window === 'undefined' ? 0 : window.innerHeight
      const padding = phone
        ? { top: Math.round(viewportHeight * 0.60), bottom: 84, left: 24, right: 24 }
        : { top: 24, bottom: 24, left: 400, right: 24 }
      requestAnimationFrame(() => mapRef.current?.fitBounds(displayedRoute, { maxZoom: 16, padding }))
      // The three most recent routes stay on this device so the weekly commute
      // is one tap, not two map taps every time. Only waypoints and a time are
      // stored — restoring goes back through the same share-link gate.
      const saved = saveRecentRoute(plannerPoints)
      // Only adopt the list when it was really written: a failed save that
      // still showed the route in 最近のルート would be gone on the next reload.
      if (saved.ok) setRecentRoutes(saved.routes)
      // One line, and only when the device refused to keep it: a blocked or
      // full storage must not stop the rider from using the route they made.
      setPlannerNotice(saved.ok ? '' : t('route.saveFailed'))
    }
  }
  function resumeRoute() { setRouteComplete(false) }
  // Restoring goes through the share-link decoder, not straight into state, so
  // a stored entry can never open a list the planner itself could not reach.
  function restoreRecentRoute(createdAt: string) {
    const entry = recentRoutes.find((item) => item.createdAt === createdAt)
    if (!entry) return
    try {
      importRoutePoints(decodeRouteParam(encodeRoutePoints(entry.points, language), language))
    } catch {
      setPlannerNotice(t('route.restoreFailed'))
    }
  }
  function deleteRecentRoute(createdAt: string) {
    const result = removeRecentRoute(createdAt)
    if (result.ok) setRecentRoutes(result.routes)
    else setPlannerNotice(t('route.deleteFailed'))
  }
  function clearRecentRouteHistory() {
    const result = clearRecentRoutes()
    if (result.ok) setRecentRoutes(result.routes)
    else setPlannerNotice(t('route.clearFailed'))
  }
  // Reversing the route is the "ride it home" button: when the snapped geometry
  // already exists it is the same line run backwards, so no new router request
  // is spent — the adopted-line skip covers exactly this case, and the chevrons
  // flip from the reversed order alone. Invariants are symmetric, so the
  // waypoint list stays legal as-is. Without a resolved line there is nothing to
  // reuse, so the usual debounced re-route derives it from the swapped ends.
  function reverseRoute({ undoing = false } = {}) {
    if (plannerPoints.length < 2) return
    const geometryKnown = ['ready', 'fallback'].includes(plannerRouteStatus) && plannerRoute.length > 1
    plannerRouteRequest.current++
    plannerRoadAbort.current?.abort()
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    // The swap is itself undoable: pushing it onto the action history lets 戻す
    // swap back without chaining — undoing pops the record first, so the undo
    // swap never pushes a record of its own.
    if (!undoing) placedStack.current.push({ kind: 'reverse' })
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    setPlannerPoints(reverseRoutePoints(plannerPoints))
    if (geometryKnown) {
      adoptedPlannerLine.current = true
      setPlannerRoute((current) => current.slice().reverse())
    } else {
      adoptedPlannerLine.current = false
      setPlannerRoute([])
      setPlannerRouteStatus('idle')
    }
    setPlannerNotice(undoing ? t('route.unreversed') : t('route.reversed'))
  }
  // 'ride' is never a guide action: the after-ride report starts from the menu, so the parameter excludes it and startAdding stays ReportType-typed.
  function dismissIntro(nextMode: ReportType | 'route' | null = null) { markFirstVisitGuideSeen(getLocalStorage()); setShowIntro(false); if (nextMode === 'route') startRoutePlanner(); else if (nextMode) startAdding(nextMode) }
  // The guide's first move for reading the map: close the card and open the
  // legend's 近くの報告 panel, which mounts with the idle chrome it replaces.
  function showNearbyReports() { setNearbyOpenSignal((count) => count + 1); dismissIntro() }

  // Dismissing the empty card only silences the card: the map, the notice slot
  // and the four-action bar keep saying what they said, so nothing the rider
  // needs is lost by closing an introduction they have already read. The × is
  // unmounted with the card, so focus moves to the map workspace — the same
  // target the skip link uses — instead of falling back to <body>.
  function dismissEmptyCard() {
    writeSessionFlag(EMPTY_HIDDEN_KEY)
    setEmptyDismissed(true)
    document.getElementById('map-workspace')?.focus()
  }

  function toggleTheme() { setDarkMode((current) => { writePreference('cycload_theme', current ? 'light' : 'dark'); return !current }) }
  // Opening the form must not end the task: keeping `mode` set is what stops
  // the idle chrome (brand pill, legend, the four-action bar) from reappearing
  // behind the dialog, which read as "the app went home and a form floated on
  // top". The sheet itself is unmounted while the dialog is open — the dialog
  // carries the same step rail — and closing the dialog brings the sheet back.
  function handleFinishSelection() { if (selectedPoints.length > 1 && ['ready', 'fallback'].includes(routeStatus)) { setShowModal(true) } }
  // 戻る from the form: keep the chosen stretch and hand the user back to the
  // step they were on. Leaving the task entirely is the sheet's ×.
  function closeReportForm() { setShowModal(false) }
  function handleUndoLastPoint() { const next = selectedPoints.slice(0, -1); setSelectedPoints(next); updateRoadRoute(next) }
  function moveToCurrentLocation() {
    if (locating) return
    if (!navigator.geolocation) { setAlertMessage(t('route.geoUnavailable')); return }
    setLocating(true)
    try {
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          try {
            mapRef.current?.flyTo([coords.latitude, coords.longitude], Math.max(mapRef.current.getZoom(), 16))
          } finally {
            setLocating(false)
          }
        },
        () => {
          setAlertMessage(t('route.geoDenied'))
          setLocating(false)
        },
        { enableHighAccuracy: true, timeout: 10000 },
      )
    } catch {
      setAlertMessage(t('route.geoDenied'))
      setLocating(false)
    }
  }
  function downloadRoute() {
    if (!routeComplete || manualRoute.points.length < 2) return
    try {
      const url = URL.createObjectURL(new Blob([routeToGpx(manualRoute.points)], { type: 'application/gpx+xml' }))
      const link = document.createElement('a')
      link.href = url
      link.download = 'cycload-route.gpx'
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      setAlertMessage(t('route.gpxFailed'))
    }
  }
  function shareTargetUrl() {
    return buildShareUrl(plannerPoints, `${window.location.origin}${window.location.pathname}`)
  }
  async function handleCopyLink() {
    if (plannerPoints.length < 2) return
    try {
      const ok = await copyTextToClipboard(shareTargetUrl())
      setPlannerNotice(ok ? t('route.linkCopied') : t('route.linkCopyFailed'))
    } catch {
      setPlannerNotice(t('route.linkCopyFailed'))
    }
  }
  async function handleShare() {
    if (!routeComplete || manualRoute.points.length < 2) return
    let file = null
    try {
      file = new File([routeToGpx(manualRoute.points)], 'cycload-route.gpx', { type: 'application/gpx+xml' })
    } catch {
      file = null
    }
    const outcome = await shareRoute({
      navigatorObj: globalThis.navigator,
      clipboardWrite: async (url: string) => { await copyTextToClipboard(url) },
      file: file && typeof globalThis.navigator?.canShare === 'function' ? file : undefined,
      url: shareTargetUrl(),
      title: t('route.shareTitle'),
      text: t('route.shareText', { distance: distanceLabel(manualRoute.distance, language) }),
    })
    if (outcome === 'shared-file' || outcome === 'shared-url') setPlannerNotice(t('route.shared'))
    else if (outcome === 'copied') setPlannerNotice(t('route.sharedViaClipboard'))
  }
  function importRoutePoints(points: (LatLngTuple | LatLng)[]) {
    // Imported waypoints replace the draft the same way undo/reset do: the
    // shape changed, so fetched alternatives no longer answer it.
    plannerRouteRequest.current++
    plannerRoadAbort.current?.abort()
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    placedStack.current.length = 0
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    setPlannerRoute([])
    setPlannerRouteStatus('idle')
    setRouteComplete(false)
    setPlannerNotice('')
    // 取込・復元でプランナーが置き換わるときは保持中の目的地を解除する (#77)。
    setPendingDestination(null)
    // GPX import yields [lat, lng] tuples; planner consumers (routeDirectionMarks
    // etc.) accept both tuples and {lat,lng} objects, so store them as-is.
    setPlannerPoints(points as RoutePoint[])
  }

  async function handleSubmit(values: ReportFormValues) {    const start = selectedPoints[0]
    const end = selectedPoints.at(-1) || start
    const { hcaptchaToken, ...report } = values
    await addReport({
      lat: start.lat, lng: start.lng, start_lat: start.lat, start_lng: start.lng,
      end_lat: end.lat, end_lng: end.lng, roadGeometry: report.reportType === 'road' ? roadGeometry : null,
      ...report,
      hcaptchaToken,
    })
    endTask(); setShowThanks(true); await loadReports(viewBounds)
  }

  async function handleFlag(reportId: string | number, reason: string) { await flagReport(reportId as string, reason) }
  async function handleHelpful(reportId: string | number) {
    const count = await markHelpful(reportId as string)
    setReports((current) => current.map((report) => report.id === reportId ? { ...report, helpful_count: count } : report))
  }
  async function handleConfirm(reportId: string | number) {
    const count = await confirmReport(reportId as string)
    const confirmedAt = new Date().toISOString()
    // The confirm just happened, so the freshness line must move with it even
    // before the next bounds fetch refreshes the report from the server.
    setReports((current) => current.map((report) => report.id === reportId || report.source_reports?.some((item) => item.id === reportId) ? { ...report, confirmation_count: Math.max(Number(report.confirmation_count || 0), count), last_confirmed_at: confirmedAt } : report))
    return count
  }
  // The status line is the current step's instruction, not a numbered list:
  // the rail above it already carries the numbers, so ①/② here would be a
  // second count of the same thing.
  const instructionText = useMemo(() => {
    if (selectedPoints.length === 0) return coarsePointer ? t('road.startCoarse') : t('road.start')
    if (routeStatus === 'too-long') return t('road.tooLong')
    if (routeStatus === 'loading') return t('road.loading')
    if (selectedPoints.length === 1) return t('road.end')
    if (routeStatus === 'fallback') return t('road.fallback')
    return t('road.confirm')
  }, [coarsePointer, selectedPoints.length, routeStatus, t])

  return <div className="app-layout">
    <a className="skip-link" href="#map-workspace">{t('app.skip')}</a>
    {!isApiConfigured && <div className="demo-banner">{t('app.demo')}</div>}
    {/* The map sheet is the app's primary workspace, and turning this element
        into the landmark keeps the flex column and the measured map height
        exactly as they were. */}
    <main id="map-workspace" className="map-wrap" tabIndex={-1}>
      {/* Floating app chrome (Apple Maps style): idle-only so it never overlaps
          the intro card, instruction overlays, or sheets. */}
      {!showIntro && !mode && !searchOpen && <div className="float-bar">
        <div className="brand-chip"><img className="brand-icon" src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" /><h1>Cycload</h1></div>
        <div className="top-controls">
          {/* #68: place search gets a top-bar button of its own, not only the
              「…」 menu item, because it is one of the first things a rider
              looks for. Same openSearch the menu item calls. */}
          <button className="top-control-btn" ref={searchButtonRef} onClick={() => openSearch(true)} aria-label={t('search.open')}><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M15.8 15.8L21 21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button>
          <button className="top-control-btn" onClick={toggleTheme} aria-pressed={darkMode} aria-label={darkMode ? t('app.themeLight') : t('app.themeDark')}>{darkMode
            ? <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4.2" fill="currentColor" /><g stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.2 5.2l1.7 1.7M17.1 17.1l1.7 1.7M18.8 5.2l-1.7 1.7M6.9 17.1l-1.7 1.7" /></g></svg>
            : <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M20.4 14.2A8.8 8.8 0 0 1 9.8 3.6a.7.7 0 0 0-.9-.9 10.2 10.2 0 1 0 12.4 12.4.7.7 0 0 0-.9-.9Z" fill="currentColor" /></svg>}</button>
          {/* 使い方 is reachable without opening the menu: this button reopens
              the first-visit guide card, which carries the usage link (#57). */}
          <button className="top-control-btn" onClick={() => setShowIntro(true)} aria-label={t('app.howto')}><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M9.2 9.1a2.8 2.8 0 1 1 4 2.6c-.9.5-1.2 1-1.2 1.9v.3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /><circle cx="12" cy="17.3" r="1.4" fill="currentColor" /></svg></button>
          <button className="top-control-btn" ref={menuButtonRef} onClick={() => setMenuOpen((open) => !open)} aria-expanded={menuOpen} aria-haspopup="menu" aria-label={t('app.menu')}><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><g fill="currentColor"><circle cx="5" cy="12" r="1.9" /><circle cx="12" cy="12" r="1.9" /><circle cx="19" cy="12" r="1.9" /></g></svg></button>
        </div>
      </div>}
      {menuOpen && <><div className="menu-scrim" aria-hidden="true" onClick={() => { setMenuOpen(false); menuButtonRef.current?.focus() }} /><div className="menu-popover" role="menu" aria-label={t('app.siteMenu')}>
        <button role="menuitem" ref={firstMenuItemRef} onClick={() => { setMenuOpen(false); closeReportPopup(); resetSelection(); setShowIntro(true) }}>{t('app.howto')}</button>
        <button role="menuitem" onClick={() => { setMenuOpen(false); openSearch() }}>{t('search.open')}</button>
        <button role="menuitem" onClick={() => { setMenuOpen(false); startRideReport() }}>{t('app.rideReport')}</button>
        <a role="menuitem" href={USAGE_URL} target="_blank" rel="noopener">{t('app.usage')} ↗</a>
        <a role="menuitem" href={`${import.meta.env.BASE_URL}terms.html`}>{t('app.terms')}</a>
        <a role="menuitem" href={`${import.meta.env.BASE_URL}privacy.html`}>{t('app.privacy')}</a>
        {/* Somewhere to send a product remark: the per-report 通報 only asks for
            moderation of one post, so feedback had no route at all. The same
            issues URL is repeated in the legal pages' link row, which are static
            HTML and cannot read a shared constant. */}
        <a role="menuitem" href={FEEDBACK_URL} target="_blank" rel="noopener">{t('app.feedback')} ↗</a>
        {/* The map page has no document footer — its chrome floats over a
            full-bleed map — so the family link lives here, below the site
            links, the way the other branchead pages end with branchead.com. */}
        {/* The header holds the wordmark and two round buttons; the language
            switch is a once-per-visit decision, so it lives here, one tap in. */}
        <div className="menu-lang" role="group" aria-label={t('lang.group')}>
          <span className="menu-lang-label">{t('lang.group')}</span>
          <LanguageSwitch language={language} onChange={onLanguageChange} t={t} />
        </div>
        <a className="menu-family" role="menuitem" href="https://branchead.com/" rel="noopener">branchead.com ↗</a>
      </div></>}
      <MapView mapRef={mapRef} reports={reports} mapClicks={!showIntro} isAddingMode={Boolean(mode) && mode !== 'ride' && !(mode === 'route' && routeComplete)} onMapClick={handleMapClick} onBoundsChange={handleBoundsChange} selectedPoints={selectedPoints} selectedRoad={roadGeometry} routePoints={plannerPoints} routeLine={displayedRoute} routeComplete={routeComplete} routeHandles={mode === 'route' && !routeComplete && !coarsePointer} onMoveRoutePoint={moveRoutePoint} onRouteHandleDrop={handleRouteHandleDrop} onFlag={handleFlag} onHelpful={handleHelpful} onConfirm={handleConfirm} referenceRoutes={referenceRoutes} referenceFetchedAt={referenceFetchedAt} showReference={showReference} showCoverage={showCoverage} hiddenLevels={hiddenLevels} mapApiRef={mapApiRef} reactionsEnabled reactionGroups={reactionGroups} onReactionsMutated={handleReactionsMutated} onPostReaction={handlePostReaction} onDeleteReaction={handleDeleteReaction} />
      {/* The intro card states the three steps in the order a rider meets them,
          because the flow is the product: draw a line, read what other riders
          reported on it, ride it in the app. */}
      {showIntro && !mode && <section className="intro-card" aria-label={t('intro.label')}>
        <div className="intro-top">
          <p className="bh-caption">{t('intro.caption')}</p>
          <div className="intro-top-actions">
            <LanguageSwitch language={language} onChange={onLanguageChange} t={t} />
            <button className="intro-close" onClick={() => dismissIntro()} aria-label={t('common.close')}><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button>
          </div>
        </div>
        <h2>{t('intro.title')}</h2>
        <p>{t('intro.body')}</p>
        <ol className="intro-steps">
          {/* The reaction gesture is the first move: it needs no form and
              teaches the press-and-drag vocabulary the report flow reuses.
              The three rails below stay as the secondary guidance. */}
          <li><span><strong>{t('intro.stepReaction.title')}</strong>｜{t('intro.stepReaction.body')}</span></li>
          <li><span><strong>{t('intro.step1.title')}</strong>｜{t('intro.step1.body')}</span></li>
          <li><span><strong>{t('intro.step2.title')}</strong>｜{t('intro.step2.body')}</span></li>
          <li><span><strong>{t('intro.step3.title')}</strong>｜{t('intro.step3.body')}</span></li>
        </ol>
        {/* The first move, one tap per existing feature: read the nearby
            reports, draw a route, post a hard-to-ride road, or open the
            how-to. Each entry drives the same control the idle UI shows. */}
        <div className="intro-actions" role="group" aria-label={t('intro.nextSteps')}>
          <button className="intro-secondary" onClick={showNearbyReports}>{t('intro.seeReports')}</button>
          {/* #68: the same lead the top bar now has, so the search is reachable
              from the intro too; it closes the card and opens the sheet. */}
          <button className="intro-secondary" onClick={() => { dismissIntro(); openSearch() }}>{t('search.open')}</button>
          <button className="intro-secondary" onClick={() => dismissIntro('route')}>{t('mapActions.route')}</button>
          <button className="intro-primary" onClick={() => dismissIntro('road')}>{t('intro.startPost')}</button>
          <a className="intro-secondary intro-usage-link" href={USAGE_URL} target="_blank" rel="noopener">{t('intro.seeUsage')} ↗</a>
        </div>
        <small>{t('intro.note')}</small>
      </section>}
      {/* One anchored column for everything the map says at its top edge: the
          alert, the load status, 続きを読み込む and the empty card. Each used to
          be its own absolute box at `top: 16px`, so a two-line error painted
          over the load-more button and over the empty card (the English strings
          are long enough to wrap on a 600px window). In a column a taller
          neighbour pushes the next item down instead. The column itself is
          click-through so a drag that starts between two items still pans the
          map; each item takes pointers back. */}
      <div className="map-top">
        {/* The notices share the first slot, so an error the user must notice
            replaces the load message while it is on screen rather than stacking
            on top of it. The error is announced assertively; the load messages
            are not. The first load has nothing else to show, so it says so
            instead of leaving an empty map with no signal at all. */}
        {alertMessage
          ? <div className="map-notice" role="alert"><span>{alertMessage}</span><button className="map-notice-close" onClick={() => setAlertMessage('')} aria-label={t('common.close')}><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button></div>
          : !showIntro && <div className="map-notice" role="status">{loadError
            ? t('notice.loadError')
            : loading && reports.length === 0 ? t('notice.loading') : ''}</div>}
        {nextCursor && !mode && !loadError && <button className="load-more" onClick={() => loadReports(viewBounds, nextCursor)} disabled={loading}>{loading ? t('notice.loadingShort') : t('notice.loadMore')}</button>}
        {/* The empty state keeps its live region mounted and only fills it: a
            region created together with its text is not announced. It speaks for
            the settled state, so a first load in progress never reads as
            "nothing here", and a pan into empty ground still says why. Because
            this card is the first session for almost every visitor while coverage
            is sparse, it carries the two actions its own sentence names instead
            of sending them to the bottom bar. It sits in the top band rather than
            the middle of the map, so the legend and the action bar own the bottom
            of the screen and the card never covers the ground the rider just
            panned to; the × silences it for the tab, because sparse coverage
            raises the same introduction at every empty pan. */}
        <div className={`map-empty${emptyVisible ? '' : ' map-empty-idle'}`}>
          <p className="map-empty-text" role="status" aria-live="polite">{emptyVisible ? t('notice.empty') : ''}</p>
          {emptyVisible && <div className="map-empty-actions">
            <button className="map-empty-button primary" onClick={() => startAdding('road')}>{t('mapActions.road')}</button>
            <button className="map-empty-button" onClick={() => startAdding('information')}>{t('mapActions.place')}</button>
          </div>}
          {emptyVisible && <button className="map-empty-close" onClick={dismissEmptyCard} aria-label={t('notice.emptyDismiss')}><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button>}
        </div>
      </div>
      {/* Posting is a task with a name, two steps and one exit — the same sheet
          shape as the route planner, in the same corner of the screen. It used
          to be a floating hint with no title, and the way out was a キャンセル
          pill in the opposite corner. The status line stays its own polite
          region: the sheet around it must not re-announce on every tap. */}
      {/* Everything a task renders lives inside this boundary: a render throw
          in one sheet must not take the map, the drawn route or the rest of the
          app with it. The fallback keeps the rider's work and offers both a
          retry and the reload, because a thrown render is not something a
          message alone can recover from. */}
      <ErrorBoundary fallback={({ reset }) => (
        <section className="intro-card task-error" role="alert">
          <p className="bh-caption">{t('error.panelCaption')}</p>
          <h2>{t('error.panelTitle')}</h2>
          <p>{t('error.panelBody')}</p>
          <div className="intro-actions">
            <button className="intro-primary" onClick={reset}>{t('error.retry')}</button>
            <button className="intro-secondary" onClick={() => location.reload()}>{t('error.reload')}</button>
          </div>
        </section>
      )}>
      {mode === 'road' && !showModal && <PostFlow
        kind="road"
        steps={roadSteps}
        status={instructionText}
        points={selectedPoints.length}
        undoDisabled={selectedPoints.length === 0}
        decideDisabled={selectedPoints.length < 2 || !['ready', 'fallback'].includes(routeStatus)}
        onAbandon={endTask}
        onUndo={handleUndoLastPoint}
        onDecide={handleFinishSelection}
        returnFocusRef={postSheetRef}
      />}
      {mode === 'information' && !showModal && <PostFlow
        kind="information"
        steps={informationSteps}
        status={snapping ? t('info.snapping') : selectedPoints.length > 0 ? t('info.chosen') : coarsePointer ? t('info.tapCoarse') : t('info.tap')}
        placed={selectedPoints.length > 0}
        decideDisabled={selectedPoints.length === 0}
        onAbandon={endTask}
        onDecide={() => setShowModal(true)}
        returnFocusRef={postSheetRef}
      />}
      {mode === 'route' && <RoutePlanner points={plannerPoints} route={manualRoute} routeStatus={plannerRouteStatus} steps={routeSteps} notice={plannerNotice} complete={routeComplete} preference={plannerPreference} alternatives={plannerAlternatives} alternativesStatus={alternativesStatus} summary={routeSummary} detours={detours} hasDetourPoints={hasDetourPoints} locating={locating} recentRoutes={recentRoutes} onRestoreRecent={restoreRecentRoute} onDeleteRecent={deleteRecentRoute} onClearRecent={clearRecentRouteHistory} onPreferenceChange={changePlannerPreference} onFetchAlternatives={fetchPlannerAlternatives} onSelectAlternative={selectPlannerAlternative} onApplyDetours={applyDetourSuggestions} onUseCurrentLocation={addCurrentLocationPoint} onSetEndpoint={setRouteEndpointFromPlace} onUndo={undoRoutePoint} onRemove={removeRoutePoint} onFinish={finishRoute} onResume={resumeRoute} onReset={resetRoutePlanner} onReverse={reverseRoute} onCancel={endTask} onDownload={downloadRoute} onShare={handleShare} onCopyLink={handleCopyLink} onImportPoints={importRoutePoints} onImportError={setPlannerNotice} routeReports={routeReports} unjudged={routeUnjudged} />}
      {mode === 'ride' && <RideReport
        steps={rideSteps}
        candidates={rideCandidates}
        importing={rideImporting}
        error={rideError}
        onImportFile={handleRideLogFile}
        onSelect={handleSelectRideCandidate}
        onClose={endTask}
      />}
      {searchOpen && <PlaceSearch onClose={closeSearch} onSelect={goToPlace} onRouteResult={startRouteFromSearchResult} />}
      </ErrorBoundary>
      {!mode && !showIntro && !searchOpen && <Legend
        showReference={showReference}
        onToggleReference={toggleReference}
        showCoverage={showCoverage}
        onToggleCoverage={() => setShowCoverage((open) => !open)}
        hiddenLevels={hiddenLevels}
        onToggleLevel={toggleLevel}
        onClearLevels={() => setHiddenLevels([])}
        referenceStatus={referenceStatus}
        referenceRoutes={referenceRoutes}
        referenceDetail={referenceDetail}
        referenceError={referenceError}
        referenceTruncated={referenceTruncated}
        onRetryReference={() => viewBounds && loadReference(viewBounds, viewZoom, true)}
      >
        {/* Filtering `reports` needs no request: the list is a second reading of
            what the map already fetched. */}
        <NearbyReports reports={reports} mapCenter={viewCenter} loading={loading} onSelect={focusReport} openSignal={nearbyOpenSignal} />
        {/* 「近くの人気の道」（👍件数順）。既存の近くの報告パネルとは別の開閉のまま並設し、
            どちらの導線も壊さない。 */}
        <PopularRoads groups={reactionGroups} mapCenter={viewCenter} loading={reactionsLoading} onSelect={focusReaction} />
      </Legend>}
      {/* While a task is open the sheet carries every control it needs, so the
          four-action bar is idle-state only. The old floating キャンセル was a
          second exit in the opposite corner, competing with the sheet's own ×. */}
      {!mode && !searchOpen && <div className="map-actions" role="group" aria-label={t('mapActions.label')}>
        <button className="map-action" onClick={moveToCurrentLocation} aria-disabled={locating} aria-busy={locating}>{locating ? t('mapActions.locating') : t('mapActions.location')}</button>
        <button className="map-action" ref={(node) => { modeTriggers.current.information = node }} onClick={() => startAdding('information')}><span className="label-full">{t('mapActions.place')}</span><span className="label-short">{t('mapActions.placeShort')}</span></button>
        <button className="map-action secondary" ref={(node) => { modeTriggers.current.road = node }} onClick={() => startAdding('road')}><span className="label-full">{t('mapActions.road')}</span><span className="label-short">{t('mapActions.roadShort')}</span></button>
        <button className="map-action primary" ref={(node) => { modeTriggers.current.route = node }} onClick={startRoutePlanner}><span className="label-full">{t('mapActions.route')}</span><span className="label-short">{t('mapActions.routeShort')}</span></button>
      </div>}
    </main>
    {/* Manual ad slots (max two per page) live in their own strip below the map,
        never as an overlay on the canvas: the legend and the action bar keep the
        bottom of the map, and the strip is outside every task sheet, so the post
        form and search never contain ads. It stays hidden while a task or the
        report form is open. Unconfigured slots show the PR fallback here. */}
    {!mode && !showModal && !searchOpen && <aside className="home-ads" aria-label={t('ads.region')}>
      <AdSlot slotId={homeAdSlots.home1} />
      <AdSlot slotId={homeAdSlots.home2} />
    </aside>}
    {showModal && selectedPoints[0] && <ReportModal reportType={reportType} steps={reportType === 'information' ? informationSteps : roadSteps} points={selectedPoints} geometry={roadGeometry} onSubmit={handleSubmit} onCancel={closeReportForm} returnFocusRef={postSheetRef} />}
    {showThanks && <div className="thanks" role="status" aria-live="polite" onAnimationEnd={() => setShowThanks(false)}><span>{t('thanks.title')}</span><small>{t('thanks.body')}</small></div>}
  </div>
}
