import {
  MapContainer,
  TileLayer,
  Polyline,
  CircleMarker,
  Popup,
  useMapEvents,
} from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { getRoadPoints } from '../lib/roadGeometry.js'

// Fix default marker icons broken by Vite's asset handling
import markerIconUrl from 'leaflet/dist/images/marker-icon.png'
import markerShadowUrl from 'leaflet/dist/images/marker-shadow.png'
delete L.Icon.Default.prototype._getIconUrl
L.Icon.Default.mergeOptions({
  iconUrl: markerIconUrl,
  shadowUrl: markerShadowUrl,
})

/** Returns a color based on the difficulty value (1-10). */
function difficultyColor(difficulty) {
  if (difficulty <= 3) return '#d9d9d9' // light gray
  if (difficulty <= 6) return '#8c8c8c' // medium gray
  return '#1f1f1f'                       // dark gray
}

/** Returns a line weight scaled by difficulty. */
function difficultyWeight(difficulty) {
  return 3 + Math.round((difficulty / 10) * 4) // 3-7 px
}

/**
 * Inner component that fires onMapClick when the map is in adding-mode.
 * Placed inside <MapContainer> so it can use useMapEvents.
 */
function ClickHandler({ isAddingMode, onMapClick }) {
  useMapEvents({
    click(e) {
      if (isAddingMode) onMapClick(e.latlng)
    },
  })
  return null
}

/**
 * Renders a single report: a road polyline (if geometry is available) or a
 * circle marker, plus a popup with photo and details.
 */
function ReportLayer({ report }) {
  const color = difficultyColor(report.difficulty)
  const weight = difficultyWeight(report.difficulty)
  const startLat = Number(report.start_lat ?? report.lat)
  const startLng = Number(report.start_lng ?? report.lng)
  const endLat = Number(report.end_lat ?? startLat)
  const endLng = Number(report.end_lng ?? startLng)
  const linePositions = getRoadPoints(report)
  const hasGeom = Array.isArray(linePositions) && linePositions.length > 1
  const date = report.created_at
    ? new Date(report.created_at).toLocaleDateString('ja-JP')
    : ''
  const averageLabel =
    typeof report.average_difficulty === 'number'
      ? report.average_difficulty
      : report.difficulty
  const recentLabel =
    typeof report.recent_average === 'number' ? report.recent_average : null

  const popup = (
    <Popup>
      <div className="popup-content">
        {report.photo_url && (
          <img
            src={report.photo_url}
            alt="報告写真"
            className="popup-photo"
          />
        )}
        <div className="popup-difficulty" style={{ color }}>
          {report.is_aggregated ? '平均' : '通りにくい度'}：{averageLabel} / 10
        </div>
        {report.reports_count > 1 && (
          <div className="popup-meta">件数: {report.reports_count} 件</div>
        )}
        {report.reports_count > 1 && recentLabel !== null && (
          <div className="popup-meta">
            最近の平均: {recentLabel} / 10（{report.recent_count ?? 0} 件）
          </div>
        )}
        {report.discarded_count > 0 && (
          <div className="popup-meta muted">過去 {report.discarded_count} 件は使用しない</div>
        )}
        <div className="popup-date">
          区間: {startLat.toFixed(5)}, {startLng.toFixed(5)} → {endLat.toFixed(5)}, {endLng.toFixed(5)}
        </div>
        {date && <div className="popup-date">{date}</div>}
      </div>
    </Popup>
  )

  if (hasGeom) {
    return (
      <>
        <Polyline positions={linePositions} color={color} weight={weight}>
          {popup}
        </Polyline>
        {linePositions.map((position, index) => (
          <CircleMarker
            key={`${report.id}-pt-${index}`}
            center={position}
            radius={3}
            pathOptions={{ color, fillColor: color, fillOpacity: 0.85 }}
            interactive={false}
          />
        ))}
      </>
    )
  }

  return (
    <CircleMarker
      center={[startLat, startLng]}
      radius={10}
      pathOptions={{ color, fillColor: color, fillOpacity: 0.55 }}
    >
      {popup}
    </CircleMarker>
  )
}

/**
 * Main map component.
 *
 * Props:
 *  - reports: array of report objects
 *  - isAddingMode: boolean – when true, cursor changes and clicks are captured
 *  - onMapClick: (latlng) => void
 */
export default function MapView({ reports, isAddingMode, onMapClick, selectedPoints }) {
  const selectedRoad =
    Array.isArray(selectedPoints) && selectedPoints.length > 1
      ? selectedPoints.map((point) => [point.lat, point.lng])
      : null
  const selectedStart = selectedPoints?.[0]
  const selectedEnd =
    selectedPoints && selectedPoints.length > 1
      ? selectedPoints[selectedPoints.length - 1]
      : null
  const midPoints =
    selectedPoints && selectedPoints.length > 2
      ? selectedPoints.slice(1, -1)
      : []

  return (
    <MapContainer
      center={[35.6812, 139.7671]} // Tokyo
      zoom={13}
      className="map-container"
      style={{ cursor: isAddingMode ? 'crosshair' : 'grab' }}
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />

      <ClickHandler isAddingMode={isAddingMode} onMapClick={onMapClick} />

      {selectedStart && (
        <CircleMarker
          center={[selectedStart.lat, selectedStart.lng]}
          radius={7}
          pathOptions={{ color: '#111111', fillColor: '#111111', fillOpacity: 0.85 }}
        >
          <Popup>始点</Popup>
        </CircleMarker>
      )}

      {midPoints.map((point, index) => (
        <CircleMarker
          key={`mid-${index}`}
          center={[point.lat, point.lng]}
          radius={4}
          pathOptions={{ color: '#6b6b6b', fillColor: '#6b6b6b', fillOpacity: 0.75 }}
          interactive={false}
        />
      ))}

      {selectedEnd && (
        <CircleMarker
          center={[selectedEnd.lat, selectedEnd.lng]}
          radius={7}
          pathOptions={{ color: '#4b4b4b', fillColor: '#4b4b4b', fillOpacity: 0.85 }}
        >
          <Popup>終点</Popup>
        </CircleMarker>
      )}

      {Array.isArray(selectedRoad) && selectedRoad.length > 1 && (
        <Polyline
          positions={selectedRoad}
          color="#4f4f4f"
          weight={6}
          opacity={0.9}
        />
      )}

      {reports.map((r) => (
        <ReportLayer key={r.id} report={r} />
      ))}
    </MapContainer>
  )
}
