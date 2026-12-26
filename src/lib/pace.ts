import { formatNumber, ja, translate } from './i18n.ts'

// Estimated ride time from a drawn line. The router is elevation-blind and the
// app promises no navigation, so this is a plain distance / speed estimate
// shown next to the distance — not a route ETA from traffic data.

interface PaceProfile {
  value: string
  labelKey: string
  kmh: number
}

export const PACE_PROFILES: PaceProfile[] = [
  { value: 'relaxed', labelKey: 'pace.relaxed', kmh: 12 },
  { value: 'normal', labelKey: 'pace.normal', kmh: 15 },
  { value: 'brisk', labelKey: 'pace.brisk', kmh: 20 },
]

export function paceKmh(value: string): number {
  const profile = PACE_PROFILES.find((item) => item.value === value)
  return profile ? profile.kmh : PACE_PROFILES[1].kmh
}

export function estimateSeconds(distanceMeters: number, kmh: number): number | null {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) return null
  if (!Number.isFinite(kmh) || kmh <= 0) return null
  return (distanceMeters / 1000 / kmh) * 3600
}

// Defaults to Japanese because this module is also called by node:test and by
// non-React helpers; the UI passes its active language explicitly.
export function formatDuration(totalSeconds: number, language: string = 'ja'): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '—'
  const t: (key: string, params?: Record<string, unknown>) => string =
    language === 'ja' ? ja : (key, params) => translate(key, params, language)
  const minutes = Math.round(totalSeconds / 60)
  if (minutes < 1) return t('duration.lessThanMinute')
  if (minutes < 60) return t('duration.minutes', { minutes: formatNumber(minutes, {}, language) })
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (rest === 0) return t('duration.hours', { hours: formatNumber(hours, {}, language) })
  return t('duration.hoursMinutes', { hours: formatNumber(hours, {}, language), minutes: formatNumber(rest, {}, language) })
}
