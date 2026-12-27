import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ADSENSE_SCRIPT_ORIGIN,
  buildAdsenseScriptUrl,
  isAdsenseEnabled,
  parsePublisherId,
  parseSlotId,
  resolveHomeAdSlots,
  resolvePublisherId,
} from './adsense.ts'
import { BRANCHEAD_URL, JOUHOU_URL, OYSTER_URL } from './links.ts'

const VALID_PUBLISHER = 'ca-pub-1234567890123456'

test('publisher ID: ca-pub- + 16 digits is accepted, surrounding whitespace trimmed', () => {
  assert.equal(parsePublisherId(VALID_PUBLISHER), VALID_PUBLISHER)
  assert.equal(parsePublisherId(`  ${VALID_PUBLISHER}\n`), VALID_PUBLISHER)
})

test('publisher ID: anything else is rejected (null, not a partial value)', () => {
  for (const bad of [
    undefined,
    null,
    '',
    '   ',
    'pub-1234567890123456',
    'ca-pub-123', // too short
    'ca-pub-12345678901234567', // 17 digits
    'ca-pub-abcdefghijklmnop', // not digits
    'CA-PUB-1234567890123456', // case
    'ca-pub-12345 7890123456', // embedded space
    1234567890123456, // numbers are not IDs
  ]) {
    assert.equal(parsePublisherId(bad), null, `expected null for ${String(bad)}`)
  }
})

test('slot ID: plain digits up to 10 are accepted, everything else is null', () => {
  assert.equal(parseSlotId('1234567890'), '1234567890')
  assert.equal(parseSlotId('1'), '1')
  assert.equal(parseSlotId(' 42 '), '42')
  for (const bad of [undefined, null, '', 'abc', '12 34', '-1', '1.5', '12345678901', 1234567890]) {
    assert.equal(parseSlotId(bad), null, `expected null for ${String(bad)}`)
  }
})

test('resolveHomeAdSlots: no publisher ID means both slots fall back to PR', () => {
  assert.deepEqual(resolveHomeAdSlots({}), { home1: null, home2: null })
  assert.deepEqual(
    resolveHomeAdSlots({ VITE_ADSENSE_PUBLISHER_ID: 'not-an-id', VITE_ADSENSE_SLOT_HOME_1: '1234567890' }),
    { home1: null, home2: null },
  )
})

test('resolveHomeAdSlots: valid publisher + slots go live per slot, malformed slot falls back alone', () => {
  assert.deepEqual(
    resolveHomeAdSlots({ VITE_ADSENSE_PUBLISHER_ID: VALID_PUBLISHER, VITE_ADSENSE_SLOT_HOME_1: '1111111111', VITE_ADSENSE_SLOT_HOME_2: '2222222222' }),
    { home1: '1111111111', home2: '2222222222' },
  )
  assert.deepEqual(
    resolveHomeAdSlots({ VITE_ADSENSE_PUBLISHER_ID: VALID_PUBLISHER, VITE_ADSENSE_SLOT_HOME_1: '1111111111', VITE_ADSENSE_SLOT_HOME_2: 'oops' }),
    { home1: '1111111111', home2: null },
  )
  assert.deepEqual(
    resolveHomeAdSlots({ VITE_ADSENSE_PUBLISHER_ID: VALID_PUBLISHER }),
    { home1: null, home2: null },
  )
})

test('resolvePublisherId / isAdsenseEnabled read the env they are given', () => {
  assert.equal(resolvePublisherId({ VITE_ADSENSE_PUBLISHER_ID: VALID_PUBLISHER }), VALID_PUBLISHER)
  assert.equal(resolvePublisherId({}), null)
  assert.equal(isAdsenseEnabled({ VITE_ADSENSE_PUBLISHER_ID: VALID_PUBLISHER }), true)
  assert.equal(isAdsenseEnabled({}), false)
  assert.equal(isAdsenseEnabled({ VITE_ADSENSE_PUBLISHER_ID: 'ca-pub-1', VITE_ADSENSE_SLOT_HOME_1: '1' }), false)
})

test('the loader URL is the AdSense script with only the client param — no auto ads', () => {
  const url = buildAdsenseScriptUrl(VALID_PUBLISHER)
  assert.equal(url, `${ADSENSE_SCRIPT_ORIGIN}/pagead/js/adsbygoogle.js?client=${VALID_PUBLISHER}`)
  assert.ok(!url.includes('enable_page_level_ads'))
  assert.ok(!url.includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1234567890123456&'))
})

test('the PR fallback links only real branchead URLs', () => {
  for (const url of [JOUHOU_URL, OYSTER_URL, BRANCHEAD_URL]) {
    assert.match(url, /^https:\/\/([a-z0-9-]+\.)*branchead\.com\/$/, `unexpected promo URL ${url}`)
  }
})
