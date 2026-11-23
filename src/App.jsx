import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import MapView from './components/MapView.jsx'
import Legend from './components/Legend.jsx'
import NearbyReports from './components/NearbyReports.jsx'
import PostFlow from './components/PostFlow.jsx'
import ReportModal from './components/ReportModal.jsx'
import RoutePlanner from './components/RoutePlanner.jsx'
import { informationPostFlowSteps, roadPostFlowSteps, routeFlowSteps } from './lib/flowSteps.js'
import { getReports, addReport, flagReport, markHelpful, confirmReport, isApiConfigured } from './lib/storage.js'
import { aggregateReports } from './lib/reportAggregation.js'
import { fetchBicycleRoute, fetchBicycleRouteCandidates, snapPointToRoad } from './lib/bicycleRouting.js'
import { rankCandidates } from './lib/routeScoring.js'
import { MAX_POINT_INTERVAL_METERS, MAX_ROUTE_PLANNER_POINTS, distanceMeters, pathDistanceMeters } from './lib/distance.js'
// Two-waypoint taps are enough to draw a route: the run between them is filled
// with waypoints (routeFill) and the reports on the line are turned into detour
// suggestions (routeSuggest). Both are pure and tested without a browser.
import { expandRoutePoints, insertRoutePoint, sampleRoutePoints } from './lib/routeFill.js'
import { detourSuggestions, reportsOnRoute, routeReportSummary } from './lib/routeSuggest.js'
import { createDebouncer } from './lib/debounce.js'
import { expandBounds } from './lib/mapBounds.js'
import { canAddRoadPoint, canRemoveRoutePoint, distanceLabel, isRoadReportTooLong } from './lib/routeLimits.js'
import { routeToGpx } from './lib/gpx.js'
import { buildShareUrl, decodeRouteParam, encodeRoutePoints } from './lib/routeShare.js'
import { clearRecentRoutes, readRecentRoutes, removeRecentRoute, saveRecentRoute } from './lib/recentRoutes.js'
import { copyTextToClipboard, shareRoute } from './lib/share.js'
import { fetchCycleReference, isReferenceBoundsAllowed, referenceBlockReason } from './lib/cycleReference.js'
import { fetchStaticReference } from './lib/staticReference.js'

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

// The 1km spacing rule is enforced in the client as well as in the router, so a
// refusal has to say what went wrong and what to do instead. Point numbers are
// 1-based, matching the labels in the planner's point list.
const ROUTE_SPACING_NOTICE = '点と点の間隔は1kmまでです。もっと近くに置いてください。'
// A tap further away than the 50-point budget allows is the only refusal left
// in the route planner, so its message says what to do instead.
const routeTooLongNotice = (required) => `この区間は遠すぎます（${required}点必要、上限${MAX_ROUTE_PLANNER_POINTS}点）。途中をタップして区切ってください。`
const routeRemoveNotice = ({ index, meters }) => `ポイント${index + 1}を消すと、ポイント${index}とポイント${index + 2}の間隔が${distanceLabel(meters)}になり、1kmを超えてしまいます。後ろの点を先に消すか、地図で点をドラッグして近づけてください。`
// A suggestion this close to a waypoint the user already has is the same detour
// asked twice, which is how one press turned into a stack of points.
const DETOUR_DUPLICATE_METERS = 60
// Errors the user has to notice stay on screen longer than the success toast.
const ALERT_DISMISS_MS = 5000

// Storage can throw during the first render (blocked partitions, embedded
// webviews) and there is no error boundary, so a throw here means a white screen.
function readPreference(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback } catch { return fallback }
}

function writePreference(key, value) {
  try { localStorage.setItem(key, value) } catch { /* Ignore unavailable storage. */ }
}

export default function App() {
  const [locating, setLocating] = useState(false)
  const [reports, setReports] = useState([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [viewBounds, setViewBounds] = useState(null)
  const [viewCenter, setViewCenter] = useState(null)
  const [nextCursor, setNextCursor] = useState(null)
  const [mode, setMode] = useState(null)
  const [selectedPoints, setSelectedPoints] = useState([])
  const [roadGeometry, setRoadGeometry] = useState([])
  const [routeStatus, setRouteStatus] = useState('idle')
  const [plannerRoute, setPlannerRoute] = useState([])
  const [plannerRouteStatus, setPlannerRouteStatus] = useState('idle')
  const [plannerPoints, setPlannerPoints] = useState([])
  const [routeComplete, setRouteComplete] = useState(false)
  const [plannerPreference, setPlannerPreference] = useState('recommended')
  const [plannerAlternatives, setPlannerAlternatives] = useState([])
  const [alternativesStatus, setAlternativesStatus] = useState('idle')
  const [reportType, setReportType] = useState('road')
  const [showModal, setShowModal] = useState(false)
  const [showThanks, setShowThanks] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [plannerNotice, setPlannerNotice] = useState('')
  // The rider's last three routes, kept on this device only. Read once on
  // mount; the module tolerates storage being unavailable.
  const [recentRoutes, setRecentRoutes] = useState(() => readRecentRoutes())
  const [snapping, setSnapping] = useState(false)
  const [alertMessage, setAlertMessage] = useState('')
  const [initialSearched, setInitialSearched] = useState(false)
  const [showIntro, setShowIntro] = useState(() => readPreference('cycload_intro_seen', null) !== '1')
  const [darkMode, setDarkMode] = useState(() => readPreference('cycload_theme', null) === 'dark' || (readPreference('cycload_theme', null) === null && matchMedia('(prefers-color-scheme: dark)').matches))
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
  const [referenceRoutes, setReferenceRoutes] = useState([])
  const [referenceStatus, setReferenceStatus] = useState('idle')
  const [referenceError, setReferenceError] = useState('')
  const [referenceDetail, setReferenceDetail] = useState('standard')
  const [referenceFetchedAt, setReferenceFetchedAt] = useState(null)
  const [referenceTruncated, setReferenceTruncated] = useState(false)
  const [viewZoom, setViewZoom] = useState(null)
  const routeRequest = useRef(0)
  const roadAbort = useRef(null)
  const plannerRouteRequest = useRef(0)
  const plannerRoadAbort = useRef(null)
  const alternativesRequest = useRef(0)
  const alternativesAbort = useRef(null)
  // Set when an adopted candidate already is the route, so the waypoint change
  // it caused does not spend a request re-deriving a different line.
  const adoptedPlannerLine = useRef(false)
  const reportRequest = useRef(0)
  // Cleared once the first view has settled (with or without reports): only that
  // first lookup widens itself, so a later pan keeps the bounds the user chose.
  const initialLookup = useRef(true)
  const informationRequest = useRef(0)
  const referenceRequest = useRef(0)
  const referenceAbort = useRef(null)
  const mapRef = useRef()
  // MapView exposes the one operation the nearby list needs (fly to a report
  // and open its popup) through this ref, so App never reaches into the map
  // engine.
  const mapApiRef = useRef(null)
  const menuButtonRef = useRef(null)
  const firstMenuItemRef = useRef(null)
  // The control the report form returns focus to: この区間で決定 for a road (the
  // form is that flow's second step), the sheet's close button for a place
  // (there is no other control to land on).
  const postSheetRef = useRef(null)
  // Where each task begins. The sheet and the bar are different mounts, so a
  // task that ends by unmounting its sheet leaves focus inside a vanished
  // subtree and the next Tab restarts at the skip link — which reads as "the app
  // went home" rather than "the task closed". Ending a task therefore hands
  // focus back to the button that started it.
  const modeTriggers = useRef({})
  const pendingTrigger = useRef(null)
  const displayedRoute = useMemo(
    () => plannerRouteStatus === 'ready' ? plannerRoute : plannerPoints.map(({ lat, lng }) => [lat, lng]),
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
    () => roadPostFlowSteps({ points: selectedPoints.length, ready: ['ready', 'fallback'].includes(routeStatus) }),
    [selectedPoints.length, routeStatus],
  )
  const informationSteps = useMemo(
    () => informationPostFlowSteps({ placed: selectedPoints.length > 0 }),
    [selectedPoints.length],
  )
  const routeSteps = useMemo(
    () => routeFlowSteps({ chosen: plannerPoints.filter((point) => !point.auto).length, ready: ['ready', 'fallback'].includes(plannerRouteStatus), complete: routeComplete }),
    [plannerPoints, plannerRouteStatus, routeComplete],
  )

  // onAnimationEnd never fires when animations are disabled, which would leave a
  // full-screen overlay covering the map.
  useEffect(() => {
    if (!showThanks) return
    const timer = setTimeout(() => setShowThanks(false), 2400)
    return () => clearTimeout(timer)
  }, [showThanks])

  // Errors the user has to notice replace the blocking native dialogs, so they
  // are announced once and then get out of the way on their own.
  useEffect(() => {
    if (!alertMessage) return
    const timer = setTimeout(() => setAlertMessage(''), ALERT_DISMISS_MS)
    return () => clearTimeout(timer)
  }, [alertMessage])

  // The menu is a lightweight popover: focus the first item on open, Escape
  // closes and returns focus to the trigger. Outside taps are caught by the
  // transparent scrim (pointer-only; keyboard users use Escape).
  useEffect(() => {
    if (!menuOpen) return
    firstMenuItemRef.current?.focus()
    function onKeyDown(event) {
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
      setPlannerPoints(decodeRouteParam(raw))
      setMode('route')
      setShowIntro(false)
    } catch (error) {
      // RangeError carries a message written for the visitor; anything else is
      // a real fault and stays out of the UI.
      if (error instanceof RangeError) setAlertMessage(error.message)
    }
  }, [])

  const loadReports = useCallback(async (bounds, cursor = null, depth = 0) => {
    if (!bounds) return
    const requestId = ++reportRequest.current
    setLoading(true)
    setLoadError(false)
    try {
      const data = await getReports({ bounds, cursor })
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
          .map((report) => [Number(report.start_lat ?? report.lat), Number(report.start_lng ?? report.lng)])
          .filter(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng))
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

  const loadReference = useCallback(async (bounds, zoom, enabled) => {
    if (!enabled) return
    if (!bounds) return
    // ズーム不足・広域はリクエスト自体出さない。Overpass保護のため。
    // 静的データ(public/data/bike-extra.geojson)も同じゲートに従う。
    if (!isReferenceBoundsAllowed(bounds, zoom)) {
      referenceAbort.current?.abort()
      setReferenceRoutes([])
      setReferenceError('')
      setReferenceDetail('standard')
      setReferenceFetchedAt(null)
      setReferenceTruncated(false)
      setReferenceStatus(referenceBlockReason(bounds, zoom))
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
    let staticRoutes = []
    try {
      staticRoutes = await fetchStaticReference(bounds, { signal: controller.signal })
    } catch (error) {
      if (error?.name === 'AbortError') return
      staticRoutes = []
    }
    if (requestId !== referenceRequest.current || controller.signal.aborted) return
    if (staticRoutes.length) {
      setReferenceRoutes(staticRoutes)
      setReferenceFetchedAt(Date.now())
      // OSM取得中も静的は見せたままにする。statusはloadingのまま。
    }
    try {
      const osmResult = await fetchCycleReference(bounds, { signal: controller.signal, zoom })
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
        setReferenceStatus(referenceBlockReason(bounds, zoom))
        return
      }
      if (error?.name === 'AbortError') return
      console.error('自転車参照の取得に失敗しました:', error)
      // OSM失敗時も静的は残す。静的があればready扱いで線を消さない。
      if (staticRoutes.length) {
        setReferenceRoutes(staticRoutes)
        setReferenceError(`${error?.message || ''}（OSMのみ失敗・静的データを表示）`)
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
      setReferenceError(error?.message || '')
      setReferenceStatus('error')
    }
  }, [])

  // showReferenceの最新値をdebouncedコールバックから読むためのref。
  // stateを直接依存に入れるとdebouncerが作り直されてパン毎に逃すため。
  const showReferenceRef = useRef(showReference)
  useEffect(() => { showReferenceRef.current = showReference }, [showReference])

  // MapViewは {south,west,north,east,zoom} を1オブジェクトで渡す。
  // reports取得は従来通りboundsで動き、参照レイヤーだけzoomも使う。
  const handleBoundsChange = useCallback((next) => {
    const { zoom, center, ...bounds } = next || {}
    moveEnd.schedule(() => { setViewBounds(bounds); setViewZoom(zoom ?? null); setViewCenter(center ?? null); loadReports(bounds); loadReference(bounds, zoom, showReferenceRef.current) })
  }, [loadReports, loadReference, moveEnd])
  const focusReport = useCallback((report) => mapApiRef.current?.focusReport(report.id), [])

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

  async function updateRoadRoute(points) {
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
        setRoadGeometry(points.map(({ lat, lng }) => [lat, lng]))
        setRouteStatus('fallback')
      }
    }
  }

  async function updatePlannerRoute(points) {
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
        setPlannerRoute(points.map(({ lat, lng }) => [lat, lng]))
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
      setPlannerAlternatives(rankCandidates(candidates, reports, plannerPreference, referenceRoutes))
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

  function changePlannerPreference(next) {
    setPlannerPreference(next)
    // Re-rank locally when candidates are already on screen; no new request.
    setPlannerAlternatives((current) => {
      if (!current || current.length === 0) return current
      const plain = current.map(({ overlaps, avoidCount, closedCount, penalty, distance, arterialRatio, hasClosedOverlap, referenceBonus, referenceMeters, rank, reason, ...rest }) => rest)
      // rankCandidates re-scores from reports, so pass the stored plain shapes.
      // The stored items already carry points/steps/summary; re-scoring keeps
      // overlap counts consistent with the latest viewport reports.
      return rankCandidates(plain, reports, next, referenceRoutes)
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
      return rankCandidates(plain, reports, plannerPreference, referenceRoutes)
    })
    // Re-score only: plannerAlternatives itself is the output, not an input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reports, referenceRoutes])

  function selectPlannerAlternative(rank) {
    const chosen = plannerAlternatives.find((item) => item.rank === rank) || plannerAlternatives[rank]
    if (!chosen) return
    // The candidate is resolved geometry, so adopting it means turning it back
    // into planner waypoints: the two ends stay the user's own points and the
    // rest are filler. Without that, editing, sharing and the app handoff would
    // keep working on the two endpoint points while the sheet showed a shape
    // they no longer describe.
    const sampled = sampleRoutePoints(chosen.points)
    if (!sampled.ok) {
      setPlannerNotice('この案は長すぎて、50点のルートに変換できません。区間を短くしてください。')
      return
    }
    const adopted = sampled.points.map((point, index) => ({ ...point, auto: index !== 0 && index !== sampled.points.length - 1 }))
    plannerRouteRequest.current++
    plannerRoadAbort.current?.abort()
    // The chosen shape is already the answer, so the re-route the waypoint
    // change would trigger is skipped: routing through 40 sampled points can
    // land on a different road than the one the user just picked.
    adoptedPlannerLine.current = true
    setPlannerPoints(adopted)
    setPlannerRoute(chosen.points)
    setPlannerRouteStatus('ready')
    setPlannerNotice('')
  }

  function handleMapClick(latlng) {
    if (!mode) return
    if (mode === 'route') {
      if (routeComplete) return
      // A tap further than 1km from the previous waypoint is no longer refused:
      // the straight run is filled with waypoints so the router can snap the
      // whole line, which turns "draw across town" into two taps. The 50-point
      // cap is what decides whether the tap fits, and the refusal names it.
      // Once start and destination are both placed, the tap is a via point on
      // the way to the destination rather than a new destination: the goal is
      // something the rider chose, not a cursor that follows the last tap.
      const expanded = expandRoutePoints(insertRoutePoint(plannerPoints, { lat: latlng.lat, lng: latlng.lng }))
      if (!expanded.ok) {
        // A refused tap changes nothing about the route already drawn, so it is
        // reported on its own instead of overwriting the route's own status.
        setPlannerNotice(routeTooLongNotice(expanded.required))
        return
      }
      setPlannerNotice('')
      setPlannerRouteStatus('idle')
      alternativesRequest.current++
      alternativesAbort.current?.abort()
      setPlannerAlternatives([])
      setAlternativesStatus('idle')
      setPlannerPoints(expanded.points)
      return
    }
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

  async function placeInformationReport(latlng) {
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
      if (error?.name === 'AbortError') return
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
  }
  function startAdding(nextMode) { resetSelection(); setReportType(nextMode); setMode(nextMode) }
  function startRoutePlanner() { resetSelection(); setMode('route') }
  function resetRoutePlanner() {
    plannerRouteRequest.current++
    plannerRoadAbort.current?.abort()
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    setPlannerPoints([])
    setPlannerRoute([])
    setPlannerRouteStatus('idle')
    setRouteComplete(false)
    setPlannerNotice('')
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
  }
  // One landing place for every exit. The sheet's ×, a finished submission and
  // closing the route sheet all end the same task, so they must not each leave
  // focus somewhere different (or nowhere).
  function endTask() { pendingTrigger.current = mode; resetSelection() }
  useEffect(() => {
    const from = pendingTrigger.current
    if (mode || !from) return
    pendingTrigger.current = null
    modeTriggers.current[from]?.focus?.()
  }, [mode])
  function undoRoutePoint() {
    setPlannerRouteStatus('idle')
    setPlannerNotice('')
    // The waypoint shape changed, so a previously fetched pair of shapes no
    // longer answers the current question.
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    setPlannerPoints((current) => current.slice(0, -1))
  }
  function removeRoutePoint(index) {
    // Removing a point joins its neighbours, so a removal that would leave them
    // more than 1km apart is refused. The route already drawn stays finishable,
    // and the message says how to get the point gone anyway.
    const allowed = canRemoveRoutePoint(plannerPoints, index)
    if (!allowed.ok) { setPlannerNotice(routeRemoveNotice(allowed)); return }
    setPlannerRouteStatus('idle')
    setPlannerNotice('')
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    setPlannerPoints((current) => current.filter((_, position) => position !== index))
  }
  function moveRoutePoint(index, latlng, marker) {
    setPlannerPoints((current) => {
      const accepted = current[index]
      const previous = current[index - 1]
      const next = current[index + 1]
      if ((previous && distanceMeters(previous, latlng) > MAX_POINT_INTERVAL_METERS)
        || (next && distanceMeters(latlng, next) > MAX_POINT_INTERVAL_METERS)) {
        setPlannerNotice(ROUTE_SPACING_NOTICE)
        if (accepted) marker?.setLatLng?.(accepted)
        return current
      }
      setPlannerRouteStatus('idle')
      setPlannerNotice('')
      alternativesRequest.current++
      alternativesAbort.current?.abort()
      setPlannerAlternatives([])
      setAlternativesStatus('idle')
      // A dragged filler stops being filler: the user moved it on purpose, so it
      // becomes a waypoint the router is asked about instead of staying a point
      // that only pads the share list.
      return current.map((point, position) => position === index
        ? { lat: latlng.lat, lng: latlng.lng }
        : point)
    })
  }
  // One tap turns the reports on the line into a route around them: each
  // suggestion is inserted on the stretch it belongs to, then the usual spacing
  // expansion and the debounced re-route do the rest. Nothing is hidden — the
  // notice says how many reports were bypassed and the points stay draggable.
  function applyDetourSuggestions() {
    if (routeComplete || plannerPoints.length < 2) return
    const proposals = detourSuggestions(displayedRoute, reports)
    if (proposals.length === 0) { setPlannerNotice('この線をよける必要のある通報はありません。'); return }
    let next = plannerPoints
    // `detour` is kept alongside `auto` so the sheet can tell "already routed
    // around this" apart from "the filler that pads the share list".
    for (const proposal of proposals) next = insertRoutePoint(next, { ...proposal.point, auto: true, detour: true })
    const expanded = expandRoutePoints(next)
    if (!expanded.ok) {
      setPlannerNotice(`よける案は${expanded.required}点になり、上限${MAX_ROUTE_PLANNER_POINTS}点を超えます。区間を短くしてください。`)
      return
    }
    const bypassed = proposals.reduce((total, proposal) => total + proposal.reportIds.length, 0)
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    adoptedPlannerLine.current = false
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    setPlannerRouteStatus('idle')
    setPlannerPoints(expanded.points)
    setPlannerNotice(`通報${bypassed}件をよける案に更新しました。点はドラッグで調整できます。`)
  }

  // Starting from where the rider is standing removes the first and often the
  // fiddliest tap. A refusal leaves the route untouched and says why.
  function addCurrentLocationPoint(role = 'start') {
    if (locating) return
    if (!navigator.geolocation) { setAlertMessage('この環境では現在地を取得できません。'); return }
    setLocating(true)
    const place = (lat, lng) => {
      setPlannerPoints((current) => {
        const point = { lat, lng }
        const next = role === 'start' ? [point, ...current] : [...current, point]
        const expanded = expandRoutePoints(next)
        if (!expanded.ok) { setPlannerNotice(routeTooLongNotice(expanded.required)); return current }
        return expanded.points
      })
      setPlannerNotice('')
      setPlannerRouteStatus('idle')
    }
    try {
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => { place(coords.latitude, coords.longitude); setLocating(false) },
        () => { setAlertMessage('現在地を取得できません。位置情報の許可を確認してください。'); setLocating(false) },
        { enableHighAccuracy: true, timeout: 10000 },
      )
    } catch {
      setAlertMessage('現在地を取得できません。位置情報の許可を確認してください。')
      setLocating(false)
    }
  }

  function finishRoute() {
    if (plannerPoints.length >= 2 && ['ready', 'fallback'].includes(plannerRouteStatus)) {
      setRouteComplete(true)
      // The drawing sheet's hints talk about dragging and adding points, which the
      // finished panel no longer offers; carrying one over would contradict it.
      setRouteComplete(true)
      // The three most recent routes stay on this device so the weekly commute
      // is one tap, not two map taps every time. Only waypoints and a time are
      // stored — restoring goes back through the same share-link gate.
      const saved = saveRecentRoute(plannerPoints)
      // Only adopt the list when it was really written: a failed save that
      // still showed the route in 最近のルート would be gone on the next reload.
      if (saved.ok) setRecentRoutes(saved.routes)
      // One line, and only when the device refused to keep it: a blocked or
      // full storage must not stop the rider from using the route they made.
      setPlannerNotice(saved.ok ? '' : 'この端末にルートを保存できませんでした。ルートはそのまま使えます。')
    }
  }
  function resumeRoute() { setRouteComplete(false) }
  // Restoring goes through the share-link decoder, not straight into state, so
  // a stored entry can never open a list the planner itself could not reach.
  function restoreRecentRoute(createdAt) {
    const entry = recentRoutes.find((item) => item.createdAt === createdAt)
    if (!entry) return
    try {
      importRoutePoints(decodeRouteParam(encodeRoutePoints(entry.points)))
    } catch {
      setPlannerNotice('保存したルートを開けませんでした。作り直してください。')
    }
  }
  function deleteRecentRoute(createdAt) {
    const result = removeRecentRoute(createdAt)
    if (result.ok) setRecentRoutes(result.routes)
    else setPlannerNotice('最近のルートの削除を保存できませんでした。')
  }
  function clearRecentRouteHistory() {
    const result = clearRecentRoutes()
    if (result.ok) setRecentRoutes(result.routes)
    else setPlannerNotice('最近のルートを消去できませんでした。')
  }
  function dismissIntro(nextMode = null) { writePreference('cycload_intro_seen', '1'); setShowIntro(false); if (nextMode === 'route') startRoutePlanner(); else if (nextMode) startAdding(nextMode) }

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
    if (!navigator.geolocation) { setAlertMessage('この環境では現在地を取得できません。'); return }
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
          setAlertMessage('現在地を取得できません。位置情報の許可を確認してください。')
          setLocating(false)
        },
        { enableHighAccuracy: true, timeout: 10000 },
      )
    } catch {
      setAlertMessage('現在地を取得できません。位置情報の許可を確認してください。')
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
      setAlertMessage('GPXファイルを生成できませんでした。')
    }
  }
  function shareTargetUrl() {
    return buildShareUrl(plannerPoints, `${window.location.origin}${window.location.pathname}`)
  }
  async function handleCopyLink() {
    if (plannerPoints.length < 2) return
    try {
      const ok = await copyTextToClipboard(shareTargetUrl())
      setPlannerNotice(ok ? '共有リンクをコピーしました' : 'リンクをコピーできませんでした')
    } catch {
      setPlannerNotice('リンクをコピーできませんでした')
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
      clipboardWrite: copyTextToClipboard,
      file: file && typeof globalThis.navigator?.canShare === 'function' ? file : null,
      url: shareTargetUrl(),
      title: 'Cycloadルート',
      text: `自転車ルート（${distanceLabel(manualRoute.distance)}）`,
    })
    if (outcome === 'shared-file' || outcome === 'shared-url') setPlannerNotice('共有しました')
    else if (outcome === 'copied') setPlannerNotice('共有先がないためリンクをコピーしました')
  }
  function importRoutePoints(points) {
    // Imported waypoints replace the draft the same way undo/reset do: the
    // shape changed, so fetched alternatives no longer answer it.
    plannerRouteRequest.current++
    plannerRoadAbort.current?.abort()
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    setPlannerRoute([])
    setPlannerRouteStatus('idle')
    setRouteComplete(false)
    setPlannerNotice('')
    setPlannerPoints(points)
  }

  async function handleSubmit(values) {    const start = selectedPoints[0]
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

  async function handleFlag(reportId, reason) { await flagReport(reportId, reason) }
  async function handleHelpful(reportId) {
    const count = await markHelpful(reportId)
    setReports((current) => current.map((report) => report.id === reportId ? { ...report, helpful_count: count } : report))
  }
  async function handleConfirm(reportId) {
    const count = await confirmReport(reportId)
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
    if (selectedPoints.length === 0) return `区間のはじまりをタップ（道路に自動で合わせます${coarsePointer ? '。地図はドラッグで動かせます' : ''}）`
    if (routeStatus === 'too-long') return '点と点の間隔は1km、合計は10kmまでです。もっと近い点をタップしてください'
    if (routeStatus === 'loading') return '道路に沿ったルートを計算中…'
    if (selectedPoints.length === 1) return '区間のおわりをタップ'
    if (routeStatus === 'fallback') return '経路検索に接続できないため直線で結んでいます。必要なら経由点を追加してください'
    return '線を確認して「この区間で決定」を押してください'
  }, [coarsePointer, selectedPoints.length, routeStatus])

  return <div className="app-layout">
    <a className="skip-link" href="#map-workspace">地図へスキップ</a>
    {!isApiConfigured && <div className="demo-banner">デモモード：データと通報キューはこのブラウザにのみ保存されます</div>}
    {/* The map sheet is the app's primary workspace, and turning this element
        into the landmark keeps the flex column and the measured map height
        exactly as they were. */}
    <main id="map-workspace" className="map-wrap" tabIndex={-1}>
      {/* Floating app chrome (Apple Maps style): idle-only so it never overlaps
          the intro card, instruction overlays, or sheets. */}
      {!showIntro && !mode && <div className="float-bar">
        <div className="brand-chip"><img className="brand-icon" src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" /><h1>Cycload</h1></div>
        <div className="top-controls">
          <button className="top-control-btn" onClick={toggleTheme} aria-pressed={darkMode} aria-label={darkMode ? 'ライトモードにする' : 'ダークモードにする'}>{darkMode
            ? <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4.2" fill="currentColor" /><g stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.2 5.2l1.7 1.7M17.1 17.1l1.7 1.7M18.8 5.2l-1.7 1.7M6.9 17.1l-1.7 1.7" /></g></svg>
            : <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M20.4 14.2A8.8 8.8 0 0 1 9.8 3.6a.7.7 0 0 0-.9-.9 10.2 10.2 0 1 0 12.4 12.4.7.7 0 0 0-.9-.9Z" fill="currentColor" /></svg>}</button>
          <button className="top-control-btn" ref={menuButtonRef} onClick={() => setMenuOpen((open) => !open)} aria-expanded={menuOpen} aria-haspopup="menu" aria-label="メニュー"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><g fill="currentColor"><circle cx="5" cy="12" r="1.9" /><circle cx="12" cy="12" r="1.9" /><circle cx="19" cy="12" r="1.9" /></g></svg></button>
        </div>
      </div>}
      {menuOpen && <><div className="menu-scrim" aria-hidden="true" onClick={() => { setMenuOpen(false); menuButtonRef.current?.focus() }} /><div className="menu-popover" role="menu" aria-label="サイトメニュー">
        <button role="menuitem" ref={firstMenuItemRef} onClick={() => { setMenuOpen(false); resetSelection(); setShowIntro(true) }}>使い方</button>
        <a role="menuitem" href={`${import.meta.env.BASE_URL}terms.html`}>利用規約</a>
        <a role="menuitem" href={`${import.meta.env.BASE_URL}privacy.html`}>プライバシー</a>
        {/* The map page has no document footer — its chrome floats over a
            full-bleed map — so the family link lives here, below the site
            links, the way the other branchead pages end with branchead.com. */}
        <a className="menu-family" role="menuitem" href="https://branchead.com/" rel="noopener">branchead.com ↗</a>
      </div></>}
      <MapView mapRef={mapRef} reports={reports} isAddingMode={Boolean(mode) && !(mode === 'route' && routeComplete)} onMapClick={handleMapClick} onBoundsChange={handleBoundsChange} selectedPoints={selectedPoints} selectedRoad={roadGeometry} routePoints={plannerPoints} routeLine={displayedRoute} routeComplete={routeComplete} onMoveRoutePoint={moveRoutePoint} onFlag={handleFlag} onHelpful={handleHelpful} onConfirm={handleConfirm} referenceRoutes={referenceRoutes} referenceFetchedAt={referenceFetchedAt} showReference={showReference} showCoverage={showCoverage} mapApiRef={mapApiRef} />
      {/* The intro card states the three steps in the order a rider meets them,
          because the flow is the product: draw a line, read what other riders
          reported on it, ride it in the app. */}
      {showIntro && !mode && <section className="intro-card" aria-label="Cycloadの使い方"><button className="intro-close" onClick={() => dismissIntro()} aria-label="閉じる"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button><p className="bh-caption">はじめに</p><h2>通りたい道に、点をふたつ。</h2><p>出発地点と目的地をタップすると、あいだを自動でつないで自転車ルートを作ります。通報の多い区間は、よける案もその場で作れます。</p><ol className="intro-steps"><li><span className="step-no">01</span><span><strong>ルートを作る</strong>｜2点をタップ、間は自動補完</span></li><li><span className="step-no">02</span><span><strong>通報を見る</strong>｜段差・工事・通行止めを地図で確認</span></li><li><span className="step-no">03</span><span><strong>アプリでナビ</strong>｜通報をよけた経路で案内</span></li></ol><div className="intro-actions"><button className="intro-primary" onClick={() => dismissIntro('route')}>ルートを作る</button><button className="intro-secondary" onClick={() => dismissIntro()}>地図を見る</button></div><small>投稿・確認は日本国内から。対象はサイクリストです。道路と駐輪場の情報は地図から投稿できます。</small></section>}
      {/* All three notices share one anchored slot, so an error the user must
          notice replaces the load message while it is on screen rather than
          stacking on top of it. The error is announced assertively; the load
          messages are not. The first load has nothing else to show, so it says
          so instead of leaving an empty map with no signal at all. */}
      {alertMessage
        ? <div className="map-notice" role="alert">{alertMessage}</div>
        : <div className="map-notice" role="status">{loadError
          ? '情報を取得できませんでした。地図を動かすと再読み込みします。'
          : loading && reports.length === 0 ? '情報を読み込んでいます…' : ''}</div>}
      {nextCursor && !mode && !loadError && <button className="load-more" onClick={() => loadReports(viewBounds, nextCursor)} disabled={loading}>{loading ? '読み込み中…' : 'この範囲をさらに読み込む'}</button>}
      {/* The empty state keeps its live region mounted and only fills it: a
          region created together with its text is not announced. It speaks for
          the settled state, so a first load in progress never reads as
          "nothing here", and a pan into empty ground still says why. */}
      <div className="map-empty" role="status" aria-live="polite">{initialSearched && !loading && !loadError && reports.length === 0 && !showIntro && !mode
        ? 'この範囲に報告はまだありません。地図を動かすか、最初の1件を投稿してください'
        : ''}</div>
      {/* Posting is a task with a name, two steps and one exit — the same sheet
          shape as the route planner, in the same corner of the screen. It used
          to be a floating hint with no title, and the way out was a キャンセル
          pill in the opposite corner. The status line stays its own polite
          region: the sheet around it must not re-announce on every tap. */}
      {mode === 'road' && !showModal && <PostFlow
        kind="road"
        steps={roadSteps}
        status={instructionText}
        points={selectedPoints.length}
        undoDisabled={selectedPoints.length === 0 || routeStatus === 'loading'}
        decideDisabled={selectedPoints.length < 2 || !['ready', 'fallback'].includes(routeStatus)}
        onAbandon={endTask}
        onUndo={handleUndoLastPoint}
        onDecide={handleFinishSelection}
        returnFocusRef={postSheetRef}
      />}
      {mode === 'information' && !showModal && <PostFlow
        kind="information"
        steps={informationSteps}
        status={snapping ? 'タップした地点を最寄りの道路に合わせています…' : selectedPoints.length > 0 ? 'この場所で投稿するか、地図をタップして選び直してください' : `追加したい場所をタップしてください${coarsePointer ? '（地図はドラッグで動かせます）' : ''}`}
        placed={selectedPoints.length > 0}
        decideDisabled={selectedPoints.length === 0}
        onAbandon={endTask}
        onDecide={() => setShowModal(true)}
        returnFocusRef={postSheetRef}
      />}
      {mode === 'route' && <RoutePlanner points={plannerPoints} route={manualRoute} routeStatus={plannerRouteStatus} steps={routeSteps} notice={plannerNotice} complete={routeComplete} preference={plannerPreference} alternatives={plannerAlternatives} alternativesStatus={alternativesStatus} summary={routeSummary} detours={detours} hasDetourPoints={hasDetourPoints} locating={locating} recentRoutes={recentRoutes} onRestoreRecent={restoreRecentRoute} onDeleteRecent={deleteRecentRoute} onClearRecent={clearRecentRouteHistory} onPreferenceChange={changePlannerPreference} onFetchAlternatives={fetchPlannerAlternatives} onSelectAlternative={selectPlannerAlternative} onApplyDetours={applyDetourSuggestions} onUseCurrentLocation={addCurrentLocationPoint} onUndo={undoRoutePoint} onRemove={removeRoutePoint} onFinish={finishRoute} onResume={resumeRoute} onReset={resetRoutePlanner} onCancel={endTask} onDownload={downloadRoute} onShare={handleShare} onCopyLink={handleCopyLink} onImportPoints={importRoutePoints} onImportError={setPlannerNotice} routeReports={routeReports} />}
      {!mode && !showIntro && <Legend
        showReference={showReference}
        onToggleReference={toggleReference}
        showCoverage={showCoverage}
        onToggleCoverage={() => setShowCoverage((open) => !open)}
        referenceStatus={referenceStatus}
        referenceRoutes={referenceRoutes}
        referenceDetail={referenceDetail}
        referenceError={referenceError}
        referenceTruncated={referenceTruncated}
        onRetryReference={() => viewBounds && loadReference(viewBounds, viewZoom, true)}
      >
        {/* Filtering `reports` needs no request: the list is a second reading of
            what the map already fetched. */}
        <NearbyReports reports={reports} mapCenter={viewCenter} loading={loading} onSelect={focusReport} />
      </Legend>}
      {/* While a task is open the sheet carries every control it needs, so the
          four-action bar is idle-state only. The old floating キャンセル was a
          second exit in the opposite corner, competing with the sheet's own ×. */}
      {!mode && <div className="map-actions" role="group" aria-label="地図の操作">
        <button className="map-action" onClick={moveToCurrentLocation} aria-disabled={locating} aria-busy={locating}>{locating ? '現在地を取得中…' : '現在地'}</button>
        <button className="map-action" ref={(node) => { modeTriggers.current.information = node }} onClick={() => startAdding('information')}><span className="label-full">場所を投稿</span><span className="label-short">場所投稿</span></button>
        <button className="map-action secondary" ref={(node) => { modeTriggers.current.road = node }} onClick={() => startAdding('road')}><span className="label-full">道路を投稿</span><span className="label-short">道路投稿</span></button>
        <button className="map-action primary" ref={(node) => { modeTriggers.current.route = node }} onClick={startRoutePlanner}><span className="label-full">ルートを作る</span><span className="label-short">ルート作成</span></button>
      </div>}
    </main>
    {showModal && selectedPoints[0] && <ReportModal reportType={reportType} steps={reportType === 'information' ? informationSteps : roadSteps} onSubmit={handleSubmit} onCancel={closeReportForm} returnFocusRef={postSheetRef} />}
    {showThanks && <div className="thanks" role="status" aria-live="polite" onAnimationEnd={() => setShowThanks(false)}><span>投稿しました</span><small>情報の共有ありがとうございます。</small></div>}
  </div>
}
