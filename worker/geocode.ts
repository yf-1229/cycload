// Place search is proxied through the Worker for two reasons: Nominatim's usage
// policy requires an identifying User-Agent (a browser cannot set one) and one
// request per second, and the per-IP cap is what paces it. The parsing lives
// here so it is testable without a network: an upstream that answers with
// anything unexpected must produce an empty list, never a crash or a raw body.

export const GEOCODE_ENDPOINT = 'https://nominatim.openstreetmap.org/search'
// The results are Japanese addresses, so the query is asked for in Japanese and
// limited to Japan: the product's coverage and posting rules are Japan-only.
export interface GeocodeResult {
  name: string
  lat: number
  lng: number
}

export function buildGeocodeUrl(query: string): string {
  const params = new URLSearchParams({
    q: query,
    format: 'jsonv2',
    countrycodes: 'jp',
    limit: '5',
    'accept-language': 'ja',
  })
  return `${GEOCODE_ENDPOINT}?${params}`
}

// A Nominatim display_name is the full postal address ("○○, 1丁目, ○○町,
// ○○区, 大阪市, 大阪府, 530-0001, 日本"), which is far too long for a search
// result row (#73). The parts that never distinguish one candidate — postal
// codes and the country — are dropped, duplicates collapse, and an over-long
// list is trimmed from the middle while the leading place name and the trailing
// ward/city/prefecture parts stay.
// Anchored: only a part that is entirely a postal code (〒 optional) is
// dropped, so a facility name that merely contains digits survives.
const POSTAL_CODE = /^(〒?\s*\d{3}-?\d{4})$/
const COUNTRY_NAMES = new Set(['日本', 'japan', 'nippon'])
// Five parts is about the longest readable row ("施設名, 町名, 区, 市, 都道府県").
const MAX_PARTS = 5

export function shortenDisplayName(displayName: string): string {
  const parts: string[] = []
  for (const raw of displayName.split(',')) {
    const part = raw.trim()
    if (!part) continue
    if (POSTAL_CODE.test(part)) continue
    if (COUNTRY_NAMES.has(part.toLowerCase())) continue
    // A repeated part (Nominatim sometimes repeats the ward or city) adds no
    // way to tell candidates apart.
    if (parts.includes(part)) continue
    parts.push(part)
  }
  if (parts.length <= MAX_PARTS) return parts.join(', ')
  // Too many parts: drop the middle detail, keep the first (facility/place
  // name) and the trailing administrative tail (ward, city, prefecture).
  return [parts[0], ...parts.slice(-(MAX_PARTS - 1))].join(', ')
}

/**
 * Reduce Nominatim rows to what the app draws and flies to. A row without a
 * finite coordinate is dropped rather than defaulted to 0,0, which is in the
 * Atlantic and outside the country this product serves.
 */
export function parseGeocodeResults(body: unknown): GeocodeResult[] {
  if (!Array.isArray(body)) return []
  const results: GeocodeResult[] = []
  for (const row of body) {
    const lat = Number(row?.lat)
    const lng = Number(row?.lon)
    const name = typeof row?.display_name === 'string' ? row.display_name.trim() : ''
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue
    if (!name) continue
    // If shortening ever consumed everything, keep the original rather than
    // showing an empty label.
    const shortened = shortenDisplayName(name)
    results.push({ name: shortened || name, lat, lng })
  }
  return results
}
