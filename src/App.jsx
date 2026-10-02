import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import MapView from './components/MapView.jsx'
import ReportModal from './components/ReportModal.jsx'
import RoutePlanner from './components/RoutePlanner.jsx'
import GoogleRouteMap from './components/GoogleRouteMap.jsx'
import { getReports, addReport, flagReport, markHelpful, confirmReport, isApiConfigured } from './lib/storage.js'
import { aggregateReports } from './lib/reportAggregation.js'
import { fetchBicycleRoute } from './lib/bicycleRouting.js'
import { distanceMeters, pathDistanceMeters } from './lib/distance.js'
import { createDebouncer } from './lib/debounce.js'
import { canAddRoadPoint, canAddRoutePoint, canRemoveRoutePoint, distanceLabel } from './lib/routeLimits.js'
import { DIFFICULTY_LEVELS } from './lib/difficulty.js'
import { routeToGpx } from './lib/gpx.js'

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
  const [reportType, setReportType] = useState('road')
  const [showGoogleRoute, setShowGoogleRoute] = useState(false)
  const [showModal, setShowModal] = useState(false)
  const [showThanks, setShowThanks] = useState(false)
  const [plannerNotice, setPlannerNotice] = useState('')
  const [alertMessage, setAlertMessage] = useState('')
  const [legendOpen, setLegendOpen] = useState(() => !matchMedia('(max-width: 600px)').matches)
  const [showIntro, setShowIntro] = useState(() => readPreference('cycload_intro_seen', null) !== '1')
  const [darkMode, setDarkMode] = useState(() => readPreference('cycload_theme', null) === 'dark' || (readPreference('cycload_theme', null) === null && matchMedia('(prefers-color-scheme: dark)').matches))
  const routeRequest = useRef(0)
  const roadAbort = useRef(null)
  const plannerRouteRequest = useRef(0)
  const plannerRoadAbort = useRef(null)
  const reportRequest = useRef(0)
  const mapRef = useRef()
  const informationButton = useRef(null)
  const roadButton = useRef(null)
  const displayedRoute = useMemo(
    () => plannerRouteStatus === 'ready' ? plannerRoute : plannerPoints.map(({ lat, lng }) => [lat, lng]),
    [plannerPoints, plannerRoute, plannerRouteStatus],
  )
  const manualRoute = useMemo(() => ({    points: displayedRoute,
    distance: pathDistanceMeters(displayedRoute),
  }), [displayedRoute])
  const closeGoogleRoute = useCallback(() => setShowGoogleRoute(false), [])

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
  const handleBoundsChange = useCallback((bounds) => { moveEnd.schedule(() => { setViewBounds(bounds); loadReports(bounds) }) }, [loadReports, moveEnd])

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
      setRouteStatus('ready')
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
      setPlannerRoute([])
      setPlannerRouteStatus('idle')
      return
    }
    // Placing or dragging several points in a row only needs the final shape, so
    // wait for the user to pause instead of firing a request per change, and stop
    // any request already in flight the moment the shape changes again.
    const timer = setTimeout(() => updatePlannerRoute(plannerPoints), ROUTE_PLANNER_DEBOUNCE_MS)
    return () => { clearTimeout(timer); plannerRoadAbort.current?.abort() }
  }, [mode, plannerPoints])

  function handleMapClick(latlng) {
    if (!mode) return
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
      setPlannerPoints((current) => [...current, latlng])
      return
    }
    if (mode === 'information') {
      setReportType('information')
      setSelectedPoints([latlng]); setShowModal(true); setMode(null); return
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

  function resetSelection() {
    routeRequest.current++
    roadAbort.current?.abort()
    plannerRouteRequest.current++
    plannerRoadAbort.current?.abort()
    setMode(null)
    setShowModal(false)
    setShowGoogleRoute(false)
    setSelectedPoints([])
    setRoadGeometry([])
    setRouteStatus('idle')
    setPlannerPoints([])
    setPlannerRoute([])
    setPlannerRouteStatus('idle')
    setRouteComplete(false)
    setPlannerNotice('')
  }
  function startAdding(nextMode) { resetSelection(); setReportType(nextMode); setMode(nextMode) }
  function startRoutePlanner() { resetSelection(); setMode('route') }
  function resetRoutePlanner() {
    plannerRouteRequest.current++
    plannerRoadAbort.current?.abort()
    setShowGoogleRoute(false)
    setPlannerPoints([])
    setPlannerRoute([])
    setPlannerRouteStatus('idle')
    setRouteComplete(false)
    setPlannerNotice('')
  }
  function closeRoutePlanner() { resetSelection() }
  function undoRoutePoint() {
    setPlannerRouteStatus('idle')
    setPlannerNotice('')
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
      return current.map((point, position) => position === index ? latlng : point)
    })
  }
  function finishRoute() {
    if (plannerPoints.length >= 2 && ['ready', 'fallback'].includes(plannerRouteStatus)) setRouteComplete(true)
  }
  function resumeRoute() { setShowGoogleRoute(false); setRouteComplete(false) }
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

  async function handleSubmit(values) {
    const start = selectedPoints[0]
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
    setReports((current) => current.map((report) => report.id === reportId || report.source_reports?.some((item) => item.id === reportId) ? { ...report, confirmation_count: count } : report))
    return count
  }
  const instructionText = useMemo(() => selectedPoints.length === 0
    ? '① 区間のはじまりをタップ（道路に自動で合わせます）'
    : routeStatus === 'too-long' ? '点と点の間隔は1km、合計は10kmまでです。もっと近い点をタップしてください'
      : routeStatus === 'loading' ? '道路に沿ったルートを計算中…'
        : selectedPoints.length === 1 ? '② 区間のおわりをタップ'
      : routeStatus === 'fallback' ? '経路検索に接続できないため直線で結んでいます。必要なら経由点を追加してください'
        : '線を確認して「この区間で決定」を押してください', [selectedPoints.length, routeStatus])

  return <div className={`app-layout${darkMode?' dark':''}`}>
    <a className="skip-link" href="#map-workspace">地図へスキップ</a>
    <header className="app-header"><img className="brand-icon" src={`${import.meta.env.BASE_URL}favicon.svg`} alt=""/><div><h1>Cycload</h1><p>自転車で、通れる道が見える。</p></div><nav aria-label="サイトメニュー"><button onClick={() => { resetSelection(); setShowIntro(true) }}>使い方</button><button className="theme-toggle" onClick={toggleTheme} aria-pressed={darkMode} title={darkMode?'ライトモードにする':'ダークモードにする'}>{darkMode?'ライト':'ダーク'}</button><a href={`${import.meta.env.BASE_URL}terms.html`}>利用規約</a><a href={`${import.meta.env.BASE_URL}privacy.html`}>プライバシー</a></nav></header>
    {!isApiConfigured && <div className="demo-banner">デモモード：データと通報キューはこのブラウザにのみ保存されます</div>}
    {/* The map sheet is the app's primary workspace, and turning this element
        into the landmark keeps the flex column, the sticky header and the
        measured map height exactly as they were. */}
    <main id="map-workspace" className="map-wrap" tabIndex={-1}>
      <MapView mapRef={mapRef} reports={reports} isAddingMode={Boolean(mode) && !(mode === 'route' && routeComplete)} onMapClick={handleMapClick} onBoundsChange={handleBoundsChange} selectedPoints={selectedPoints} selectedRoad={roadGeometry} routePoints={plannerPoints} routeLine={displayedRoute} routeComplete={routeComplete} onMoveRoutePoint={moveRoutePoint} onFlag={handleFlag} onHelpful={handleHelpful} onConfirm={handleConfirm} />
      {showIntro && !mode && <section className="intro-card" aria-label="Cycloadの使い方"><button className="intro-close" onClick={() => dismissIntro()} aria-label="閉じる">×</button><h2>Cycloadの使い方</h2><p>道路の情報を地図で確認し、通りたい道に沿って点を置いてルートを手動で描けます。</p><div className="intro-actions"><button className="intro-primary" onClick={() => dismissIntro('route')}>ルートを描く</button><button className="intro-secondary" onClick={() => dismissIntro()}>地図を見る</button></div><small>道路や駐輪場の情報も地図から投稿できます。投稿・確認は日本国内から。</small></section>}
      {/* All three notices share one anchored slot, so an error the user must
          notice replaces the load message while it is on screen rather than
          stacking on top of it. The error is announced assertively; the load
          messages are not. The first load has nothing else to show, so it says
          so instead of leaving an empty map with no signal at all. */}
      {alertMessage
        ? <div className="map-notice" role="alert">{alertMessage}</div>
        : loadError ? <div className="map-notice" role="status">情報を取得できませんでした。地図を動かすと再読み込みします。</div>
          : loading && reports.length === 0 && <div className="map-notice" role="status">情報を読み込んでいます…</div>}
      {nextCursor && !mode && !loadError && <button className="load-more" onClick={() => loadReports(viewBounds, nextCursor)} disabled={loading}>{loading ? '読み込み中…' : 'この範囲をさらに読み込む'}</button>}
      {/* The instruction is the only feedback a silent tap rejection produces, so
          it is its own live region: announcing the overlay would repeat the
          action buttons on every state change. */}
      {mode === 'road' && <div className="instruction-overlay"><div role="status" aria-live="polite">{instructionText}</div><div className="instruction-actions"><button className="instruction-btn" onClick={handleUndoLastPoint} disabled={selectedPoints.length < 2 || routeStatus === 'loading'}>最後の点を戻す</button><button className="instruction-btn primary" onClick={handleFinishSelection} disabled={selectedPoints.length < 2 || !['ready', 'fallback'].includes(routeStatus)}>この区間で決定</button></div></div>}
      {mode === 'information' && <div className="instruction-overlay">追加したい場所をタップしてください</div>}
      {mode === 'route' && <RoutePlanner points={plannerPoints} route={manualRoute} routeStatus={plannerRouteStatus} notice={plannerNotice} complete={routeComplete} onUndo={undoRoutePoint} onRemove={removeRoutePoint} onFinish={finishRoute} onResume={resumeRoute} onReset={resetRoutePlanner} onCancel={closeRoutePlanner} onDownload={downloadRoute} onShowGoogle={() => setShowGoogleRoute(true)} />}
      {!mode && !showIntro && <section className={`legend${legendOpen?'':' collapsed'}`}><button className="legend-toggle" onClick={()=>setLegendOpen(open=>!open)} aria-expanded={legendOpen}>地図の見方 {legendOpen?'−':'＋'}</button>{legendOpen&&<div className="legend-body"><div className="legend-item"><span className="legend-dot info" />駐輪場などの便利情報</div>{DIFFICULTY_LEVELS.map((level) => <div className="legend-item" key={level.value}><span className="legend-color" style={{ background: level.color }} />{level.label}：{level.description}</div>)}<div className="legend-note">点線はまだ確認が少ない情報です</div></div>}</section>}
      <div className={`map-actions${mode ? ' mode-active' : ''}`} role="group" aria-label="地図の操作">
        {!mode && <button className="map-action" onClick={moveToCurrentLocation} aria-disabled={locating} aria-busy={locating}>{locating ? '現在地を取得中…' : '現在地'}</button>}
        {mode ? <button className="map-action cancel" onClick={mode === 'route' ? closeRoutePlanner : resetSelection}>キャンセル</button> : <><button className="map-action" onClick={() => startAdding('information')} ref={informationButton}>場所を投稿</button><button className="map-action secondary" onClick={() => startAdding('road')} ref={roadButton}>道路を投稿</button><button className="map-action primary" onClick={startRoutePlanner}>ルートを描く</button></>}
      </div>
    </main>
    {showModal && selectedPoints[0] && <ReportModal reportType={reportType} onSubmit={handleSubmit} onCancel={resetSelection} returnFocusRef={reportType === 'information' ? informationButton : roadButton} />}
    {showGoogleRoute && routeComplete && manualRoute.points.length >= 2 && <GoogleRouteMap route={manualRoute} endpoints={[plannerPoints[0], plannerPoints.at(-1)]} onClose={closeGoogleRoute} />}
    {showThanks && <div className="thanks" role="status" aria-live="polite" onAnimationEnd={() => setShowThanks(false)}><span>投稿しました</span><small>情報の共有ありがとうございます。</small></div>}
  </div>
}
