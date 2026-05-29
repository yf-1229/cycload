import { useState, useEffect, useCallback } from 'react'
import MapView from './components/MapView.jsx'
import ReportModal from './components/ReportModal.jsx'
import { getReports, addReport } from './lib/storage.js'
import { isSupabaseConfigured } from './lib/supabase.js'

export default function App() {
  const [reports, setReports] = useState([])
  const [loading, setLoading] = useState(true)
  const [isAddingMode, setIsAddingMode] = useState(false)
  const [selectionStep, setSelectionStep] = useState('start')
  const [selectedStart, setSelectedStart] = useState(null)
  const [selectedEnd, setSelectedEnd] = useState(null)
  const [showModal, setShowModal] = useState(false)

  const loadReports = useCallback(async () => {
    try {
      const data = await getReports()
      setReports(data)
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

    if (!selectedStart) {
      setSelectedStart(latlng)
      setSelectionStep('end')
      return
    }

    setSelectedEnd(latlng)
    setIsAddingMode(false)
    setShowModal(true)
  }

  async function handleSubmit({ photo, difficulty, hcaptchaToken }) {
    if (!selectedStart || !selectedEnd) return

    await addReport({
      lat: selectedStart.lat,
      lng: selectedStart.lng,
      start_lat: selectedStart.lat,
      start_lng: selectedStart.lng,
      end_lat: selectedEnd.lat,
      end_lng: selectedEnd.lng,
      difficulty,
      photo,
      roadGeometry: [
        [selectedStart.lat, selectedStart.lng],
        [selectedEnd.lat, selectedEnd.lng],
      ],
      hcaptchaToken,
    })

    setShowModal(false)
    setSelectedStart(null)
    setSelectedEnd(null)
    setSelectionStep('start')
    await loadReports()
  }

  function handleCancel() {
    setShowModal(false)
    setSelectedStart(null)
    setSelectedEnd(null)
    setSelectionStep('start')
  }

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
            selectedStart={selectedStart}
            selectedEnd={selectedEnd}
          />
        )}

        {isAddingMode && (
          <div className="instruction-overlay">
            {selectionStep === 'start'
              ? '📍 通りにくい区間の始点をクリックしてください'
              : '📍 通りにくい区間の終点をクリックしてください'}
          </div>
        )}

        {/* Legend */}
        <div className="legend">
          <div className="legend-title">通りにくい度</div>
          <div className="legend-item">
            <div className="legend-color" style={{ background: '#FFD700' }} />
            <span>1–3 やや不便</span>
          </div>
          <div className="legend-item">
            <div className="legend-color" style={{ background: '#FF6600' }} />
            <span>4–6 かなり困難</span>
          </div>
          <div className="legend-item">
            <div className="legend-color" style={{ background: '#E82020' }} />
            <span>7–10 通行不可</span>
          </div>
        </div>

        {/* FAB */}
        <button
          className={`fab${isAddingMode ? ' cancel' : ''}`}
          onClick={() => {
            if (isAddingMode) {
              setSelectedStart(null)
              setSelectedEnd(null)
              setSelectionStep('start')
            } else {
              setSelectionStep('start')
            }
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
