import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGeocodeUrl, parseGeocodeResults, shortenDisplayName } from './geocode.ts'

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
  // The country name is stripped by the #73 shortening; the coordinates and
  // the remaining name are untouched.
  assert.deepEqual(parsed, [{ name: '渋谷駅, 渋谷区, 東京都', lat: 35.658, lng: 139.7016 }])
  assert.deepEqual(parseGeocodeResults({ error: 'nope' }), [])
  assert.deepEqual(parseGeocodeResults(null), [])
})

test('shortening drops postal codes and the country name (#73)', () => {
  assert.equal(
    shortenDisplayName('○○駐輪場, ○○町, ○○区, 大阪市, 大阪府, 530-0001, 日本'),
    '○○駐輪場, ○○町, ○○区, 大阪市, 大阪府',
  )
  // "〒" prefixed codes and English country spellings go too.
  assert.equal(shortenDisplayName('○○邸, 東京都, 〒100-0001, Japan'), '○○邸, 東京都')
})

test('only a part that is entirely a postal code is dropped; names containing digits stay (#73)', () => {
  // A phone number or room number inside a facility part must not be mistaken
  // for a postal code.
  assert.equal(
    shortenDisplayName('○○医院（TEL 06-1234-5678）, ○○町, 大阪市, 大阪府, 530-0001, 日本'),
    '○○医院（TEL 06-1234-5678）, ○○町, 大阪市, 大阪府',
  )
  assert.equal(shortenDisplayName('○○ビル 123-4567号室, 東京都, 〒100-0001'), '○○ビル 123-4567号室, 東京都')
})

test('shortening collapses duplicate parts (#73)', () => {
  assert.equal(shortenDisplayName('○○駅, 渋谷区, 渋谷区, 東京都'), '○○駅, 渋谷区, 東京都')
})

test('an over-long address keeps the leading name and the administrative tail (#73)', () => {
  const long = '○○公園, 1丁目, 2番, ○○町, ○○区, 大阪市, 大阪府, 日本'
  assert.equal(shortenDisplayName(long), '○○公園, ○○町, ○○区, 大阪市, 大阪府')
})

test('a short address is returned unchanged apart from trimming (#73)', () => {
  assert.equal(shortenDisplayName('渋谷駅, 渋谷区, 東京都'), '渋谷駅, 渋谷区, 東京都')
  assert.equal(shortenDisplayName('  札幌駅  ,  北区, 札幌市, 北海道 '), '札幌駅, 北区, 札幌市, 北海道')
})
