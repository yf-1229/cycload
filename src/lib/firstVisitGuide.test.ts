import test from 'node:test'
import assert from 'node:assert/strict'
import { FIRST_VISIT_GUIDE_KEY, markFirstVisitGuideSeen, shouldShowFirstVisitGuide } from './firstVisitGuide.ts'

// A minimal localStorage stand-in: node has no Web Storage, and the logic under
// test only ever calls getItem/setItem.
function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key: string): string | null => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: unknown) => { map.set(key, String(value)) },
  }
}

test('first visit (nothing stored) shows the guide', () => {
  assert.equal(shouldShowFirstVisitGuide(fakeStorage()), true)
  assert.equal(shouldShowFirstVisitGuide(null), true)
  assert.equal(shouldShowFirstVisitGuide(undefined), true)
})

test('after the dismissal is stored the guide stays hidden on revisit', () => {
  const storage = fakeStorage()
  markFirstVisitGuideSeen(storage)
  assert.equal(storage.getItem(FIRST_VISIT_GUIDE_KEY), '1')
  assert.equal(shouldShowFirstVisitGuide(storage), false)
})

test('a stored value other than the marker still shows the guide', () => {
  assert.equal(shouldShowFirstVisitGuide(fakeStorage({ [FIRST_VISIT_GUIDE_KEY]: '0' })), true)
  assert.equal(shouldShowFirstVisitGuide(fakeStorage({ [FIRST_VISIT_GUIDE_KEY]: '' })), true)
})

test('unavailable storage fails open: the guide shows and marking never throws', () => {
  const throwing = {
    getItem: () => { throw new Error('blocked') },
    setItem: () => { throw new Error('blocked') },
  }
  assert.equal(shouldShowFirstVisitGuide(throwing), true)
  assert.doesNotThrow(() => markFirstVisitGuideSeen(throwing))
  // And the read after a failed write still reports "not dismissed".
  assert.equal(shouldShowFirstVisitGuide(throwing), true)
})

test('marking is idempotent across visits', () => {
  const storage = fakeStorage()
  markFirstVisitGuideSeen(storage)
  markFirstVisitGuideSeen(storage)
  assert.equal(shouldShowFirstVisitGuide(storage), false)
})
