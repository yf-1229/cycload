import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import MapView from './components/MapView.jsx'
import ReportModal from './components/ReportModal.jsx'
import AccountModal from './components/AccountModal.jsx'
import RoutePlanner from './components/RoutePlanner.jsx'
import { getReports, addReport, flagReport, markHelpful, confirmReport, getCurrentUser, isApiConfigured, setAuthToken } from './lib/storage.js'
import { aggregateReports } from './lib/reportAggregation.js'
import { fetchBicycleRoute } from './lib/overpass.js'
import { MAX_ROAD_METERS, pathDistanceMeters } from './lib/distance.js'
import { DIFFICULTY_LEVELS } from './lib/difficulty.js'
import { fetchRouteCandidates } from './lib/routeProvider.js'
import { fetchRouteReports } from './lib/routeReports.js'
import { rankRouteCandidates } from './lib/routeScoring.js'
import { routeToGpx } from './lib/gpx.js'

export default function App() {
  const [reports, setReports] = useState([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [viewBounds, setViewBounds] = useState(null)
  const [nextCursor, setNextCursor] = useState(null)
  const [mode, setMode] = useState(null)
  const [selectedPoints, setSelectedPoints] = useState([])
  const [roadGeometry, setRoadGeometry] = useState([])
  const [routeStatus, setRouteStatus] = useState('idle')
  const [plannerPoints, setPlannerPoints] = useState([])
  const [plannedRoute, setPlannedRoute] = useState(null)
  const [plannerStatus, setPlannerStatus] = useState('idle')
  const [plannerError, setPlannerError] = useState('')
  const [showModal, setShowModal] = useState(false)
  const [showThanks, setShowThanks] = useState(false)
  const [user, setUser] = useState(null)
  const [accountOpen, setAccountOpen] = useState(false)
  const [authError, setAuthError] = useState('')
  const [legendOpen, setLegendOpen] = useState(() => !matchMedia('(max-width: 600px)').matches)
  const [showIntro, setShowIntro] = useState(() => localStorage.getItem('cycload_intro_seen') !== '1')
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem('cycload_theme') === 'dark' || (!localStorage.getItem('cycload_theme') && matchMedia('(prefers-color-scheme: dark)').matches))
  const routeRequest = useRef(0)
  const roadAbort = useRef(null)
  const plannerRequest = useRef(0)
  const plannerAbort = useRef(null)
  const reportRequest = useRef(0)
  const mapRef = useRef()

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1))
    const session = params.get('session')
    const redirectError = params.get('auth_error')
    const expectedState = sessionStorage.getItem('cycload_oauth_state')
    if (session && expectedState && params.get('oauth_state') === expectedState) setAuthToken(session)
    else if (session) { setAuthError('Googleログインの確認に失敗しました'); setAccountOpen(true) }
    sessionStorage.removeItem('cycload_oauth_state')
    if (session || redirectError) history.replaceState(null, '', `${location.pathname}${location.search}`)
    if (redirectError) { setAuthError(redirectError); setAccountOpen(true) }
    getCurrentUser().then(setUser).catch((error) => { setAuthError(error.message); setAccountOpen(true) })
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
  const handleBoundsChange = useCallback((bounds) => { setViewBounds(bounds); loadReports(bounds) }, [loadReports])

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

  async function findRoute(endpoints) {
    const requestId = ++plannerRequest.current
    plannerAbort.current?.abort()
    const controller = new AbortController()
    plannerAbort.current = controller
    setPlannerStatus('loading')
    setPlannerError('')
    setPlannedRoute(null)
    try {
      const candidates = await fetchRouteCandidates(endpoints[0], endpoints[1], { signal: controller.signal })
      if (requestId !== plannerRequest.current || controller.signal.aborted) return
      const routeReports = await fetchRouteReports(candidates)
      if (requestId !== plannerRequest.current || controller.signal.aborted) return
      const ranked = rankRouteCandidates(candidates, routeReports)
      const recommended = ranked.find((route) => !route.blocked)
      if (!recommended) { setPlannerStatus('blocked'); return }
      setPlannedRoute({ ...recommended, candidateCount: candidates.length })
      setPlannerStatus('ready')
    } catch (error) {
      if (requestId !== plannerRequest.current || controller.signal.aborted) return
      console.error('ルートの検索に失敗しました:', error)
      setPlannerError(error instanceof Error ? error.message : 'ルートを取得できませんでした')
      setPlannerStatus('error')
    }
  }

  function handleMapClick(latlng) {
    if (!mode) return
    if (mode === 'route') {
      if (plannerStatus === 'loading') return
      const next = plannerPoints.length === 1 ? [...plannerPoints, latlng] : [latlng]
      setPlannerPoints(next)
      setPlannedRoute(null)
      setPlannerError('')
      if (next.length === 1) setPlannerStatus('select-end')
      else findRoute(next)
      return
    }
    if (mode === 'information') {
      setSelectedPoints([latlng]); setShowModal(true); setMode(null); return
    }
    const next = [...selectedPoints, latlng]
    if (pathDistanceMeters(next) > MAX_ROAD_METERS) { routeRequest.current++; roadAbort.current?.abort(); setRoadGeometry([]); setRouteStatus('too-long'); return }
    setSelectedPoints(next)
    updateRoadRoute(next)
  }

  function resetSelection() { routeRequest.current++; roadAbort.current?.abort(); plannerRequest.current++; plannerAbort.current?.abort(); setMode(null); setShowModal(false); setSelectedPoints([]); setRoadGeometry([]); setRouteStatus('idle'); setPlannerPoints([]); setPlannedRoute(null); setPlannerError(''); setPlannerStatus('idle') }
  function startAdding(nextMode) { if (isApiConfigured && !user) { setAccountOpen(true); return }; setMode(nextMode) }
  function startRoutePlanner() { resetSelection(); setMode('route'); setPlannerStatus('select-start') }
  function resetRoutePlanner() { plannerRequest.current++; plannerAbort.current?.abort(); setPlannerPoints([]); setPlannedRoute(null); setPlannerError(''); setPlannerStatus('select-start') }
  function closeRoutePlanner() { resetSelection() }
  function dismissIntro(nextMode = null) { localStorage.setItem('cycload_intro_seen', '1'); setShowIntro(false); if (nextMode) startAdding(nextMode) }
  function toggleTheme() { setDarkMode((current) => { localStorage.setItem('cycload_theme', current ? 'light' : 'dark'); return !current }) }
  function handleFinishSelection() { if (selectedPoints.length > 1 && ['ready', 'fallback'].includes(routeStatus)) { setMode(null); setShowModal(true) } }
  function handleUndoLastPoint() { const next = selectedPoints.slice(0, -1); setSelectedPoints(next); updateRoadRoute(next) }
  function moveToCurrentLocation() {
    if (!navigator.geolocation) { window.alert('この環境では現在地を取得できません。'); return }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => mapRef.current?.flyTo([coords.latitude, coords.longitude], Math.max(mapRef.current.getZoom(), 16)),
      () => window.alert('現在地を取得できません。位置情報の許可を確認してください。'),
      { enableHighAccuracy: true, timeout: 10000 },
    )
  }
  function downloadRoute() {
    if (!plannedRoute) return
    const url = URL.createObjectURL(new Blob([routeToGpx(plannedRoute.points)], { type: 'application/gpx+xml' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'cycload-route.gpx'
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  async function handleSubmit(values) {
    const start = selectedPoints[0]
    const end = selectedPoints.at(-1) || start
    await addReport({
      lat: start.lat, lng: start.lng, start_lat: start.lat, start_lng: start.lng,
      end_lat: end.lat, end_lng: end.lng, roadGeometry: values.reportType === 'road' ? roadGeometry : null,
      ...values,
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
    : routeStatus === 'too-long' ? '遠すぎます（合計500mまで）。もっと近い点をタップしてください'
      : routeStatus === 'loading' ? '道路に沿ったルートを計算中…'
        : selectedPoints.length === 1 ? '② 区間のおわりをタップ'
      : routeStatus === 'fallback' ? '経路検索に接続できないため直線で結んでいます。必要なら経由点を追加してください'
        : '線を確認して「この区間で決定」を押してください', [selectedPoints.length, routeStatus])

  return <div className={`app-layout${darkMode?' dark':''}`}>
    <header className="app-header"><img className="brand-icon" src={`${import.meta.env.BASE_URL}favicon.svg`} alt=""/><div><h1>Cycload</h1><p>自転車で、通れる道が見える。</p></div><nav><button onClick={() => { resetSelection(); setShowIntro(true) }}>使い方</button><button className="theme-toggle" onClick={toggleTheme} aria-pressed={darkMode} title={darkMode?'ライトモードにする':'ダークモードにする'}>{darkMode?'☀ ライト':'◐ ダーク'}</button>{isApiConfigured && <button onClick={() => { setAuthError(''); setAccountOpen(true) }}>{user ? 'アカウント' : 'ログイン'}</button>}<a href={`${import.meta.env.BASE_URL}terms.html`}>利用規約</a><a href={`${import.meta.env.BASE_URL}privacy.html`}>プライバシー</a></nav></header>
    {!isApiConfigured && <div className="demo-banner">⚠️ デモモード（データと通報キューはこのブラウザにのみ保存）</div>}
    <div className="map-wrap">
      <MapView mapRef={mapRef} reports={reports} isAddingMode={Boolean(mode)} onMapClick={handleMapClick} onBoundsChange={handleBoundsChange} selectedPoints={selectedPoints} selectedRoad={roadGeometry} plannedRoute={plannedRoute} routeEndpoints={plannerPoints} onFlag={handleFlag} onHelpful={handleHelpful} onConfirm={handleConfirm} />
      {showIntro && !mode && <section className="intro-card" aria-label="Cycloadの使い方"><button className="intro-close" onClick={() => dismissIntro()} aria-label="閉じる">×</button><div className="intro-kicker">RIDE WITH CONFIDENCE</div><h2>その道、自転車で<br/><em>走りやすい？</em></h2><p>色付きの道をタップすると、段差・砂利・急坂などの理由が分かります。通勤でもロングライドでも、出発前のルート確認に。</p><div className="intro-actions"><button className="intro-primary" onClick={() => dismissIntro('road')}>走りにくい道を投稿</button><button className="intro-secondary" onClick={() => dismissIntro()}>地図を見る</button></div><small>閲覧は誰でも。投稿・確認は日本国内から。</small></section>}
      {loadError && <div className="map-notice" role="status">情報を取得できませんでした。地図を動かすと再読み込みします。</div>}
      {nextCursor && !mode && <button className="load-more" onClick={() => loadReports(viewBounds, nextCursor)} disabled={loading}>{loading ? '読み込み中…' : 'この範囲をさらに読み込む'}</button>}
      {mode === 'road' && <div className="instruction-overlay"><div>{instructionText}</div><div className="instruction-actions"><button className="instruction-btn" onClick={handleUndoLastPoint} disabled={selectedPoints.length < 2 || routeStatus === 'loading'}>最後の点を戻す</button><button className="instruction-btn primary" onClick={handleFinishSelection} disabled={selectedPoints.length < 2 || !['ready', 'fallback'].includes(routeStatus)}>この区間で決定</button></div></div>}
      {mode === 'information' && <div className="instruction-overlay">追加したい場所をタップしてください</div>}
      {mode === 'route' && <RoutePlanner status={plannerStatus} points={plannerPoints} route={plannedRoute} error={plannerError} onReset={resetRoutePlanner} onCancel={closeRoutePlanner} onDownload={downloadRoute} />}
      {!mode&&<section className={`legend${legendOpen?'':' collapsed'}`}><button className="legend-toggle" onClick={()=>setLegendOpen(open=>!open)} aria-expanded={legendOpen}>地図の見方 {legendOpen?'−':'＋'}</button>{legendOpen&&<div className="legend-body"><div className="legend-item"><span className="legend-dot info" />駐輪場などの便利情報</div>{DIFFICULTY_LEVELS.map((level) => <div className="legend-item" key={level.value}><span className="legend-color" style={{ background: level.color }} />{level.label}：{level.description}</div>)}<div className="legend-note">点線はまだ確認が少ない情報です</div></div>}</section>}
      <div className="map-actions">
        {!mode && <button className="map-action secondary" onClick={moveToCurrentLocation}>◎ 現在地</button>}
        {mode ? <button className="map-action cancel" onClick={mode === 'route' ? closeRoutePlanner : resetSelection}>キャンセル</button> : <><button className="map-action secondary" onClick={() => startAdding('information')}>＋ 駐輪場など</button><button className="map-action" onClick={() => startAdding('road')}>＋ 走りにくい道</button><button className="map-action" onClick={startRoutePlanner}>🚲 ルートを作る</button></>}
      </div>
    </div>
    {showModal && selectedPoints[0] && <ReportModal reportType={roadGeometry.length > 1 ? 'road' : 'information'} onSubmit={handleSubmit} onCancel={resetSelection} />}
    {accountOpen && <AccountModal user={user} initialError={authError} onAuthenticated={setUser} onLogout={() => setUser(null)} onClose={() => setAccountOpen(false)} />}
    {showThanks && <div className="thanks" role="status" aria-live="polite" onAnimationEnd={() => setShowThanks(false)}><span>ありがとう！</span><small>あなたの投稿が、次のサイクリストの助けになります 🚲</small></div>}
  </div>
}
