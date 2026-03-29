import { useState, useEffect, useCallback } from 'react'
import MapView from './components/MapView.jsx'
import ReportModal from './components/ReportModal.jsx'
import { getReports, addReport } from './lib/storage.js'
import { fetchNearbyRoad } from './lib/overpass.js'
import {
  isSupabaseConfigured,
  supabase,
  getCurrentSession,
  signInWithGoogle,
  signOut,
} from './lib/supabase.js'

export default function App() {
  const [reports, setReports] = useState([])
  const [loading, setLoading] = useState(true)
  const [isAddingMode, setIsAddingMode] = useState(false)
  const [selectedLocation, setSelectedLocation] = useState(null)
  const [selectedRoad, setSelectedRoad] = useState(null)
  const [showModal, setShowModal] = useState(false)
  const [session, setSession] = useState(null)
  const [authError, setAuthError] = useState(null)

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

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return undefined
    getCurrentSession()
      .then((s) => setSession(s))
      .catch((err) => {
        console.error('セッションの取得に失敗しました:', err)
      })

    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  const isLoggedIn = Boolean(session?.user)

  async function handleMapClick(latlng) {
    if (!isAddingMode) return
    if (!isLoggedIn) return
    let roadGeometry = null
    try {
      roadGeometry = await fetchNearbyRoad(latlng.lat, latlng.lng)
    } catch (err) {
      console.warn('道路データの取得に失敗しました（マーカーのみ表示）:', err)
    }
    setSelectedLocation(latlng)
    setSelectedRoad(roadGeometry)
    setIsAddingMode(false)
    setShowModal(true)
  }

  async function handleSubmit({ photo, difficulty }) {
    await addReport({
      lat: selectedLocation.lat,
      lng: selectedLocation.lng,
      difficulty,
      photo,
      roadGeometry: selectedRoad,
    })

    setShowModal(false)
    setSelectedLocation(null)
    setSelectedRoad(null)
    await loadReports()
  }

  function handleCancel() {
    setShowModal(false)
    setSelectedLocation(null)
    setSelectedRoad(null)
  }

  async function handleGoogleSignIn() {
    setAuthError(null)
    try {
      await signInWithGoogle()
    } catch (err) {
      setAuthError('Google サインインに失敗しました。')
    }
  }

  async function handleSignOut() {
    setAuthError(null)
    try {
      await signOut()
    } catch (err) {
      setAuthError('サインアウトに失敗しました。')
    }
  }

  return (
    <div className="app-layout">
      <header className="app-header">
        <span style={{ fontSize: '1.5rem' }}>🚲</span>
        <div>
          <h1>Cycload</h1>
          <p>自転車通行困難マップ</p>
        </div>
        <div className="auth-actions">
          {isSupabaseConfigured ? (
            isLoggedIn ? (
              <button className="auth-btn" onClick={handleSignOut}>
                ログアウト
              </button>
            ) : (
              <button className="auth-btn" onClick={handleGoogleSignIn}>
                Googleでログイン
              </button>
            )
          ) : (
            <span className="auth-note">ログイン機能はSupabase設定時に有効です</span>
          )}
        </div>
      </header>
      {authError && <div className="auth-error">{authError}</div>}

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
            selectedRoad={selectedRoad}
          />
        )}

        {isAddingMode && isLoggedIn && (
          <div className="instruction-overlay">
            📍 報告する場所の道路をクリックしてください（選択道路はグレー表示）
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
            if (!isLoggedIn) return
            if (isAddingMode) setSelectedRoad(null)
            setIsAddingMode((v) => {
              return !v
            })
          }}
          title={
            isLoggedIn
              ? isAddingMode
                ? 'キャンセル'
                : '道路を報告する'
              : '投稿にはログインが必要です'
          }
          disabled={!isLoggedIn}
        >
          {isAddingMode ? '✕' : '+'}
        </button>
      </div>

      {showModal && selectedLocation && (
        <ReportModal
          location={selectedLocation}
          onSubmit={handleSubmit}
          onCancel={handleCancel}
        />
      )}
    </div>
  )
}
