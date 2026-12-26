import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { fetchRoutedBike, resetRouteThrottle } from './routing.ts'

beforeEach(resetRouteThrottle)

test('an aborted queued router request never reaches the public router', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('{}') })
  await fetchRoutedBike('https://router.example/first')
  const controller = new AbortController()
  const queued = fetchRoutedBike('https://router.example/second', { signal: controller.signal })
  controller.abort()
  await assert.rejects(queued, { name: 'AbortError' })
  assert.equal(calls, 1)
})

test('the router is called at most once a second', async (t) => {
  // The pacing is production behavior, not a test artifact: the public router's
  // usage policy is per-IP-per-second, and this gap is what keeps the tab
  // inside it.
  //
  // Date is pinned so the queued request's wait is exactly the interval rather
  // than "however long ago the last call was". The gap is measured on the
  // monotonic clock and only its lower bound is asserted, because a
  // ms-resolution timer can fire a fraction of a millisecond early — a strict
  // `>= 1000` failed intermittently. Stalling the machine can only widen the
  // gap, so the bound cannot flake in the other direction.
  t.mock.method(Date, 'now', () => 1_700_000_000_000)
  const at: bigint[] = []
  t.mock.method(globalThis, 'fetch', async () => { at.push(process.hrtime.bigint()); return new Response('{}') })
  await fetchRoutedBike('https://router.example/first')
  const queued = fetchRoutedBike('https://router.example/second')
  // Halfway through the window the second request is still waiting its turn.
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.equal(at.length, 1, 'the second router request must not go out mid-window')
  await queued
  assert.equal(at.length, 2)
  const gap = Number(at[1] - at[0]) / 1e6
  assert.ok(gap >= 990, `expected ~1s between router calls, got ${gap.toFixed(1)}ms`)
})
