import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeRoutePoints, decodeRouteParam, buildShareUrl } from './routeShare.js'

const points = [{ lat: 35.6812, lng: 139.7671 }, { lat: 35.685, lng: 139.772 }]

test('encode and decode round-trip waypoints', () => {
  const raw = encodeRoutePoints(points)
  assert.match(raw, /^35\.68120,139\.76710;35\.68500,139\.77200$/)
  assert.deepEqual(decodeRouteParam(raw), [
    { lat: 35.6812, lng: 139.7671 },
    { lat: 35.685, lng: 139.772 },
  ])
})

test('malformed links are rejected with a Japanese message', () => {
  for (const raw of ['', '35.68', '35.68,139.76', 'abc,139.76;35.69,139.78', '95,139.76;35.69,139.78', '35.68,199;35.69,139.78']) {
    assert.throws(() => decodeRouteParam(raw), /共有リンクの形式が正しくありません/, raw || '(empty)')
  }
})

test('links that break the 1km rule never open', () => {
  assert.throws(
    () => decodeRouteParam('35,139;35.05,139'),
    /1kmを超えている/,
  )
})

// The caller shows the message only for RangeError, because that is the class
// this module uses for "the visitor's link is the problem". A plain Error would
// be swallowed and a broken share link would silently land on a blank map.
test('every refused link is a RangeError, not a generic Error', () => {
  for (const raw of ['', '35.68,139.76', 'abc,139.76;35.69,139.78', '35,139;35.05,139']) {
    let caught
    try { decodeRouteParam(raw) } catch (error) { caught = error }
    assert.ok(caught instanceof RangeError, raw || '(empty)')
    assert.match(caught.message, /共有リンク|1kmを超えている/)
  }
})

test('share URLs keep the page and carry the route', () => {
  assert.equal(
    buildShareUrl(points, 'https://example.com/cycload/?foo=1#bar'),
    `https://example.com/cycload/?route=${encodeRoutePoints(points)}`,
  )
  assert.throws(() => buildShareUrl([{ lat: 35.68, lng: 139.76 }], 'https://example.com/'), /共有できる点/)
})
