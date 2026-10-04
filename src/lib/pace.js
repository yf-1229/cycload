// Estimated ride time from a drawn line. The router is elevation-blind and the
// app promises no navigation, so this is a plain distance / speed estimate
// shown next to the distance — not a route ETA from traffic data.

export const PACE_PROFILES = [
  { value: 'relaxed', label: 'ゆっくり', kmh: 12 },
  { value: 'normal', label: 'ふつう', kmh: 15 },
  { value: 'brisk', label: 'しっかり', kmh: 20 },
]

export function paceKmh(value) {
  const profile = PACE_PROFILES.find((item) => item.value === value)
  return profile ? profile.kmh : PACE_PROFILES[1].kmh
}

export function estimateSeconds(distanceMeters, kmh) {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) return null
  if (!Number.isFinite(kmh) || kmh <= 0) return null
  return (distanceMeters / 1000 / kmh) * 3600
}

export function formatDuration(totalSeconds) {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '—'
  const minutes = Math.round(totalSeconds / 60)
  if (minutes < 1) return '約1分未満'
  if (minutes < 60) return `約${minutes}分`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `約${hours}時間` : `約${hours}時間${rest}分`
}
