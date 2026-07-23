import { useState, useEffect, useCallback, useMemo } from 'react'
import MapView from './components/MapView.jsx'
import ReportModal from './components/ReportModal.jsx'
import { getReports, addReport, markReportsUnused } from './lib/storage.js'
import { isSupabaseConfigured } from './lib/supabase.js'
import { aggregateReports } from './lib/reportAggregation.js'

export default function App() {
  const [reports, setReports] = useState([])
  const [loading, setLoading] = useState(true)
  const [isAddingMode, setIsAddingMode] = useState(false)
  const [selectedPoints, setSelectedPoints] = useState([])
  const [showModal, setShowModal] = useState(false)

  const loadReports = useCallback(async () => {
    try {
      const data = await getReports()
      const { aggregatedReports, reportsToMarkUnused } = aggregateReports(data)
      setReports(aggregatedReports)
      if (reportsToMarkUnused.length > 0) {
        await markReportsUnused(reportsToMarkUnused)
      }
    } catch (err) {
      console.error('レポートの読み込みに失敗しました:', err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadReports()
  }, [loadReports])

  async function handleMapClick(latlng) {
    if (!isAddingMode) return

    setSelectedPoints((prev) => {
      if (prev.length === 0) {
        return [latlng]
      }
      return [...prev, latlng]
    })
  }

  function handleFinishSelection() {
    if (selectedPoints.length < 2) return
    setIsAddingMode(false)
    setShowModal(true)
  }

  function handleUndoLastPoint() {
    setSelectedPoints((prev) => {
      if (prev.length < 2) return prev
      return prev.slice(0, -1)
    })
  }

  async function handleSubmit({ photo, difficulty, hcaptchaToken }) {
    if (selectedPoints.length < 2) return
    const selectedStart = selectedPoints[0]
    const selectedEnd = selectedPoints[selectedPoints.length - 1]
    const roadGeometry = selectedPoints.map((point) => [point.lat, point.lng])

    await addReport({
      lat: selectedStart.lat,
      lng: selectedStart.lng,
      start_lat: selectedStart.lat,
      start_lng: selectedStart.lng,
      end_lat: selectedEnd.lat,
      end_lng: selectedEnd.lng,
      difficulty,
      photo,
      roadGeometry,
      hcaptchaToken,
    })

    setShowModal(false)
    setSelectedPoints([])
    await loadReports()
  }

  function handleCancel() {
    setShowModal(false)
    setSelectedPoints([])
  }

  const selectedStart = selectedPoints[0] ?? null
  const selectedEnd = selectedPoints.length > 1 ? selectedPoints[selectedPoints.length - 1] : null
  const canFinishSelection = selectedPoints.length > 1
  const instructionText = useMemo(() => {
    if (selectedPoints.length === 0) {
      return '📍 通りにくい区間の始点をクリックしてください'
    }
    return '📍 中間点を追加する場合はクリックし、終点が決まったら完了してください'
  }, [selectedPoints.length])

  return (
    <div className="app-layout">
      <header className="app-header">
        <span style={{ fontSize: '1.5rem' }}>🚲</span>
        <div>
          <h1>Cycload</h1>
          <p>自転車通行困難マップ</p>
        </div>
      </header>

      {!isSupabaseConfigured && (
        <div className="demo-banner">
          ⚠️ デモモード（データはこのブラウザにのみ保存されます）—
          本番利用は README の Supabase 設定をご参照ください
        </div>
      )}

      <div className="map-wrap">
        {loading ? (
          <div className="loading-screen">地図を読み込み中…</div>
        ) : (
          <MapView
            reports={reports}
            isAddingMode={isAddingMode}
            onMapClick={handleMapClick}
            selectedPoints={selectedPoints}
          />
        )}

        {isAddingMode && (
          <div className="instruction-overlay">
            <div className="instruction-text">{instructionText}</div>
            <div className="instruction-actions">
              <button
                className="instruction-btn"
                onClick={handleUndoLastPoint}
                disabled={selectedPoints.length < 2}
              >
                1つ戻る
              </button>
              <button
                className="instruction-btn primary"
                onClick={handleFinishSelection}
                disabled={!canFinishSelection}
              >
                完了
              </button>
            </div>
          </div>
        )}

        {/* Legend */}
        <div className="legend">
          <div className="legend-title">通りにくい度</div>
          <div className="legend-item">
            <div className="legend-color" style={{ background: '#d9d9d9' }} />
            <span>1–3 やや不便</span>
          </div>
          <div className="legend-item">
            <div className="legend-color" style={{ background: '#8c8c8c' }} />
            <span>4–6 かなり困難</span>
          </div>
          <div className="legend-item">
            <div className="legend-color" style={{ background: '#1f1f1f' }} />
            <span>7–10 通行不可</span>
          </div>
        </div>

        {/* FAB */}
        <button
          className={`fab${isAddingMode ? ' cancel' : ''}`}
          onClick={() => {
            setSelectedPoints([])
            setIsAddingMode((v) => {
              return !v
            })
          }}
          title={isAddingMode ? 'キャンセル' : '道路を報告する'}
        >
          {isAddingMode ? '✕' : '+'}
        </button>
      </div>

      {showModal && selectedStart && selectedEnd && (
        <ReportModal
          startLocation={selectedStart}
          endLocation={selectedEnd}
          onSubmit={handleSubmit}
          onCancel={handleCancel}
        />
      )}
    </div>
  )
}
