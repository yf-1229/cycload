import { useEffect, useRef, useState } from 'react'
import { GeolocateControl, Map as LibreMap, NavigationControl, setWorkerUrl } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { useI18n } from './I18nProvider.tsx'

// dist workerはsiblingのsharedチャンクをimportするため、素の?urlではなく
// ?worker&urlで自己完結チャンク化する（公式のVite向け手順）。
setWorkerUrl(workerUrl)

// Phase 1試作の取得元: 鍵不要の無料公開ベクタタイルへ一本化。
// 陰影ラスタの無料安定取得元は未検証のため盛り込まない。
const TRIAL_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty'
interface TrialView {
  center: [number, number]
  zoom: number
}
const DEFAULT_VIEW: TrialView = { center: [139.7671, 35.6812], zoom: 13 }

function loadTrialView(): TrialView {
  try {
    // getItem may return null; JSON.parse(null) parses "null", so coerce to the
    // same input explicitly and let the catch below handle the destructuring.
    // The cast mirrors the original runtime: a missing field fails the
    // Number.isFinite check below and falls through to the default view.
    const { lat, lng, zoom } = JSON.parse(localStorage.getItem('cycload_map_view') ?? 'null') as { lat: number; lng: number; zoom: number }
    if ([lat, lng, zoom].every(Number.isFinite) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && zoom >= 2 && zoom <= 21) {
      return { center: [lng, lat], zoom }
    }
  } catch { /* 破損値は既定表示に落とす。 */ }
  return DEFAULT_VIEW
}

// v6にsupported() helperはないためcanvas直でWebGL2可否を見る。
function webglSupported() {
  try {
    const canvas = document.createElement('canvas')
    return !!canvas.getContext('webgl2')
  } catch {
    return false
  }
}

export default function TrialMapView() {
  const { t } = useI18n()
  const containerRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState('loading')

  useEffect(() => {
    if (!webglSupported()) {
      setStatus('unsupported')
      return
    }
    const view = loadTrialView()
    let map: LibreMap | null = null
    try {
      map = new LibreMap({
        // The effect runs after mount, so the ref is set; the cast only tells
        // the compiler what the runtime guarantees.
        container: containerRef.current as HTMLElement,
        style: TRIAL_STYLE_URL,
        center: view.center,
        zoom: view.zoom,
        attributionControl: { compact: false },
      })
    } catch {
      setStatus('failed')
      return
    }
    map.addControl(new NavigationControl({ visualizePitch: false }), 'top-right')
    map.addControl(new GeolocateControl({ trackUserLocation: false }), 'top-right')
    map.on('load', () => setStatus('ready'))
    map.on('error', () => setStatus('failed'))
    return () => map.remove()
  }, [])

  return <>
    <div ref={containerRef} id="trial-map" aria-label={t('trial.mapLabel')} />
    {status !== 'ready' && <p role="status">{status === 'loading'
      ? t('trial.loading')
      : status === 'unsupported'
        ? t('trial.unsupported')
        : t('trial.failed')}</p>}
  </>
}
