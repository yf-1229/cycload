import { useState, useEffect, useCallback, useMemo } from 'react'
import MapView from './components/MapView.jsx'
import ReportModal from './components/ReportModal.jsx'
import { getReports, addReport, markReportsUnused, flagReport, isApiConfigured } from './lib/storage.js'
import { aggregateReports } from './lib/reportAggregation.js'
import { fetchBicycleRoute } from './lib/overpass.js'

export default function App() {
  const [reports, setReports] = useState([])
  const [loading, setLoading] = useState(true)
  const [mode, setMode] = useState(null)
  const [selectedPoints, setSelectedPoints] = useState([])
  const [roadGeometry, setRoadGeometry] = useState([])
  const [routeStatus, setRouteStatus] = useState('idle')
  const [showModal, setShowModal] = useState(false)

  const loadReports = useCallback(async () => {
    try {
      const data = await getReports()
      const { aggregatedReports, reportsToMarkUnused } = aggregateReports(data)
      setReports(aggregatedReports)
      if (reportsToMarkUnused.length) await markReportsUnused(reportsToMarkUnused)
    } catch (err) { console.error('レポートの読み込みに失敗しました:', err) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { loadReports() }, [loadReports])

  async function updateRoadRoute(points) {
    if (points.length < 2) { setRoadGeometry([]); setRouteStatus('idle'); return }
    setRouteStatus('loading')
    try {
      const route = await fetchBicycleRoute(points)
      if (!route) throw new Error('route not found')
      setRoadGeometry(route)
      setRouteStatus('ready')
    } catch (error) {
      console.error('道路ルートの取得に失敗しました:', error)
      setRoadGeometry([])
      setRouteStatus('error')
    }
  }

  function handleMapClick(latlng) {
    if (!mode) return
    if (mode === 'information') {
      setSelectedPoints([latlng]); setShowModal(true); setMode(null); return
    }
    const next = [...selectedPoints, latlng]
    setSelectedPoints(next)
    updateRoadRoute(next)
  }

  function resetSelection() { setMode(null); setShowModal(false); setSelectedPoints([]); setRoadGeometry([]); setRouteStatus('idle') }
  function handleFinishSelection() { if (selectedPoints.length > 1 && routeStatus === 'ready') { setMode(null); setShowModal(true) } }
  function handleUndoLastPoint() { const next = selectedPoints.slice(0, -1); setSelectedPoints(next); updateRoadRoute(next) }

  async function handleSubmit(values) {
    const start = selectedPoints[0]
    const end = selectedPoints.at(-1) || start
    await addReport({
      lat: start.lat, lng: start.lng, start_lat: start.lat, start_lng: start.lng,
      end_lat: end.lat, end_lng: end.lng, roadGeometry: values.reportType === 'road' ? roadGeometry : null,
      ...values,
    })
    resetSelection(); await loadReports()
  }

  async function handleFlag(reportId, reason) { await flagReport(reportId, reason) }
  const instructionText = useMemo(() => selectedPoints.length === 0
    ? '📍 始点をタップ（道路上へ自動補正します）'
    : routeStatus === 'loading' ? '道路に沿ったルートを計算中…'
      : routeStatus === 'error' ? 'ルートを取得できません。点を戻して再試行してください'
        : '経由点を追加するか、ルートを確認して完了してください', [selectedPoints.length, routeStatus])

  return <div className="app-layout">
    <header className="app-header"><span className="brand-icon">🚲</span><div><h1>Cycload</h1><p>みんなでつくる自転車情報マップ</p></div></header>
    {!isApiConfigured && <div className="demo-banner">⚠️ デモモード（データと通報キューはこのブラウザにのみ保存）</div>}
    <div className="map-wrap">
      {loading ? <div className="loading-screen">地図を読み込み中…</div> : <MapView reports={reports} isAddingMode={Boolean(mode)} onMapClick={handleMapClick} selectedPoints={selectedPoints} selectedRoad={roadGeometry} onFlag={handleFlag} />}
      {mode === 'road' && <div className="instruction-overlay"><div>{instructionText}</div><div className="instruction-actions"><button className="instruction-btn" onClick={handleUndoLastPoint} disabled={selectedPoints.length < 2 || routeStatus === 'loading'}>1つ戻る</button><button className="instruction-btn primary" onClick={handleFinishSelection} disabled={selectedPoints.length < 2 || routeStatus !== 'ready'}>完了</button></div></div>}
      {mode === 'information' && <div className="instruction-overlay">📍 情報がある場所をタップしてください</div>}
      <div className="legend"><div className="legend-title">マップの情報</div><div className="legend-item"><span className="legend-dot info" />便利情報</div><div className="legend-item"><span className="legend-color easy" />1–3 やや不便</div><div className="legend-item"><span className="legend-color hard" />7–10 通行困難</div></div>
      <div className="fab-menu">
        {!mode && <><button className="fab-option" onClick={() => setMode('information')}>● 便利情報</button><button className="fab-option" onClick={() => setMode('road')}>〰 道路を報告</button></>}
        <button className={`fab${mode ? ' cancel' : ''}`} onClick={() => mode ? resetSelection() : setMode('road')} title={mode ? 'キャンセル' : '道路を報告する'}>{mode ? '✕' : '+'}</button>
      </div>
    </div>
    {showModal && selectedPoints[0] && <ReportModal reportType={roadGeometry.length > 1 ? 'road' : 'information'} location={selectedPoints[0]} endLocation={selectedPoints.at(-1)} onSubmit={handleSubmit} onCancel={resetSelection} demoMode={!isApiConfigured} />}
  </div>
}
