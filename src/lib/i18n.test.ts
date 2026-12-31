import test from 'node:test'
import assert from 'node:assert/strict'
import { detectLanguage, formatDate, messageKeys, setLanguage, t, translate } from './i18n.ts'
import { formatAgeLabel } from './freshness.ts'
import { INFORMATION_CATEGORIES, INFORMATION_CATEGORY_KEYS, ROAD_CATEGORIES, ROAD_CATEGORY_KEYS } from './categories.ts'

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
  assert.equal(t('common.back', {}), 'Back')
  setLanguage('ja')
  assert.equal(t('common.back', {}), '戻る')
})

// A key written in a component must exist, in both languages, with a non-empty
// string: `t()` falls back to the key itself, so a typo renders
// `mapActions.information` straight into the interface and nothing in the build
// complains. Scanning the sources is the cheapest honest guard.
test('every t() key used in the interface exists in Japanese and English', async () => {
  const { readFile, readdir } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const known = new Set(messageKeys())
  const files: string[] = []
  async function walk(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      // The dictionary module itself names keys; it does not consume them.
      else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts') && entry.name !== 'i18n.ts') files.push(path)
    }
  }
  await walk(new URL('../', import.meta.url).pathname)
  const missing = []
  for (const file of files) {
    const source = await readFile(file, 'utf8')
    for (const match of source.matchAll(/\bt\(\s*'([a-zA-Z0-9_.-]+)'/g)) {
      if (!known.has(match[1])) missing.push(`${match[1]} (${file.split('/src/')[1]})`)
    }
  }
  assert.deepEqual(missing, [])
  for (const key of known) {
    assert.ok(translate(key, {}, 'ja') && !translate(key, {}, 'ja').includes(key), `ja missing: ${key}`)
    assert.ok(translate(key, {}, 'en') && !translate(key, {}, 'en').includes(key), `en missing: ${key}`)
  }
})

// A `{name}` placeholder in one language but not the other renders a literal
// `{name}` (translate leaves unknown params untouched) or drops a value the
// other language still fills, so the placeholder sets must be identical.
// translate() with no params returns the raw template, placeholders included.
test('every key has the same {placeholder} set in ja and en', () => {
  const placeholders = (template: string) => [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
  for (const key of messageKeys()) {
    const ja = placeholders(translate(key, {}, 'ja'))
    const en = placeholders(translate(key, {}, 'en'))
    assert.deepEqual(en, ja, `placeholder mismatch for ${key}: ja=${ja} en=${en}`)
  }
})

// The stored category slugs are sent to the Worker as report content, so the
// UI renders them through the *_CATEGORY_KEYS maps instead — a key listed there
// must exist in the dictionary (and be non-empty in both languages, which the
// test above already proves for every key), and the maps must cover exactly
// the slugs the category tables define, no more, no less.
test('*_CATEGORY_KEYS maps cover every category slug with an existing dictionary key', () => {
  const known = new Set(messageKeys())
  for (const [categories, categoryKeys, label] of [
    [INFORMATION_CATEGORIES, INFORMATION_CATEGORY_KEYS, 'INFORMATION'],
    [ROAD_CATEGORIES, ROAD_CATEGORY_KEYS, 'ROAD'],
  ] as const) {
    assert.deepEqual(Object.keys(categoryKeys).sort(), Object.keys(categories).sort(), `${label} key/slug mismatch`)
    for (const [slug, key] of Object.entries(categoryKeys)) {
      assert.ok(known.has(key), `${label} slug ${slug} points at missing dictionary key ${key}`)
      assert.ok(translate(key, {}, 'ja'), `${key} ja is empty`)
      assert.ok(translate(key, {}, 'en'), `${key} en is empty`)
    }
  }
})
