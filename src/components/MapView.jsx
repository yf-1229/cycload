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
  if (difficulty <= 3) return '#FFD700' // yellow
  if (difficulty <= 6) return '#FF6600' // orange
  return '#E82020'                       // red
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
  const linePositions =
    Array.isArray(report.road_geometry) && report.road_geometry.length > 1
      ? report.road_geometry
      : [
          [startLat, startLng],
          [endLat, endLng],
        ]
  const hasGeom = Array.isArray(linePositions) && linePositions.length > 1
  const date = new Date(report.created_at).toLocaleDateString('ja-JP')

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
          通りにくい度：{report.difficulty} / 10
        </div>
        <div className="popup-date">
          区間: {startLat.toFixed(5)}, {startLng.toFixed(5)} → {endLat.toFixed(5)}, {endLng.toFixed(5)}
        </div>
        <div className="popup-date">{date}</div>
      </div>
    </Popup>
  )

  if (hasGeom) {
    return (
      <Polyline positions={linePositions} color={color} weight={weight}>
        {popup}
      </Polyline>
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
export default function MapView({ reports, isAddingMode, onMapClick, selectedStart, selectedEnd }) {
  const selectedRoad =
    selectedStart && selectedEnd
      ? [
          [selectedStart.lat, selectedStart.lng],
          [selectedEnd.lat, selectedEnd.lng],
        ]
      : null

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
          pathOptions={{ color: '#0ea5e9', fillColor: '#0ea5e9', fillOpacity: 0.75 }}
        >
          <Popup>始点</Popup>
        </CircleMarker>
      )}

      {selectedEnd && (
        <CircleMarker
          center={[selectedEnd.lat, selectedEnd.lng]}
          radius={7}
          pathOptions={{ color: '#f43f5e', fillColor: '#f43f5e', fillOpacity: 0.75 }}
        >
          <Popup>終点</Popup>
        </CircleMarker>
      )}

      {Array.isArray(selectedRoad) && selectedRoad.length > 1 && (
        <Polyline
          positions={selectedRoad}
          color="#7A7A7A"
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
