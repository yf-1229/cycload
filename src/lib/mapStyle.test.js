import test from 'node:test'
import assert from 'node:assert/strict'
import { darkenStyleValue, invertLightness } from './mapStyle.js'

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
  assert.equal(invertLightness(4), 4)
})

test('expressions keep their shape and only transform colour literals', () => {
  const expression = ['case', ['==', ['get', 'class'], 'park'], '#c8e6c9', ['match', ['get', 'x'], 'a', 'rgba(0,0,0,0.3)', '#123456']]
  assert.deepEqual(darkenStyleValue(expression), ['case', ['==', ['get', 'class'], 'park'], '#1b351c', ['match', ['get', 'x'], 'a', 'rgba(255, 255, 255, 0.3)', '#aecbe8']])
})

test('a paint object is walked recursively', () => {
  assert.deepEqual(darkenStyleValue({ 'line-color': '#ffffff', 'line-width': 3 }), { 'line-color': '#000000', 'line-width': 3 })
})
