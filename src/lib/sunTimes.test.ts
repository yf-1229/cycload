import test from 'node:test'
import assert from 'node:assert/strict'
import { computeSunTimes } from './sunTimes.ts'

// The reference values below are the published sunrise/sunset times for the
// named city and day (国立天文台暦計算室 and derived calendars), expressed in
// JST. Tests compare in Asia/Tokyo regardless of the runner's own timezone,
// and the input Date is built from local calendar fields so its local date is
// the intended day in any timezone.
const TOLERANCE_MIN = 4

// Minutes after midnight in Asia/Tokyo for the absolute instant.
function jstMinutes(date: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date)
  const hour = Number(parts.find((p) => p.type === 'hour')?.value)
  const minute = Number(parts.find((p) => p.type === 'minute')?.value)
  return hour * 60 + minute
}

// Clock-face distance in minutes, so a value near midnight does not fail on wrap.
function clockDiff(a: number, b: number): number {
  const raw = Math.abs(a - b)
  return Math.min(raw, 1440 - raw)
}

function assertJstTime(actual: Date | null, expectedHHMM: string, label: string) {
  assert.ok(actual instanceof Date && Number.isFinite(actual.getTime()), `${label}: expected a Date, got ${actual}`)
  const [h, m] = expectedHHMM.split(':').map(Number)
  const diff = clockDiff(jstMinutes(actual), h * 60 + m)
  assert.ok(diff <= TOLERANCE_MIN, `${label}: expected ${expectedHHMM} JST ±${TOLERANCE_MIN}min, got ${jstMinutes(actual) / 60}h (${diff}min off)`)
}

test('Tokyo around the winter solstice (2026-12-27): sunrise 6:48, sunset 16:33, civil dusk 17:02 JST', () => {
  const sun = computeSunTimes(new Date(2026, 11, 27), 35.68, 139.69)
  assertJstTime(sun.sunrise, '06:48', 'Tokyo 2026-12-27 sunrise')
  assertJstTime(sun.sunset, '16:33', 'Tokyo 2026-12-27 sunset')
  assertJstTime(sun.civilDusk, '17:02', 'Tokyo 2026-12-27 civil dusk')
  assertJstTime(sun.civilDawn, '06:19', 'Tokyo 2026-12-27 civil dawn')
})

test('Tokyo around the summer solstice (2026-06-21): sunrise 4:26, sunset 19:00 JST', () => {
  const sun = computeSunTimes(new Date(2026, 5, 21), 35.68, 139.69)
  assertJstTime(sun.sunrise, '04:26', 'Tokyo 2026-06-21 sunrise')
  assertJstTime(sun.sunset, '19:00', 'Tokyo 2026-06-21 sunset')
  assertJstTime(sun.civilDawn, '03:55', 'Tokyo 2026-06-21 civil dawn')
  assertJstTime(sun.civilDusk, '19:31', 'Tokyo 2026-06-21 civil dusk')
})

test('Osaka around the winter solstice (2026-12-22): sunrise 7:01, sunset 16:51 JST', () => {
  const sun = computeSunTimes(new Date(2026, 11, 22), 34.69, 135.50)
  assertJstTime(sun.sunrise, '07:01', 'Osaka 2026-12-22 sunrise')
  assertJstTime(sun.sunset, '16:51', 'Osaka 2026-12-22 sunset')
})

test('Osaka around the summer solstice (2026-06-21): sunrise 4:45, sunset 19:14 JST', () => {
  const sun = computeSunTimes(new Date(2026, 5, 21), 34.69, 135.50)
  assertJstTime(sun.sunrise, '04:45', 'Osaka 2026-06-21 sunrise')
  assertJstTime(sun.sunset, '19:14', 'Osaka 2026-06-21 sunset')
})

test('the local date of the input decides the day, not the UTC date', () => {
  // 2026-12-27 20:00 JST is still 2026-12-27 11:00 UTC: the sunset computed
  // must be that local day's sunset (16:33 JST), not the UTC day's.
  const lateEveningJst = new Date(Date.UTC(2026, 11, 27, 11, 0, 0))
  const sun = computeSunTimes(lateEveningJst, 35.68, 139.69)
  assertJstTime(sun.sunset, '16:33', 'local-date sunset')
})

test('midnight sun and polar night return null instead of a bogus time', () => {
  const summer = computeSunTimes(new Date(2026, 5, 21), 80, 0)
  assert.equal(summer.sunrise, null)
  assert.equal(summer.sunset, null)
  // At 80°N on the solstice the sun never reaches -6° either.
  assert.equal(summer.civilDawn, null)
  assert.equal(summer.civilDusk, null)
  const winter = computeSunTimes(new Date(2026, 11, 22), 80, 0)
  assert.equal(winter.sunrise, null)
  assert.equal(winter.sunset, null)
})

test('invalid coordinates or an invalid date return an all-null result without throwing', () => {
  const day = new Date(2026, 11, 27)
  for (const [lat, lng] of [[91, 0], [-90.5, 0], [NaN, 0], [0, 181], [0, NaN], [Infinity, 0]] as const) {
    assert.deepEqual(computeSunTimes(day, lat, lng), { sunrise: null, sunset: null, civilDawn: null, civilDusk: null })
  }
  assert.deepEqual(computeSunTimes(new Date('not a date'), 35.68, 139.69), { sunrise: null, sunset: null, civilDawn: null, civilDusk: null })
})
