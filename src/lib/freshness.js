// Freshness labels for report popups and the coverage hint. Kept as its own
// module because dates appear in several surfaces with one shared wording.
// The web guideline work banned emoji but not relative time; riders care about
// "3 days ago vs last year", not calendar precision.

const DAY_MS = 24 * 60 * 60 * 1000
const MONTH_DAYS = 30
const YEAR_DAYS = 365

/**
 * Japanese relative age for an ISO date. Returns null when the value cannot be
 * parsed, so callers render nothing instead of 「Invalid Date」 — an unparsable
 * date is missing data, not "today".
 */
export function formatAgeLabel(isoDate, now = Date.now()) {
  const time = Date.parse(isoDate)
  if (!Number.isFinite(time)) return null
  const days = Math.floor((now - time) / DAY_MS)
  if (days <= 0) return '今日'
  if (days < 31) return `${days}日前`
  const months = Math.floor(days / MONTH_DAYS)
  if (months < 12) return `${months}か月前`
  return `${Math.floor(days / YEAR_DAYS)}年前`
}
