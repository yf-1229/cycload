// The legal pages (terms.html / privacy.html) are plain <link>ed stylesheets,
// outside the Vite bundle, so public/legal.css mirrors the shared branchead
// tokens instead of importing them. "Mirror" is only a promise until something
// checks it: this test compares the two declarations token by token, so a
// palette or radius change that lands in one file and not the other fails
// `npm test` instead of quietly making the map and its legal pages two
// different products.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const shared = readFileSync(`${root}src/styles/branchead.css`, 'utf8')
const legal = readFileSync(`${root}public/legal.css`, 'utf8')

/** Values declared for `prefix` inside the first block whose selector matches. */
function tokensIn(css, selector, prefix = '--bh-') {
  const opened = css.indexOf(`\n${selector} {`)
  assert.notEqual(opened, -1, `selector ${selector} not found`)
  const start = css.indexOf('{', opened) + 1
  let depth = 1
  let end = start
  while (depth > 0 && end < css.length) {
    if (css[end] === '{') depth += 1
    else if (css[end] === '}') depth -= 1
    end += 1
  }
  const block = css.slice(start, end - 1)
  const out = new Map()
  const re = new RegExp(`(${prefix}[a-z0-9-]+)\\s*:\\s*([^;]+);`, 'g')
  for (const m of block.matchAll(re)) out.set(m[1], m[2].replace(/\s+/g, ' ').trim())
  return out
}

test('legal pages declare the same branchead token values as the app', () => {
  const appTokens = tokensIn(shared, ':root')
  const legalTokens = tokensIn(legal, ':root')
  assert.ok(appTokens.size >= 15, `expected the shared token set, got ${appTokens.size}`)

  const drifted = []
  for (const [name, value] of legalTokens) {
    const appValue = appTokens.get(name)
    if (appValue === undefined) drifted.push(`${name}: not declared in branchead.css`)
    else if (appValue !== value) drifted.push(`${name}: app ${appValue} vs legal ${value}`)
  }
  assert.deepEqual(drifted, [], `legal.css drifted from branchead.css:\n${drifted.join('\n')}`)

  // The palette and the shape scale are the part both files must carry; a
  // legal page that only mirrored the fonts would still be a different family.
  for (const name of ['--bh-canvas', '--bh-paper', '--bh-ink', '--bh-mid', '--bh-hairline', '--bh-ember', '--bh-r-sm', '--bh-r-nested', '--bh-r-pill', '--bh-r-card']) {
    assert.ok(legalTokens.has(name), `legal.css is missing ${name}`)
  }
})

test('legal dark surfaces match the app dark surfaces', () => {
  const legalDark = tokensIn(legal, ':root[data-theme="dark"]')
  assert.deepEqual(
    {
      canvas: legalDark.get('--bh-canvas'),
      paper: legalDark.get('--bh-paper'),
      ink: legalDark.get('--bh-ink'),
      hairline: legalDark.get('--bh-hairline'),
    },
    { canvas: '#0a0a0a', paper: '#171717', ink: '#fafafa', hairline: 'rgba(255, 255, 255, 0.2)' },
  )

  // src/index.css inverts through .dark; the two must name the same surfaces,
  // because a legal page in a lighter dark than the map reads as a stale copy.
  const appDark = tokensIn(readFileSync(`${root}src/index.css`, 'utf8'), '.dark', '--')
  assert.equal(appDark.get('--surface'), legalDark.get('--bh-canvas'))
  assert.equal(appDark.get('--surface-container-low'), legalDark.get('--bh-paper'))
  assert.equal(appDark.get('--on-surface'), legalDark.get('--bh-ink'))
  assert.equal(appDark.get('--outline'), legalDark.get('--bh-hairline'))
})

test('legal.css resolves every var() it uses to a declared token', () => {
  const declared = new Set([
    ...tokensIn(legal, ':root').keys(),
    ...tokensIn(legal, ':root[data-theme="dark"]').keys(),
  ])
  const aliased = new Set()
  for (const line of legal.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)) aliased.add(line[1])

  const missing = []
  for (const [, name] of legal.matchAll(/var\((--[a-z0-9-]+)\)/g)) {
    if (!declared.has(name) && !aliased.has(name)) missing.push(name)
  }
  assert.deepEqual([...new Set(missing)], [])
})
