import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGeocodeUrl, parseGeocodeResults } from './geocode.ts'

test('the query is asked for in Japanese, limited to Japan', () => {
  const url = new URL(buildGeocodeUrl('渋谷駅'))
  assert.equal(url.origin + url.pathname, 'https://nominatim.openstreetmap.org/search')
  assert.equal(url.searchParams.get('q'), '渋谷駅')
  assert.equal(url.searchParams.get('countrycodes'), 'jp')
  assert.equal(url.searchParams.get('accept-language'), 'ja')
  assert.equal(url.searchParams.get('limit'), '5')
})

test('rows become name and coordinates, and unusable rows are dropped', () => {
  const parsed = parseGeocodeResults([
    { display_name: '渋谷駅, 渋谷区, 東京都, 日本', lat: '35.658', lon: '139.7016' },
    { display_name: 'places without a coordinate', lat: 'nope', lon: '139.7' },
    { display_name: '', lat: '35.6', lon: '139.7' },
    { display_name: 'outside the meridian', lat: '95', lon: '139.7' },
    null,
  ])
  assert.deepEqual(parsed, [{ name: '渋谷駅, 渋谷区, 東京都, 日本', lat: 35.658, lng: 139.7016 }])
  assert.deepEqual(parseGeocodeResults({ error: 'nope' }), [])
  assert.deepEqual(parseGeocodeResults(null), [])
})
