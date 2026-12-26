import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { createDebouncer } from './debounce.ts'

const WAIT = 40

test('a burst of calls runs the callback once, with the latest arguments', async () => {
  const seen: number[] = []
  const debouncer = createDebouncer(WAIT)
  for (const bounds of [1, 2, 3, 4]) debouncer.schedule(() => seen.push(bounds))
  assert.deepEqual(seen, [], 'nothing runs before the quiet period')
  await delay(WAIT * 3)
  assert.deepEqual(seen, [4])
})

test('separate bursts each run once', async () => {
  let calls = 0
  const debouncer = createDebouncer(WAIT)
  debouncer.schedule(() => { calls++ })
  await delay(WAIT * 3)
  debouncer.schedule(() => { calls++ })
  await delay(WAIT * 3)
  assert.equal(calls, 2)
})

test('cancel stops a pending call', async () => {
  let calls = 0
  const debouncer = createDebouncer(WAIT)
  debouncer.schedule(() => { calls++ })
  debouncer.cancel()
  await delay(WAIT * 3)
  assert.equal(calls, 0)
})

test('cancel on an idle debouncer is harmless', () => {
  const debouncer = createDebouncer(WAIT)
  debouncer.cancel()
  debouncer.cancel()
})
