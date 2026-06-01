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

export function getRoadPoints(report) {
  const { points } = normalizeRoadGeometry(report?.road_geometry)
  if (Array.isArray(points) && points.length > 1) return points

  const startLat = Number(report?.start_lat ?? report?.lat)
  const startLng = Number(report?.start_lng ?? report?.lng)
  const endLat = Number(report?.end_lat ?? startLat)
  const endLng = Number(report?.end_lng ?? startLng)
  return [
    [startLat, startLng],
    [endLat, endLng],
  ]
}
