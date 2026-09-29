export const UNUSED_LABEL = 'unused'

export function normalizeRoadGeometry(raw) {
  if (Array.isArray(raw)) {
    return { points: raw, usageLabel: null }
  }

  if (raw && typeof raw === 'object') {
    const points = Array.isArray(raw.points) ? raw.points : []
    const usageLabel =
      typeof raw.usage_label === 'string' ? raw.usage_label : null
    return { points, usageLabel }
  }

  return { points: [], usageLabel: null }
}

export function buildRoadGeometry(points, usageLabel) {
  if (!Array.isArray(points) || points.length === 0) return null
  if (usageLabel) {
    return { points, usage_label: usageLabel }
  }
  return points
}

export function getUsageLabel(report) {
  const { usageLabel } = normalizeRoadGeometry(report?.road_geometry)
  return usageLabel
}

function isCoordinatePair(point) {
  return Array.isArray(point) && point.length >= 2 && point[0] != null && point[1] != null && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1]))
}

function isUsableNumberPair(point) {
  return Array.isArray(point) && point.length >= 2 && typeof point[0] === 'number' && typeof point[1] === 'number' && Number.isFinite(point[0]) && Number.isFinite(point[1])
}

export function getRoadPoints(report) {
  const { points } = normalizeRoadGeometry(report?.road_geometry)
  // Leaflet throws on NaN and silently reads a null coordinate as latitude 0,
  // so never hand it a point that has not been proven to be a real lat/lng pair.
  // MapView calls this for every report on every render, and the Worker already
  // validates what it stores, so return the array untouched in the normal case
  // instead of copying it twice.
  if (Array.isArray(points) && points.length > 1) {
    if (points.every(isUsableNumberPair)) return points
    const clean = points.filter(isCoordinatePair).map(([lat, lng]) => [Number(lat), Number(lng)])
    if (clean.length > 1) return clean
  }

  const startLat = Number(report?.start_lat ?? report?.lat)
  const startLng = Number(report?.start_lng ?? report?.lng)
  const endLat = Number(report?.end_lat ?? startLat)
  const endLng = Number(report?.end_lng ?? startLng)
  if (![startLat, startLng, endLat, endLng].every(Number.isFinite)) return []
  return [
    [startLat, startLng],
    [endLat, endLng],
  ]
}
