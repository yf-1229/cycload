import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchRoutedBike } from './routing.js'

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
