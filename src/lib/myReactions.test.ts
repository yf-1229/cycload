import test from 'node:test'
import assert from 'node:assert/strict'
import { readMyReactions, removeMyReaction, saveMyReaction, MY_REACTIONS_KEY } from './myReactions.ts'
import type { KeyValueStorage } from './types.ts'

function fakeStorage(initial: Record<string, string> = {}): KeyValueStorage & { data: Record<string, string> } {
  const data: Record<string, string> = { ...initial }
  return {
    data,
    getItem: (key: string) => (key in data ? data[key] : null),
    setItem: (key: string, value: string) => { data[key] = value },
    removeItem: (key: string) => { delete data[key] },
  }
}

test('readMyReactions: empty by default, drops invalid emojis and non-objects', () => {
  assert.deepEqual(readMyReactions(fakeStorage()), {})
  const storage = fakeStorage({ [MY_REACTIONS_KEY]: JSON.stringify({ 'r1:abc': 'good', 'r1:def': 'thumbs-down', 'r1:ghi': 3 }) })
  assert.deepEqual(readMyReactions(storage), { 'r1:abc': 'good' })
  assert.deepEqual(readMyReactions(fakeStorage({ [MY_REACTIONS_KEY]: '[1,2]' })), {})
  assert.deepEqual(readMyReactions(fakeStorage({ [MY_REACTIONS_KEY]: 'not json' })), {})
})

test('saveMyReaction / removeMyReaction: round-trip through storage', () => {
  const storage = fakeStorage()
  saveMyReaction('r1:aaa', 'good', storage)
  assert.deepEqual(readMyReactions(storage), { 'r1:aaa': 'good' })
  saveMyReaction('r1:aaa', 'blocked', storage) // 付け替え
  assert.deepEqual(readMyReactions(storage), { 'r1:aaa': 'blocked' })
  saveMyReaction('r1:bbb', 'good', storage)
  removeMyReaction('r1:aaa', storage)
  assert.deepEqual(readMyReactions(storage), { 'r1:bbb': 'good' })
})

test('storage that throws reads as empty and writes never throw', () => {
  const broken: KeyValueStorage = {
    getItem: () => { throw new Error('blocked') },
    setItem: () => { throw new Error('blocked') },
    removeItem: () => { throw new Error('blocked') },
  }
  assert.deepEqual(readMyReactions(broken), {})
  assert.doesNotThrow(() => saveMyReaction('r1:x', 'good', broken))
  assert.doesNotThrow(() => removeMyReaction('r1:x', broken))
})
