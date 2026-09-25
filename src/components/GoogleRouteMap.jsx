import { useEffect, useRef, useState } from 'react'

const API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY?.trim()
let googleAuthFailed = false
let mapsPromise
const authListeners = new Set()
let authCallbackInstalled = false

function installAuthCallback() {
  if (authCallbackInstalled) return
  authCallbackInstalled = true
  const previous = window.gm_authFailure
  // Keep the handler after the dialog closes: Google can report a bad key asynchronously.
  window.gm_authFailure = () => {
    googleAuthFailed = true
    previous?.()
    authListeners.forEach((listener) => listener())
  }
}

function loadGoogleMaps() {
  installAuthCallback()
  if (googleAuthFailed) return Promise.reject(new Error('Google マップの認証に失敗しました。APIキーの設定とリファラー制限を確認してください。'))
  if (window.google?.maps?.Map) return Promise.resolve(window.google.maps)
  if (mapsPromise) return mapsPromise
  mapsPromise = new Promise((resolve, reject) => {
    const callback = '__cycloadGoogleMapsReady'
    const script = document.createElement('script')
    const fail = () => {
      clearTimeout(timer)
      delete window[callback]
      script.remove()
      mapsPromise = undefined
      reject(new Error('Google マップを読み込めませんでした。APIキーの設定・利用制限とネットワーク接続を確認してください。'))
    }
    const timer = setTimeout(fail, 20000)
    window[callback] = () => {
      clearTimeout(timer)
      delete window[callback]
      if (window.google?.maps?.Map) resolve(window.google.maps)
      else fail()
    }
    script.async = true
    script.onerror = fail
    const url = new URL('https://maps.googleapis.com/maps/api/js')
    url.search = new URLSearchParams({ key: API_KEY, loading: 'async', callback, v: 'weekly', language: 'ja' })
    script.src = url.href
    document.head.append(script)
  })
  return mapsPromise
}

export default function GoogleRouteMap({ route, endpoints, onClose }) {
  const mapElement = useRef(null)
  const closeButton = useRef(null)
  const dialog = useRef(null)
  const [state, setState] = useState(API_KEY ? 'loading' : 'unavailable')
  const [error, setError] = useState('')
  const path = route.points
  const start = endpoints[0]
  const end = endpoints[1]

  useEffect(() => {
    const previousFocus = document.activeElement
    closeButton.current?.focus()
    function handleKeyDown(event) {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
      if (event.key !== 'Tab') return
      const controls = [...dialog.current.querySelectorAll('button:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])')]
        .filter((element) => element.getClientRects().length)
      if (!controls.length) { event.preventDefault(); return }
      if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1).focus() }
      else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0].focus() }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => { document.removeEventListener('keydown', handleKeyDown); previousFocus?.focus?.() }
  }, [onClose])

  useEffect(() => {
    if (!API_KEY) return
    let cancelled = false
    let line, startMarker, endMarker
    const onAuthFailure = () => {
      line?.setMap(null)
      startMarker?.setMap(null)
      endMarker?.setMap(null)
      if (!cancelled) {
        setError('Google マップの認証に失敗しました。APIキーの設定とリファラー制限を確認してください。')
        setState('error')
      }
    }
    authListeners.add(onAuthFailure)
    setState('loading')
    loadGoogleMaps().then((maps) => {
      if (cancelled || googleAuthFailed) return
      try {
        const points = path.map(([lat, lng]) => ({ lat, lng }))
        const map = new maps.Map(mapElement.current, {
          center: points[0], zoom: 13,
          mapTypeControl: false,
        })
        line = new maps.Polyline({ map, path: points, geodesic: false, strokeColor: '#0c7453', strokeOpacity: 1, strokeWeight: 6 })
        startMarker = new maps.Marker({ map, position: start, title: '選択した出発地', label: '出' })
        endMarker = new maps.Marker({ map, position: end, title: '選択した目的地', label: '着' })
        const bounds = new maps.LatLngBounds()
        points.forEach((point) => bounds.extend(point))
        bounds.extend(start)
        bounds.extend(end)
        map.fitBounds(bounds, 40)
        if (!googleAuthFailed) setState('ready')
      } catch {
        setError('Google マップを表示できませんでした。APIキーの設定・利用制限を確認してください。')
        setState('error')
      }
    }).catch((loadError) => {
      if (!cancelled) { setError(loadError.message); setState('error') }
    })
    return () => {
      cancelled = true
      line?.setMap(null)
      startMarker?.setMap(null)
      endMarker?.setMap(null)
      authListeners.delete(onAuthFailure)
    }
  }, [path, start, end])

  return <div className="google-route-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <section className="google-route-dialog" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="google-route-title" aria-describedby="google-route-description">
      <div className="google-route-heading"><h2 id="google-route-title">Googleマップでルートを表示</h2><button ref={closeButton} className="google-route-close" onClick={onClose} aria-label="Googleマップを閉じる">×</button></div>
      <p id="google-route-description">線はCycloadが<strong>OSMの自転車ルート候補</strong>から選んだ経路です。Googleマップは背景地図として表示します。Googleの道案内・再検索ではありません。</p>
      <p className="google-route-endpoints">「出」「着」は選択した出発地・目的地です。道路に合わせた線の端点とは少し離れる場合があります。</p>
      {state === 'unavailable' && <p className="google-route-message" role="alert">Googleマップは現在利用できません。サイト管理者による Maps JavaScript API キーの設定が必要です。Leafletでの表示とGPX保存は引き続き利用できます。</p>}
      {state === 'error' && <p className="google-route-message" role="alert">{error}</p>}
      {state === 'loading' && <p className="google-route-loading" role="status">Googleマップを読み込み中…</p>}
      {API_KEY && <div ref={mapElement} className="google-route-map" aria-label="OSMで計算した自転車ルートをGoogleマップ上に表示" hidden={state === 'error'} />}
      <p className="google-route-source">経路データ: <a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noreferrer">OpenStreetMap routing</a> · 背景地図: Google Maps</p>
    </section>
  </div>
}
