// Widening the first viewport is the only place the app fetches outside what
// the map shows: a fresh visit that lands on empty ground should still show
// that the pilot has reports somewhere near, instead of a bare basemap.
// Web Mercator cannot render past ±85°, so the growth is clamped there rather
// than asking the API for a box that does not exist.
const MAX_LAT = 85
const MAX_LNG = 180

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

export function expandBounds(bounds, factor = 2) {
  const latPad = ((bounds.north - bounds.south) * (factor - 1)) / 2
  const lngPad = ((bounds.east - bounds.west) * (factor - 1)) / 2
  return {
    south: clamp(bounds.south - latPad, -MAX_LAT, MAX_LAT),
    west: clamp(bounds.west - lngPad, -MAX_LNG, MAX_LNG),
    north: clamp(bounds.north + latPad, -MAX_LAT, MAX_LAT),
    east: clamp(bounds.east + lngPad, -MAX_LNG, MAX_LNG),
  }
}
