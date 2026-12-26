// Map style helpers for the MapLibre basemap.
//
// Dark mode is a paint transform, not a CSS filter over the tile pane: the
// remote vector style is the authority on every colour it draws, so walking its
// layers and inverting each colour's lightness keeps roads, water and labels
// legible instead of turning the whole canvas into a photographic negative.
// Only colour literals inside paint values are touched; line widths, opacities,
// dash arrays and non-colour strings pass through untouched.

export const DEFAULT_MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty'

const HEX_RE = /^#([0-9a-f]{3,8})$/i
const RGB_RE = /^rgba?\(\s*([0-9.]+%?)\s*[, ]\s*([0-9.]+%?)\s*[, ]\s*([0-9.]+%?)\s*(?:[,/]\s*([0-9.]+%?)\s*)?\)$/i
const HSL_RE = /^hsla?\(\s*([0-9.]+)(?:deg)?\s*[, ]\s*([0-9.]+)%\s*[, ]\s*([0-9.]+)%\s*(?:[,/]\s*([0-9.]+%?)\s*)?\)$/i

import type { MapStyleLayer, MapStyleLike, PaintOverride } from './types.ts'

interface RgbaColor {
  r: number
  g: number
  b: number
  a: number | null
}

function channel(value: string): number {
  return value.endsWith('%') ? Math.round((parseFloat(value) / 100) * 255) : Math.round(parseFloat(value))
}

function alpha(value?: string): number | null {
  if (value == null) return null
  return value.endsWith('%') ? parseFloat(value) / 100 : parseFloat(value)
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const red = r / 255, green = g / 255, blue = b / 255
  const max = Math.max(red, green, blue), min = Math.min(red, green, blue)
  const lightness = (max + min) / 2
  if (max === min) return [0, 0, lightness]
  const delta = max - min
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min)
  let hue
  if (max === red) hue = (green - blue) / delta + (green < blue ? 6 : 0)
  else if (max === green) hue = (blue - red) / delta + 2
  else hue = (red - green) / delta + 4
  return [(hue / 6) * 360, saturation, lightness]
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360 / 360
  if (s === 0) return [l * 255, l * 255, l * 255]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const channelAt = (t: number): number => {
    let value = t
    if (value < 0) value += 1
    if (value > 1) value -= 1
    if (value < 1 / 6) return p + (q - p) * 6 * value
    if (value < 1 / 2) return q
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6
    return p
  }
  return [channelAt(hue + 1 / 3) * 255, channelAt(hue) * 255, channelAt(hue - 1 / 3) * 255]
}

function parseColor(value: string): RgbaColor | null {
  let match = HEX_RE.exec(value)
  if (match) {
    const raw = match[1]
    // The HEX_RE above guarantees 3-8 hex digits, so match() never returns null here.
    const expand = (raw.length === 3 || raw.length === 4
      ? raw.split('').map((digit) => digit + digit)
      : raw.match(/../g)) as string[]
    const [r, g, b] = expand.slice(0, 3).map((part) => parseInt(part, 16))
    const a = expand.length === 4 ? parseInt(expand[3], 16) / 255 : null
    return { r, g, b, a }
  }
  match = RGB_RE.exec(value)
  if (match) return { r: channel(match[1]), g: channel(match[2]), b: channel(match[3]), a: alpha(match[4]) }
  match = HSL_RE.exec(value)
  if (match) {
    const [r, g, b] = hslToRgb(parseFloat(match[1]), parseFloat(match[2]) / 100, parseFloat(match[3]) / 100)
    return { r: Math.round(r), g: Math.round(g), b: Math.round(b), a: alpha(match[4]) }
  }
  return null
}

const hexByte = (value: number): string => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')

/**
 * Invert a colour's lightness while keeping hue and saturation: the basemap
 * keeps its cartography (green parks, blue water, light casing) but sits on a
 * dark ground. Returns the input untouched when it is not a colour literal, so
 * `transparent`, `none`, font names and layout keywords survive.
 */
export function invertLightness(value: string, { saturationCap = 1 }: { saturationCap?: number } = {}): string {
  const color = parseColor(value)
  if (!color) return value
  const [h, s, l] = rgbToHsl(color.r, color.g, color.b)
  const [r, g, b] = hslToRgb(h, Math.min(s * 0.85, saturationCap), 1 - l)
  if (color.a != null && color.a < 1) return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Number(color.a.toFixed(3))})`
  return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`
}

/**
 * Recursively transform colour literals in a paint value. Expressions are plain
 * arrays of literals and operators, and a style commonly carries its palette
 * inside a `case`/`match`; only string leaves that parse as colours change.
 */
export function darkenStyleValue(value: unknown, options: { saturationCap?: number } = {}): unknown {
  if (typeof value === 'string') return invertLightness(value, options)
  if (Array.isArray(value)) return value.map((entry) => darkenStyleValue(entry, options))
  if (value && typeof value === 'object') {
    const next: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) next[key] = darkenStyleValue(entry, options)
    return next
  }
  return value
}

/**
 * Layers whose colour is the road network. In dark mode these are capped to near
 * neutral: repainting an amber arterial as saturated amber put the basemap on
 * the same hues as 注意 and 避けたい, and a report line on that street could not
 * be told from the street. Parks, water and land use keep their hue.
 */
const NEUTRAL_LAYER_ID = /(road|highway|street|transport|rail|bridge|tunnel|aeroway|pier|parking|runway)/i
const ROAD_SATURATION_CAP = 0.12

export function darkenLayerValue(layerId: string, value: unknown): unknown {
  const options = NEUTRAL_LAYER_ID.test(String(layerId)) ? { saturationCap: ROAD_SATURATION_CAP } : {}
  return darkenStyleValue(value, options)
}

/**
 * Apply the dark palette to every style layer and return the originals so the
 * light theme can be restored without refetching the style. Our own data layers
 * (reports, route, reference) are added after this and keep their literal
 * colours, which encode information rather than theme.
 */
export function applyDarkMapPaint(map: MapStyleLike, skipLayers: Set<string> = new Set()): PaintOverride[] {
  const originals: PaintOverride[] = []
  const layers: MapStyleLayer[] = map.getStyle?.()?.layers || []
  for (const layer of layers) {
    if (skipLayers.has(layer.id)) continue
    for (const property of Object.keys(layer.paint || {})) {
      let current
      try { current = map.getPaintProperty(layer.id, property) } catch { continue }
      if (current === undefined) continue
      const next = darkenLayerValue(layer.id, current)
      if (JSON.stringify(next) === JSON.stringify(current)) continue
      try {
        map.setPaintProperty(layer.id, property, next)
        originals.push({ id: layer.id, property, value: current })
      } catch { /* A property this style version rejects stays as it was. */ }
    }
    if (layer.type === 'raster') {
      for (const [property, value] of [['raster-brightness-max', 0.45], ['raster-saturation', -0.2]] as [string, number][]) {
        try {
          const current = map.getPaintProperty(layer.id, property)
          map.setPaintProperty(layer.id, property, value)
          originals.push({ id: layer.id, property, value: current })
        } catch { /* Optional raster paint; the layer still renders. */ }
      }
    }
  }
  return originals
}

export function restoreMapPaint(map: MapStyleLike, originals: unknown): void {
  if (!Array.isArray(originals)) return
  for (const { id, property, value } of originals) {
    try { map.setPaintProperty(id, property, value) } catch { /* Layer removed with the style. */ }
  }
}
