import test from 'node:test'
import assert from 'node:assert/strict'
import { shareRoute } from './share.js'

const URL = 'https://example.com/cycload/?route=35.68,139.76'

test('file share wins where the platform takes files', async () => {
  const seen = []
  const navigatorObj = {
    canShare: () => true,
    share: async (payload) => { seen.push(payload) },
  }
  const result = await shareRoute({ navigatorObj, clipboardWrite: async () => { throw new Error('must not copy') }, file: { name: 'r.gpx' }, url: URL, title: 't', text: 'x' })
  assert.equal(result, 'shared-file')
  assert.equal(seen.length, 1)
})

test('URL share is the fallback, clipboard the last resort', async () => {
  const shared = []
  const navigatorObj = { share: async (payload) => { shared.push(payload) } }
  assert.equal(await shareRoute({ navigatorObj, clipboardWrite: async () => { throw new Error('nope') }, file: null, url: URL, title: 't', text: 'x' }), 'shared-url')
  assert.equal(shared.length, 1)

  let copied = null
  assert.equal(await shareRoute({ navigatorObj: {}, clipboardWrite: async (text) => { copied = text } }), 'copied')
  assert.equal(copied, undefined)
  copied = null
  assert.equal(await shareRoute({ navigatorObj: {}, clipboardWrite: async (text) => { copied = text }, url: URL }), 'copied')
  assert.equal(copied, URL)
})

test('dismissing the sheet cancels silently', async () => {
  const abort = () => { const error = new Error('dismissed'); error.name = 'AbortError'; throw error }
  const navigatorObj = { canShare: () => true, share: abort }
  assert.equal(await shareRoute({ navigatorObj, clipboardWrite: async () => {}, file: { name: 'r.gpx' }, url: URL }), 'cancelled')
})
