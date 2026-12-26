// Pure geometry for the report form's confirmation preview (#72): the chosen
// stretch or place is normalized into a unit square so the form can draw a
// schematic SVG without any map or tile. Pure, so node:test pins it.

import type { AnyPoint, LatLng } from './types.ts'

/** A point in the unit square, x east and y north (so north is up in SVG when y is flipped). */
export interface PreviewPoint {
  x: number
  y: number
}

export interface PreviewShape {
  /** The normalized polyline; a single centred point for a one-point selection. */
  points: PreviewPoint[]
  start: PreviewPoint | null
  end: PreviewPoint | null
}

/** The finite, in-range coordinates of a point list, in order; anything else is dropped. */
export function validLatLngs(points: AnyPoint[]): LatLng[] {
  const valid: LatLng[] = []
  for (const point of points) {
    const lat = Number(Array.isArray(point) ? point[0] : point?.lat)
    const lng = Number(Array.isArray(point) ? point[1] : point?.lng ?? (point as { lon?: unknown } | null)?.lon)
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) valid.push({ lat, lng })
  }
  return valid
}

/**
 * Normalize coordinates into the unit square with a uniform scale (a degree of
 * longitude is shorter than a degree of latitude, so scaling both axes
 * independently would skew the shape) and the used range centred. One point
 * lands in the centre; no points yields an empty shape.
 */
export function previewShape(points: AnyPoint[]): PreviewShape {
  const valid = validLatLngs(points)
  if (valid.length === 0) return { points: [], start: null, end: null }
  if (valid.length === 1) {
    const centre = { x: 0.5, y: 0.5 }
    return { points: [centre], start: centre, end: centre }
  }
  let south = Infinity, west = Infinity, north = -Infinity, east = -Infinity
  for (const { lat, lng } of valid) {
    if (lat < south) south = lat
    if (lat > north) north = lat
    if (lng < west) west = lng
    if (lng > east) east = lng
  }
  const latSpan = north - south
  const lngSpan = east - west
  const span = Math.max(latSpan, lngSpan)
  // Every valid point can be identical, which leaves a zero span; the shape
  // then collapses to the centre instead of dividing by zero.
  if (span === 0) {
    const centre = { x: 0.5, y: 0.5 }
    return { points: valid.map((): PreviewPoint => centre), start: centre, end: centre }
  }
  const offsetX = (1 - lngSpan / span) / 2
  const offsetY = (1 - latSpan / span) / 2
  const normalized = valid.map(({ lat, lng }): PreviewPoint => ({
    x: offsetX + (lng - west) / span,
    y: offsetY + (lat - south) / span,
  }))
  return { points: normalized, start: normalized[0], end: normalized[normalized.length - 1] }
}

/**
 * Map a normalized point into an SVG viewBox, y flipped so north is up. The
 * scale is uniform — the shorter axis minus padding, centred on both axes —
 * so a non-square viewBox (96x56) letterboxes the schematic instead of
 * stretching it sideways.
 */
export function previewViewPoint(point: PreviewPoint, width: number, height: number, padding: number): { x: number; y: number } {
  const scale = Math.min(width, height) - padding * 2
  const offsetX = (width - scale) / 2
  const offsetY = (height - scale) / 2
  return {
    x: offsetX + point.x * scale,
    y: offsetY + (1 - point.y) * scale,
  }
}

/** "35.6812, 139.7016" — four decimals is enough to spot a mis-tap, short enough to read. */
export function formatCoordPair(lat: number, lng: number, digits = 4): string {
  return `${lat.toFixed(digits)}, ${lng.toFixed(digits)}`
}
