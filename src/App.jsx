import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import MapView from './components/MapView.jsx'
import ReportModal from './components/ReportModal.jsx'
import RoutePlanner from './components/RoutePlanner.jsx'
import SelectionToolbar from './components/SelectionToolbar.jsx'
import { getReports, addReport, flagReport, markHelpful, confirmReport, isApiConfigured } from './lib/storage.js'
import { aggregateReports, roadsOverlap } from './lib/reportAggregation.js'
import { fetchBicycleRoute, fetchBicycleRouteCandidates, snapPointToRoad } from './lib/bicycleRouting.js'
import { rankCandidates } from './lib/routeScoring.js'
import { MAX_POINT_INTERVAL_METERS, distanceMeters, pathDistanceMeters } from './lib/distance.js'
import { createDebouncer } from './lib/debounce.js'
import { canAddRoadPoint, canAddRoutePoint, canRemoveRoutePoint, distanceLabel, isRoadReportTooLong } from './lib/routeLimits.js'
import { strokeToWaypoints, applyEraser } from './lib/paintStroke.js'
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

// The 1km spacing rule is enforced in the client as well as in the router, so a
// refusal has to say what went wrong and what to do instead. Point numbers are
// 1-based, matching the labels in the planner's point list.
const ROUTE_SPACING_NOTICE = '点と点の間隔は1kmまでです。もっと近くに置いてください。'
const routeRemoveNotice = ({ index, meters }) => `ポイント${index + 1}を消すと、ポイント${index}とポイント${index + 2}の間隔が${distanceLabel(meters)}になり、1kmを超えてしまいます。後ろの点を先に消すか、地図で点をドラッグして近づけてください。`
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
  // Paint mode: 'pen' | 'eraser' | null (null = traditional tap placement).
  const [paintMode, setPaintMode] = useState(null)
  const [rawStroke, setRawStroke] = useState([])
  const routeRequest = useRef(0)
  const roadAbort = useRef(null)
  const plannerRouteRequest = useRef(0)
  const plannerRoadAbort = useRef(null)
  const alternativesRequest = useRef(0)
  const alternativesAbort = useRef(null)
  const reportRequest = useRef(0)
  const informationRequest = useRef(0)
  const referenceRequest = useRef(0)
  const referenceAbort = useRef(null)
  const mapRef = useRef()
  const menuButtonRef = useRef(null)
  const firstMenuItemRef = useRef(null)
  const informationButton = useRef(null)
  const roadButton = useRef(null)
  const displayedRoute = useMemo(
    () => plannerRouteStatus === 'ready' ? plannerRoute : plannerPoints.map(({ lat, lng }) => [lat, lng]),
    [plannerPoints, plannerRoute, plannerRouteStatus],
  )
  const manualRoute = useMemo(() => ({    points: displayedRoute,
    distance: pathDistanceMeters(displayedRoute),
  }), [displayedRoute])
  // Road reports that stay on the drawn route, judged with the same geometry
  // overlap that the map display and the navigation penalties use. The planner
  // line itself is not report-penalized (the bicycle router has no report data),
  // so this count is what tells the rider what awaits on the line — and what
  // the アプリでナビ handoff recalculates around through the Worker.
  // Coverage note: reports are fetched by the visible map bounds, so a route
  // disappearing past the viewport edge is judged only for the visible part.
  const routeReports = useMemo(() => {
    if (mode !== 'route' || !routeComplete || displayedRoute.length < 2) return []
    const routeProxy = { road_geometry: displayedRoute }
    return reports.filter((report) => report.report_type === 'road' && roadsOverlap(report, routeProxy))
  }, [mode, routeComplete, displayedRoute, reports])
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
  // An unreadable link is ignored silently to never break first paint.
  useEffect(() => {
    try {
      const raw = new URLSearchParams(window.location.search).get('route')
      if (!raw) return
      const points = decodeRouteParam(raw)
      setPlannerPoints(points)
      setMode('route')
      setShowIntro(false)
    } catch {
      // Leave the map as-is; a stale or hand-edited link is not an error.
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
      const route = await fetchBicycleRoute(points, { signal: controller.signal })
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
    // Placing or dragging several points in a row only needs the final shape, so
    // wait for the user to pause instead of firing a request per change, and stop
    // any request already in flight the moment the shape changes again.
    const timer = setTimeout(() => updatePlannerRoute(plannerPoints), ROUTE_PLANNER_DEBOUNCE_MS)
    return () => { clearTimeout(timer); plannerRoadAbort.current?.abort() }
  }, [mode, plannerPoints])

  // Auto-proposal is button-triggered, not per-keystroke: one proxy request
  // returns both shapes and counts as one rate-limit row. Re-ranking on
  // preference change or newly loaded reports needs no new request.
  async function fetchPlannerAlternatives() {
    if (plannerPoints.length !== 2 || routeComplete) return
    const requestId = ++alternativesRequest.current
    alternativesAbort.current?.abort()
    const controller = new AbortController()
    alternativesAbort.current = controller
    setAlternativesStatus('loading')
    try {
      const candidates = await fetchBicycleRouteCandidates(plannerPoints, { signal: controller.signal })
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
    // Choosing needs no new router request: the candidate geometry is already
    // resolved and drawable, so adopt it as the planner route directly.
    plannerRouteRequest.current++
    plannerRoadAbort.current?.abort()
    setPlannerRoute(chosen.points)
    setPlannerRouteStatus('ready')
    setPlannerNotice('')
  }

  function handleMapClick(latlng) {
    if (!mode) return
    if (paintMode != null) return
    if (mode === 'route') {
      if (routeComplete) return
      // Every waypoint costs a request to the public router, so refuse past the
      // cap instead of queueing one that will only time out.
      const allowed = canAddRoutePoint(plannerPoints, latlng)
      // A refused tap changes nothing about the route already drawn, so it is
      // reported on its own instead of overwriting the route's own status.
      if (!allowed.ok) { if (allowed.reason === 'too-long') setPlannerNotice(ROUTE_SPACING_NOTICE); return }
      setPlannerNotice('')
      setPlannerRouteStatus('idle')
      alternativesRequest.current++
      alternativesAbort.current?.abort()
      setPlannerAlternatives([])
      setAlternativesStatus('idle')
      setPlannerPoints((current) => [...current, latlng])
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
    setSelectedPoints([point ?? latlng]); setShowModal(true); setMode(null)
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
    setPaintMode(null)
    setRawStroke([])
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
  function closeRoutePlanner() { resetSelection() }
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
      return current.map((point, position) => position === index ? latlng : point)
    })
  }
  function finishRoute() {
    if (plannerPoints.length >= 2 && ['ready', 'fallback'].includes(plannerRouteStatus)) {
      setRouteComplete(true)
      setPaintMode(null)
      setRawStroke([])
    }
  }
  function resumeRoute() { setRouteComplete(false) }
  function dismissIntro(nextMode = null) { writePreference('cycload_intro_seen', '1'); setShowIntro(false); if (nextMode === 'route') startRoutePlanner(); else if (nextMode) startAdding(nextMode) }

  function finalizePaintStroke(waypoints) {
    if (mode === 'route') {
      setPlannerPoints(waypoints)
      setPlannerNotice('')
      setRawStroke([])
    } else {
      setSelectedPoints(waypoints)
      updateRoadRoute(waypoints)
      setRawStroke([])
    }
  }

  function onPaintStroke(points, isFinal) {
    // The live preview is drawn inside PaintHandler and never passes through
    // React state — lifting every move re-rendered every report at rAF rate
    // and made the pen stutter. Only the finalized stroke arrives here.
    if (!isFinal) return
    if (paintMode === 'eraser') {
      setRawStroke([])
      return
    }
    const kind = mode === 'route' ? 'route' : 'road'
    const result = strokeToWaypoints(points, kind)
    if (!result.ok) {
      // Keep the raw line visible and show the existing notice.
      if (result.reason === 'too-many') {
        setRawStroke(points)
        if (mode === 'route') setPlannerNotice('ルートは50点までです。短く区切ってください。')
        else setAlertMessage('道路報告は500点までです。短く区切ってください。')
      } else if (result.reason === 'too-long') {
        setRawStroke(points)
        if (mode === 'route') setPlannerNotice(ROUTE_SPACING_NOTICE)
        else setAlertMessage('なぞりが長すぎます。短く区切ってください。')
      } else {
        // too-few: a near-zero-length stroke, no message, no stale line.
        setRawStroke([])
      }
      return
    }
    finalizePaintStroke(result.waypoints)
  }

  function onPaintErase({ trail, radiusMeters }) {
    if (paintMode !== 'eraser') return
    const points = mode === 'route' ? plannerPoints : selectedPoints
    const rest = applyEraser(points, trail, radiusMeters)
    if (rest.length === 0) {
      if (mode === 'route') setPlannerPoints([])
      else { setSelectedPoints([]); updateRoadRoute([]) }
      setRawStroke([])
      // Full erase returns to the idle (tap) state so the next stroke can draw.
      setPaintMode(null)
      return
    }
    finalizePaintStroke(rest)
  }

  function toggleTheme() { setDarkMode((current) => { writePreference('cycload_theme', current ? 'light' : 'dark'); return !current }) }
  function handleFinishSelection() { if (selectedPoints.length > 1 && ['ready', 'fallback'].includes(routeStatus)) { setMode(null); setPaintMode(null); setRawStroke([]); setShowModal(true) } }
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
    if (paintMode != null) {
      if (paintMode === 'eraser') return 'なぞった部分の点を消します。'
      return coarsePointer
        ? '一本指でなぞると道路に吸着します。二本指で移動・拡大できます。'
        : 'ドラッグでなぞると道路に吸着します。'
    }
    if (mode === 'route') {
      if (routeComplete) return ''
      if (plannerPoints.length === 0) return `① 出発地点を${coarsePointer ? '長押し' : 'タップ'}（道路に自動で合わせます）`
      if (plannerRouteStatus === 'too-long') return `点と点の間隔は1kmまでです。もっと近い点を${coarsePointer ? '長押し' : 'タップ'}してください`
      if (plannerRouteStatus === 'loading') return '道路に沿ったルートを計算中…'
      if (plannerPoints.length === 1) return `② 途中寄りたい場所や目的地を${coarsePointer ? '長押し' : 'タップ'}`
      if (plannerRouteStatus === 'fallback') return '経路検索に接続できないため直線で結んでいます。必要なら経由点を追加してください'
      return '線を確認して「ルートを完成」を押してください'
    }
    if (selectedPoints.length === 0) return `① 区間のはじまりを${coarsePointer ? '長押し' : 'タップ'}（道路に自動で合わせます）`
    if (routeStatus === 'too-long') return `点と点の間隔は1km、合計は10kmまでです。もっと近い点を${coarsePointer ? '長押し' : 'タップ'}してください`
    if (routeStatus === 'loading') return '道路に沿ったルートを計算中…'
    if (selectedPoints.length === 1) return `② 区間のおわりを${coarsePointer ? '長押し' : 'タップ'}`
    if (routeStatus === 'fallback') return '経路検索に接続できないため直線で結んでいます。必要なら経由点を追加してください'
    return '線を確認して「この区間で決定」を押してください'
  }, [coarsePointer, paintMode, mode, routeComplete, plannerPoints.length, plannerRouteStatus, selectedPoints.length, routeStatus])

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
      </div></>}
      <MapView mapRef={mapRef} reports={reports} isAddingMode={Boolean(mode) && !(mode === 'route' && routeComplete)} onMapClick={handleMapClick} onBoundsChange={handleBoundsChange} selectedPoints={selectedPoints} selectedRoad={roadGeometry} routePoints={plannerPoints} routeLine={displayedRoute} routeComplete={routeComplete} onMoveRoutePoint={moveRoutePoint} onFlag={handleFlag} onHelpful={handleHelpful} onConfirm={handleConfirm} referenceRoutes={referenceRoutes} referenceFetchedAt={referenceFetchedAt} showReference={showReference} showCoverage={showCoverage} paintMode={paintMode} rawStroke={rawStroke} onPaintStroke={onPaintStroke} onPaintErase={onPaintErase} paintColor={mode === 'route' ? '#2563eb' : '#087f5b'} />
      {showIntro && !mode && <section className="intro-card" aria-label="Cycloadの使い方"><button className="intro-close" onClick={() => dismissIntro()} aria-label="閉じる"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button><h2>Cycloadの使い方</h2><p>サイクリスト向けに、道路の情報を地図で確認し、通りたい道に沿って点を置いてルートを手動で描けます。</p><div className="intro-actions"><button className="intro-primary" onClick={() => dismissIntro('route')}>ルートを描く</button><button className="intro-secondary" onClick={() => dismissIntro()}>地図を見る</button></div><small>道路や駐輪場の情報も地図から投稿できます。対象はサイクリストです。投稿・確認は日本国内から。</small></section>}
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
      {mode === 'road' && <SelectionToolbar text={instructionText} paintMode={paintMode} onPaintModeChange={setPaintMode} undoDisabled={selectedPoints.length < 2 || routeStatus === 'loading'} onUndo={handleUndoLastPoint} primaryLabel="この区間で決定" primaryDisabled={selectedPoints.length < 2 || !['ready', 'fallback'].includes(routeStatus)} onPrimary={handleFinishSelection} />}
      {mode === 'route' && !routeComplete && <SelectionToolbar docked text={instructionText} paintMode={paintMode} onPaintModeChange={setPaintMode} undoDisabled={plannerPoints.length < 2 || plannerRouteStatus === 'loading'} onUndo={undoRoutePoint} primaryLabel="ルートを完成" primaryDisabled={plannerPoints.length < 2 || !['ready', 'fallback'].includes(plannerRouteStatus)} onPrimary={finishRoute} />}
      {mode === 'information' && <div className="instruction-overlay"><div role="status" aria-live="polite">{snapping ? 'タップした地点を最寄りの道路に合わせています…' : '追加したい場所をタップしてください'}</div></div>}
      {mode === 'route' && <RoutePlanner points={plannerPoints} route={manualRoute} notice={plannerNotice} complete={routeComplete} preference={plannerPreference} alternatives={plannerAlternatives} alternativesStatus={alternativesStatus} onPreferenceChange={changePlannerPreference} onFetchAlternatives={fetchPlannerAlternatives} onSelectAlternative={selectPlannerAlternative} onRemove={removeRoutePoint} onResume={resumeRoute} onReset={resetRoutePlanner} onCancel={closeRoutePlanner} onDownload={downloadRoute} onShare={handleShare} onCopyLink={handleCopyLink} onImportPoints={importRoutePoints} onImportError={setPlannerNotice} routeReports={routeReports} />}
      {!mode && !showIntro && <section className={`legend${legendOpen?'':' collapsed'}`} aria-label="地図の凡例"><button className="legend-toggle" onClick={()=>setLegendOpen(open=>!open)} aria-expanded={legendOpen}>地図の見方 {legendOpen?'−':'＋'}</button>{legendOpen&&<div className="legend-body"><div className="legend-item"><span className="legend-dot info" />駐輪場などの便利情報</div>{DIFFICULTY_LEVELS.map((level) => <div className="legend-item" key={level.value}><span className="legend-color" style={{ background: level.color }} />{level.label}：{level.description}</div>)}<div className="legend-note">点線はまだ確認が少ない情報です</div><div className="legend-reference"><label className="legend-reference-toggle"><input type="checkbox" checked={showReference} onChange={toggleReference} /> 自転車レーン参照(テスト)</label>{REFERENCE_KIND_STYLES.map((group) => <div className="legend-item" key={group.label}><span className="legend-color reference" style={{ background: group.color, borderColor: group.color, borderStyle: group.dashed ? 'dashed' : 'solid' }} />{group.label}</div>)}<div className="legend-note">OSM＋東京都公開データ。報告の5色とは別体系です。ズーム14以上で狭く寄せると歩行者自転車道まで含みます</div><div className="legend-note" role="status">{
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
