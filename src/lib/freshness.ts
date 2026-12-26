import { intlLocale } from './i18n.ts'

// Freshness labels for report popups and the coverage hint. Kept as its own
// module because dates appear in several surfaces with one shared wording.
// The web guideline work banned emoji but not relative time; riders care about
// "3 days ago vs last year", not calendar precision.

const DAY_MS = 24 * 60 * 60 * 1000
const MONTH_DAYS = 30
const YEAR_DAYS = 365

/**
 * Relative age for an ISO date. Japanese keeps the app's established wording
 * (今日／n日前／nか月前／n年前); other languages use Intl.RelativeTimeFormat so
 * "yesterday" / "1 month ago" come from the platform rather than a hand-rolled
 * table. Returns null when the value cannot be parsed, so callers render
 * nothing instead of 「Invalid Date」 — unparsable is missing data, not "today".
 */
export function formatAgeLabel(isoDate: string | null | undefined, now: number = Date.now(), language: string = 'ja'): string | null {
  const time = Date.parse(isoDate as string)
  if (!Number.isFinite(time)) return null
  const days = Math.floor((now - time) / DAY_MS)
  if (language === 'ja') {
    if (days <= 0) return '今日'
    if (days < 31) return `${days}日前`
    const months = Math.floor(days / MONTH_DAYS)
    if (months < 12) return `${months}か月前`
    return `${Math.floor(days / YEAR_DAYS)}年前`
  }
  const format = new Intl.RelativeTimeFormat(intlLocale(language), { numeric: 'auto' })
  if (days <= 0) return format.format(0, 'day')
  if (days < 31) return format.format(-days, 'day')
  const months = Math.floor(days / MONTH_DAYS)
  if (months < 12) return format.format(-months, 'month')
  return format.format(-Math.floor(days / YEAR_DAYS), 'year')
}
