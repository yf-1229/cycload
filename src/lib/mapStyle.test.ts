import test from 'node:test'
import assert from 'node:assert/strict'
import { darkenLayerValue, darkenStyleValue, invertLightness } from './mapStyle.ts'

test('inverting lightness turns the pale basemap dark and its ink light', () => {
  assert.equal(invertLightness('#ffffff'), '#000000')
  assert.equal(invertLightness('#000000'), '#ffffff')
  assert.equal(invertLightness('#f5f5f5'), '#0a0a0a')
})

test('hue and saturation survive so water stays blue and parks green', () => {
  assert.equal(invertLightness('#c8ecff'), '#042333')
  assert.equal(invertLightness('#c8e6c9'), '#1b351c')
})

test('alpha is preserved and non-colour values pass through', () => {
  assert.equal(invertLightness('rgba(255, 255, 255, 0.5)'), 'rgba(0, 0, 0, 0.5)')
  assert.equal(invertLightness('transparent'), 'transparent')
  assert.equal(invertLightness('round'), 'round')
  assert.equal(invertLightness(4 as unknown as string), 4)
})

test('expressions keep their shape and only transform colour literals', () => {
  const expression = ['case', ['==', ['get', 'class'], 'park'], '#c8e6c9', ['match', ['get', 'x'], 'a', 'rgba(0,0,0,0.3)', '#123456']]
  assert.deepEqual(darkenStyleValue(expression), ['case', ['==', ['get', 'class'], 'park'], '#1b351c', ['match', ['get', 'x'], 'a', 'rgba(255, 255, 255, 0.3)', '#aecbe8']])
})

test('a paint object is walked recursively', () => {
  assert.deepEqual(darkenStyleValue({ 'line-color': '#ffffff', 'line-width': 3 }), { 'line-color': '#000000', 'line-width': 3 })
})

// Report colours must be the only pigment in dark mode: a road layer repainted
// as saturated amber sat on the same hue as 注意 and 避けたい.
test('dark road layers are capped to near-neutral while land cover keeps its hue', () => {
  assert.equal(darkenLayerValue('road_major_rail', '#e8c88a'), '#4e493e')
  assert.equal(darkenLayerValue('bridge_major_casing', '#f2b73a'), '#766e5c')
  assert.equal(darkenLayerValue('landcover_wood', '#c8e6c9'), invertLightness('#c8e6c9'))
  // A label colour on a road layer is still a colour, just not a saturated one.
  assert.match(darkenLayerValue('road_label', '#5b5b5b') as string, /^#[0-9a-f]{6}$/)
})
