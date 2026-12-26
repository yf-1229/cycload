// The feedback URL is repeated in files that cannot import it: the two legal
// pages and docs/usage.md are static. This pins those copies together so a
// moved repository slug fails `npm test` instead of leaving one surface
// pointing at a 404 while the app menu points at the new place.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { FEEDBACK_URL } from './links.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = (path: string) => readFileSync(`${root}${path}`, 'utf8')

test('the static pages carry the feedback URL the app links to', () => {
  const staticPages = ['public/privacy.html', 'public/terms.html', 'docs/usage.md']
  for (const path of staticPages) {
    assert.ok(read(path).includes(FEEDBACK_URL), `${path} does not link ${FEEDBACK_URL}`)
  }
})

test('the pages that can import the constant do not hardcode it', () => {
  for (const path of ['src/App.tsx', 'src/trial-main.tsx']) {
    const source = read(path)
    assert.ok(source.includes("from './lib/links.ts'"), `${path} does not import links.js`)
    // The href is built from the constant; a literal here is a second copy that
    // can drift while still passing the import check.
    assert.ok(!source.includes(FEEDBACK_URL), `${path} repeats the URL instead of importing it`)
  }
})
