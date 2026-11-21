import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import MapView from './components/MapView.jsx'
import ReportModal from './components/ReportModal.jsx'
import RoutePlanner from './components/RoutePlanner.jsx'
import { getReports, addReport, flagReport, markHelpful, confirmReport, isApiConfigured } from './lib/storage.js'
import { aggregateReports } from './lib/reportAggregation.js'
import { fetchBicycleRoute, fetchBicycleRouteCandidates, snapPointToRoad } from './lib/bicycleRouting.js'
import { rankCandidates } from './lib/routeScoring.js'
import { MAX_ROUTE_PLANNER_POINTS, distanceMeters, pathDistanceMeters } from './lib/distance.js'
// Two-waypoint taps are enough to draw a route: the run between them is filled
// with waypoints (routeFill) and the reports on the line are turned into detour
// suggestions (routeSuggest). Both are pure and tested without a browser.
import { deleteRoutePoint, expandRoutePoints, insertRoutePoint, insertTapIntoRoute, replaceRoutePoint, reverseRoutePoints, sampleRoutePoints } from './lib/routeFill.js'
import { detourSuggestions, reportsOnRoute, routeReportSummary } from './lib/routeSuggest.js'
import { createDebouncer } from './lib/debounce.js'
import { canAddRoadPoint, distanceLabel, isRoadReportTooLong } from './lib/routeLimits.js'
import { DIFFICULTY_LEVELS } from './lib/difficulty.js'
import { routeToGpx } from './lib/gpx.js'
import { buildShareUrl, decodeRouteParam } from './lib/routeShare.js'
import { copyTextToClipboard, shareRoute } from './lib/share.js'
import { fetchCycleReference, isReferenceBoundsAllowed, referenceBlockReason, REFERENCE_KIND_STYLES } from './lib/cycleReference.js'
import { fetchStaticReference } from './lib/staticReference.js'

// Pausing this long after the last edit is enough to skip requests for edits the
// user immediately undid, without making the line feel stale.
const ROUTE_PLANNER_DEBOUNCE_MS = 400
// A scroll-wheel zoom or a momentum drag ends several times in quick succession.
// Waiting for it to settle keeps one pan to one request and one re-aggregation.
const BOUNDS_DEBOUNCE_MS = 250

// Point numbers are 1-based, matching the labels in the planner's point list.
// The placement, drag, delete and share paths all repair their own spacing with
// fillers, so the 1km rule never refuses an edit the rider is halfway through:
// the 50-point budget is the only refusal left, and every refusal names both
// what it would have taken and what to do instead.
// A tap further away than the 50-point budget allows is the only refusal left
// in the route planner, so its message says what to do instead.
const routeTooLongNotice = (required) => `この区間は遠すぎます（${required}点必要、上限${MAX_ROUTE_PLANNER_POINTS}点）。途中をタップして区切ってください。`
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
  const [snapping, setSnapping] = useState(false)
  const [alertMessage, setAlertMessage] = useState('')
  const [legendOpen, setLegendOpen] = useState(() => !matchMedia('(max-width: 600px)').matches)
  const [showIntro, setShowIntro] = useState(() => readPreference('cycload_intro_seen', null) !== '1')
  const [darkMode, setDarkMode] = useState(() => readPreference('cycload_theme', null) === 'dark' || (readPreference('cycload_theme', null) === null && matchMedia('(prefers-color-scheme: dark)').matches))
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
  const informationRequest = useRef(0)
  const referenceRequest = useRef(0)
  const referenceAbort = useRef(null)
  const mapRef = useRef()
  const menuButtonRef = useRef(null)
  const firstMenuItemRef = useRef(null)
  const informationButton = useRef(null)
  const roadButton = useRef(null)
  // The route's action history, newest last: either a placement
  // ({ kind: 'point', lat, lng }) or a direction swap ({ kind: 'reverse' }).
  // Undo reverts the newest action it can still apply — the point it placed,
  // wherever it landed, or the swap by swapping back — and falls back to the
  // historical tail-drop once the history is stale or empty. Editing flows
  // that move or remove existing waypoints clear it, because positions no
  // longer name the same intent.
  const placedStack = useRef([])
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
  // Coarse pointers (phones, tablets) place points with a held press so a
  // panning tap never drops a waypoint; fine pointers keep click-to-place.
  const coarsePointer = useMemo(
    () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches,
    [],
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

  const loadReports = useCallback(async (bounds, cursor = null) => {
    if (!bounds) return
    const requestId = ++reportRequest.current
    setLoading(true)
    setLoadError(false)
    try {
      const data = await getReports({ bounds, cursor })
      if (requestId !== reportRequest.current) return
      setReports((current) => aggregateReports(cursor ? [...current.flatMap((report) => report.source_reports || [report]), ...data.reports] : data.reports).aggregatedReports)
      setNextCursor(data.next_cursor)
    } catch (err) { console.error('レポートの読み込みに失敗しました:', err); setLoadError(true) }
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
      setReferenceStatus(merged.length ? 'ready' : 'empty')
    } catch (error) {
      if (requestId !== referenceRequest.current || controller.signal.aborted) return
      if (error instanceof RangeError) {
        setReferenceRoutes([])
        setReferenceError('')
        setReferenceDetail('standard')
        setReferenceFetchedAt(null)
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
        setReferenceStatus('ready')
        return
      }
      setReferenceRoutes([])
      setReferenceDetail('standard')
      setReferenceFetchedAt(null)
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
    const { zoom, ...bounds } = next || {}
    moveEnd.schedule(() => { setViewBounds(bounds); setViewZoom(zoom ?? null); loadReports(bounds); loadReference(bounds, zoom, showReferenceRef.current) })
  }, [loadReports, loadReference, moveEnd])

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
  function addRouteWaypoint(latlng, { near, successNotice = '' } = {}) {
    if (routeComplete) return
    const inserted = insertTapIntoRoute(plannerPoints, { lat: latlng.lat, lng: latlng.lng }, { near })
    if (!inserted.ok) {
      // A refused placement changes nothing about the route already drawn, so
      // it is reported on its own instead of overwriting the route's status.
      // A near-duplicate tap says what it hit: silence would read as the map
      // ignoring the tap, which is the stress this exists to remove.
      setPlannerNotice(inserted.reason === 'duplicate'
        ? 'そこにはすでに点があります。別の場所を選んでください。'
        : routeTooLongNotice(inserted.required))
      return
    }
    setPlannerNotice(successNotice)
    setPlannerRouteStatus('idle')
    alternativesRequest.current++
    alternativesAbort.current?.abort()
    setPlannerAlternatives([])
    setAlternativesStatus('idle')
    placedStack.current.push({ kind: 'point', lat: latlng.lat, lng: latlng.lng })
    setPlannerPoints(inserted.points)
  }
  // Dropping a line handle is the same placement a tap makes, narrowed to the
  // stretch the handle was grabbed on: the bend the rider asked for is local,
  // and the debounced re-route snaps the line through the new point.
  function handleRouteHandleDrop(latlng, near) {
    addRouteWaypoint(latlng, { near, successNotice: 'ここを通るように点を追加しました。位置はドラッグで直せます。' })
  }

  function handleMapClick(latlng) {
    if (!mode) return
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
    setSelectedPoints([point ?? latlng]); setShowModal(true); setMode(null)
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
  }
  function startAdding(nextMode) { resetSelection(); setReportType(nextMode); setMode(nextMode) }
  function startRoutePlanner() { resetSelection(); setMode('route') }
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
  }
  function closeRoutePlanner() { resetSelection() }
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
  function removeRoutePoint(index) {
    // Deleting a point joins its neighbours, which the expansion repairs with
    // fillers — the same repair a drag gets, so both edit gestures behave the
    // same way. The 50-point budget is the only refusal left.
    const removed = deleteRoutePoint(plannerPoints, index)
    if (!removed.ok) {
      setPlannerNotice(removed.reason === 'too-many'
        ? `この点を消すと必要な点が${removed.required}点になり、上限${MAX_ROUTE_PLANNER_POINTS}点を超えます。代わりに近くの点をドラッグしてまとめてください。`
        : 'この点は消せませんでした。')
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
  function moveRoutePoint(index, latlng, marker) {
    // A waypoint can now be dragged any distance: the same expansion that
    // fills a far tap repairs the gaps the drag creates, so the 1km rule no
    // longer refuses an edit the rider is midway through. The 50-point budget
    // is the only refusal left, and it keeps both the list and the marker
    // where they were, so nothing is lost by trying.
    const moved = replaceRoutePoint(plannerPoints, index, { lat: latlng.lat, lng: latlng.lng })
    if (!moved.ok) {
      setPlannerNotice(moved.reason === 'too-many'
        ? `この位置だと必要な点が${moved.required}点になり、上限${MAX_ROUTE_PLANNER_POINTS}点を超えます。もっと近くにドラッグしてください。`
        : '点をその位置へ動かせませんでした。')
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
    placedStack.current.length = 0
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
        placedStack.current.push({ kind: 'point', lat: point.lat, lng: point.lng })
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
      setPlannerNotice('')
    }
  }
  function resumeRoute() { setRouteComplete(false) }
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
    setPlannerNotice(undoing ? 'ルートの向きをもとに戻しました。' : 'ルートの向きを逆にしました。出発と目的地が入れ替わります。')
  }
  function dismissIntro(nextMode = null) { writePreference('cycload_intro_seen', '1'); setShowIntro(false); if (nextMode === 'route') startRoutePlanner(); else if (nextMode) startAdding(nextMode) }

  function toggleTheme() { setDarkMode((current) => { writePreference('cycload_theme', current ? 'light' : 'dark'); return !current }) }
  function handleFinishSelection() { if (selectedPoints.length > 1 && ['ready', 'fallback'].includes(routeStatus)) { setMode(null); setShowModal(true) } }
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
    placedStack.current.length = 0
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
    resetSelection(); setShowThanks(true); await loadReports(viewBounds)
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
  const instructionText = useMemo(() => {
    if (selectedPoints.length === 0) return `① 区間のはじまりを${coarsePointer ? '長押し' : 'タップ'}（道路に自動で合わせます）`
    if (routeStatus === 'too-long') return `点と点の間隔は1km、合計は10kmまでです。もっと近い点を${coarsePointer ? '長押し' : 'タップ'}してください`
    if (routeStatus === 'loading') return '道路に沿ったルートを計算中…'
    if (selectedPoints.length === 1) return `② 区間のおわりを${coarsePointer ? '長押し' : 'タップ'}`
    if (routeStatus === 'fallback') return '経路検索に接続できないため直線で結んでいます。必要なら経由点を追加してください'
    return '線を確認して「この区間で決定」を押してください'
  }, [coarsePointer, selectedPoints.length, routeStatus])

  return <div className={`app-layout${darkMode?' dark':''}`}>
    <a className="skip-link" href="#map-workspace">地図へスキップ</a>
    {!isApiConfigured && <div className="demo-banner">デモモード：データと通報キューはこのブラウザにのみ保存されます</div>}
    {/* The map sheet is the app's primary workspace, and turning this element
        into the landmark keeps the flex column and the measured map height
        exactly as they were. */}
    <main id="map-workspace" className="map-wrap" tabIndex={-1}>
      {/* Floating app chrome (Apple Maps style): idle-only so it never overlaps
          the intro card, instruction overlays, or sheets. */}
      {!showIntro && !mode && <div className="float-bar">
        <div className="brand-chip"><img className="brand-icon" src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" /><div><h1>Cycload</h1><p className="bh-caption">Route map</p></div></div>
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
      </div></>}
      <MapView mapRef={mapRef} reports={reports} isAddingMode={Boolean(mode) && !(mode === 'route' && routeComplete)} onMapClick={handleMapClick} onBoundsChange={handleBoundsChange} selectedPoints={selectedPoints} selectedRoad={roadGeometry} routePoints={plannerPoints} routeLine={displayedRoute} routeComplete={routeComplete} routeHandles={mode === 'route' && !routeComplete && !coarsePointer} onMoveRoutePoint={moveRoutePoint} onRouteHandleDrop={handleRouteHandleDrop} onFlag={handleFlag} onHelpful={handleHelpful} onConfirm={handleConfirm} referenceRoutes={referenceRoutes} referenceFetchedAt={referenceFetchedAt} showReference={showReference} showCoverage={showCoverage} />
      {/* The intro card states the three steps in the order a rider meets them,
          because the flow is the product: draw a line, read what other riders
          reported on it, ride it in the app. */}
      {showIntro && !mode && <section className="intro-card" aria-label="Cycloadの使い方"><button className="intro-close" onClick={() => dismissIntro()} aria-label="閉じる"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button><p className="bh-caption">01 — はじめに</p><h2>通りたい道に、点をふたつ。</h2><p>出発地点と目的地をタップすると、あいだを自動でつないで自転車ルートを作ります。通報の多い区間は、よける案もその場で作れます。</p><ol className="intro-steps"><li><span className="step-no">01</span><span><strong>ルートを作る</strong>｜2点をタップ、間は自動補完</span></li><li><span className="step-no">02</span><span><strong>通報を見る</strong>｜段差・工事・通行止めを地図で確認</span></li><li><span className="step-no">03</span><span><strong>アプリでナビ</strong>｜通報をよけた経路で案内</span></li></ol><div className="intro-actions"><button className="intro-primary" onClick={() => dismissIntro('route')}>ルートを作る</button><button className="intro-secondary" onClick={() => dismissIntro()}>地図を見る</button></div><small>投稿・確認は日本国内から。対象はサイクリストです。道路と駐輪場の情報は地図から投稿できます。</small></section>}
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
      {/* The instruction is the only feedback a silent tap rejection produces, so
          it is its own live region: announcing the overlay would repeat the
          action buttons on every state change. */}
      {mode === 'road' && <div className="instruction-overlay"><div role="status" aria-live="polite">{instructionText}</div><div className="instruction-actions"><button className="instruction-btn" onClick={handleUndoLastPoint} disabled={selectedPoints.length < 2 || routeStatus === 'loading'}>最後の点を戻す</button><button className="instruction-btn primary" onClick={handleFinishSelection} disabled={selectedPoints.length < 2 || !['ready', 'fallback'].includes(routeStatus)}>この区間で決定</button></div></div>}
      {mode === 'information' && <div className="instruction-overlay"><div role="status" aria-live="polite">{snapping ? 'タップした地点を最寄りの道路に合わせています…' : '追加したい場所をタップしてください'}</div></div>}
      {mode === 'route' && <RoutePlanner points={plannerPoints} route={manualRoute} routeStatus={plannerRouteStatus} notice={plannerNotice} complete={routeComplete} preference={plannerPreference} alternatives={plannerAlternatives} alternativesStatus={alternativesStatus} summary={routeSummary} detours={detours} hasDetourPoints={hasDetourPoints} locating={locating} onPreferenceChange={changePlannerPreference} onFetchAlternatives={fetchPlannerAlternatives} onSelectAlternative={selectPlannerAlternative} onApplyDetours={applyDetourSuggestions} onUseCurrentLocation={addCurrentLocationPoint} onUndo={undoRoutePoint} onRemove={removeRoutePoint} onFinish={finishRoute} onResume={resumeRoute} onReset={resetRoutePlanner} onReverse={reverseRoute} onCancel={closeRoutePlanner} onDownload={downloadRoute} onShare={handleShare} onCopyLink={handleCopyLink} onImportPoints={importRoutePoints} onImportError={setPlannerNotice} routeReports={routeReports} />}
      {!mode && !showIntro && <section className={`legend${legendOpen?'':' collapsed'}`} aria-label="地図の凡例"><button className="legend-toggle" onClick={()=>setLegendOpen(open=>!open)} aria-expanded={legendOpen}><span className="caption bh-caption">地図の見方</span><span className="glyph" aria-hidden="true">{legendOpen?'−':'＋'}</span></button>{legendOpen&&<div className="legend-body"><div className="legend-item"><span className="legend-dot info" />駐輪場などの便利情報</div>{DIFFICULTY_LEVELS.map((level) => <div className="legend-item" key={level.value}><span className="legend-color" style={{ background: level.color }} />{level.label}：{level.description}</div>)}<div className="legend-note">点線はまだ確認が少ない情報です</div><div className="legend-reference"><label className="legend-reference-toggle"><input type="checkbox" checked={showReference} onChange={toggleReference} /> 自転車レーン参照(テスト)</label>{REFERENCE_KIND_STYLES.map((group) => <div className="legend-item" key={group.label}><span className="legend-color reference" style={{ background: group.color, borderColor: group.color, borderStyle: group.dashed ? 'dashed' : 'solid' }} />{group.label}</div>)}<div className="legend-note">OSM＋東京都公開データ。報告の5色とは別体系です。ズーム14以上で狭く寄せると歩行者自転車道まで含みます</div><div className="legend-note" role="status">{
        !showReference ? 'OFF:ONにすると狭い範囲だけ取得します'
        : referenceStatus === 'loading' ? '参照データを取得中…'
        : referenceStatus === 'ready' ? (() => {
            const extra = referenceRoutes.filter((r) => r.source !== 'osm' && r.source !== 'osm-route').length
            const osm = referenceRoutes.length - extra
            return `表示中 ${referenceRoutes.length}件（OSM ${osm}${extra ? `・公開データ ${extra}` : ''}）${referenceDetail === 'full' ? '・歩行者自転車道まで含む' : ''}・24時間で期限切れ`
          })()
        : referenceStatus === 'empty' ? 'この範囲に参照データはありません'
        : referenceStatus === 'zoomed-out' ? 'もっとズームイン(14以上)すると表示します'
        : referenceStatus === 'too-wide' ? '範囲が広すぎます。拡大してください'
        : referenceStatus === 'error' ? `参照の取得に失敗しました${referenceError ? `（${referenceError}）` : ''}。地図を動かすと再試行します`
        : '地図を動かすと取得します'
      }</div><div className="legend-note">出典:© OpenStreetMap contributors(ODbL)＋各公開データ。報告DBには保存しません。走行可否は現地確認を。</div>{showReference && referenceStatus === 'error' && <button className="route-text-button" onClick={() => viewBounds && loadReference(viewBounds, viewZoom, true)}>再試行する</button>}<div className="legend-reference"><label className="legend-reference-toggle"><input type="checkbox" checked={showCoverage} onChange={() => setShowCoverage((open) => !open)} /> 通報カバレッジ(テスト)</label><div className="legend-item"><span className="legend-color" style={{ background: '#334155', opacity: 0.3, border: 0 }} />通報のある約1.1km角のセル（濃いほど件数多的）</div><div className="legend-note">読み込み済みの通報から作るため外部へ通信しません。色のない所は通報がまだないか、読み込んでいない範囲です。「この範囲をさらに読み込む」で広がります</div></div></div></div>}</section>}
      <div className={`map-actions${mode ? ' mode-active' : ''}`} role="group" aria-label="地図の操作">
        {!mode && <button className="map-action" onClick={moveToCurrentLocation} aria-disabled={locating} aria-busy={locating}>{locating ? '現在地を取得中…' : '現在地'}</button>}
        {mode ? <button className="map-action cancel" onClick={mode === 'route' ? closeRoutePlanner : resetSelection}>キャンセル</button> : <><button className="map-action" onClick={() => startAdding('information')} ref={informationButton}><span className="label-full">場所を投稿</span><span className="label-short">場所投稿</span></button><button className="map-action secondary" onClick={() => startAdding('road')} ref={roadButton}><span className="label-full">道路を投稿</span><span className="label-short">道路投稿</span></button><button className="map-action primary" onClick={startRoutePlanner}><span className="label-full">ルートを描く</span><span className="label-short">ルート作成</span></button></>}
      </div>
    </main>
    {showModal && selectedPoints[0] && <ReportModal reportType={reportType} onSubmit={handleSubmit} onCancel={resetSelection} returnFocusRef={reportType === 'information' ? informationButton : roadButton} />}
    {showThanks && <div className="thanks" role="status" aria-live="polite" onAnimationEnd={() => setShowThanks(false)}><span>投稿しました</span><small>情報の共有ありがとうございます。</small></div>}
  </div>
}
