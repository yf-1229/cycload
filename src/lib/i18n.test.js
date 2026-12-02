import test from 'node:test'
import assert from 'node:assert/strict'
import { detectLanguage, formatDate, setLanguage, t, translate } from './i18n.js'
import { formatAgeLabel } from './freshness.js'

test('translate picks the language and fills placeholders', () => {
  assert.equal(translate('map.point', { number: 3 }, 'ja'), 'ポイント3')
  assert.equal(translate('map.point', { number: 3 }, 'en'), 'Point 3')
  assert.equal(translate('nope.missing', {}, 'en'), 'nope.missing')
})

test('detectLanguage: explicit choice, then /en/ path, then system language', () => {
  assert.equal(detectLanguage({ stored: 'en', pathname: '/', languages: ['ja-JP'] }), 'en')
  assert.equal(detectLanguage({ stored: 'ja', pathname: '/en/', languages: ['en-US'] }), 'ja')
  assert.equal(detectLanguage({ stored: null, pathname: '/en/', languages: ['ja-JP'] }), 'en')
  assert.equal(detectLanguage({ stored: null, pathname: '/', languages: ['en-GB'] }), 'en')
  assert.equal(detectLanguage({ stored: null, pathname: '/', languages: ['ja-JP', 'en-US'] }), 'ja')
  assert.equal(detectLanguage({ stored: null, pathname: '/', languages: ['fr-FR'] }), 'ja')
})

test('dates and relative ages come from Intl for English', () => {
  assert.match(formatDate('2026-11-08T09:00:00.000Z', 'en'), /11\/8\/2026/)
  assert.match(formatDate('2026-11-08T09:00:00.000Z', 'ja'), /2026\/11\/8/)
  const now = Date.parse('2026-11-09T00:00:00.000Z')
  assert.equal(formatAgeLabel('2026-11-08T00:00:00.000Z', now, 'en'), 'yesterday')
  assert.equal(formatAgeLabel('2026-11-08T00:00:00.000Z', now, 'ja'), '1日前')
})

test('setLanguage changes the bound t()', () => {
  setLanguage('en')
  assert.equal(t('common.back'), 'Back')
  setLanguage('ja')
  assert.equal(t('common.back'), '戻る')
})
