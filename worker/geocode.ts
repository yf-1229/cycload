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
    results.push({ name, lat, lng })
  }
  return results
}
