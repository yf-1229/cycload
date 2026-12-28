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
function tokensIn(css: string, selector: string, prefix = '--bh-') {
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
  for (const name of ['--bh-canvas', '--bh-paper', '--bh-ink', '--bh-mid', '--bh-hairline', '--bh-ember', '--bh-r-surface', '--bh-r-control', '--bh-r-small', '--bh-r-sm', '--bh-r-nested', '--bh-r-pill', '--bh-r-card']) {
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
  // --outline is now an alias of --border-line in both files, so compare the
  // border tiers themselves (light and dark) instead of the hairline alias.
  assert.equal(appDark.get('--outline'), 'var(--border-line)')
  const appLight = tokensIn(readFileSync(`${root}src/index.css`, 'utf8'), ':root', '--border-')
  const legalLight = tokensIn(legal, ':root', '--border-')
  const appDarkTiers = tokensIn(readFileSync(`${root}src/index.css`, 'utf8'), '.dark', '--border-')
  const legalDarkTiers = tokensIn(legal, ':root[data-theme="dark"]', '--border-')
  for (const tier of ['--border-strong', '--border-line', '--border-faint']) {
    assert.ok(appLight.get(tier) && legalLight.get(tier), `${tier} missing in a light :root`)
    assert.equal(legalLight.get(tier), appLight.get(tier), `light ${tier} differs between index.css and legal.css`)
    assert.equal(legalDarkTiers.get(tier), appDarkTiers.get(tier), `dark ${tier} differs between index.css .dark and legal.css`)
    assert.equal(appDark.get(tier), legalDarkTiers.get(tier), `dark ${tier} missing from .dark`)
  }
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

/* ---------------------------------------------------------------------------
   Series token gate.

   Canonical source — the only place these values are defined:
     https://github.com/yf-1229/branchead/blob/main/series/tokens.css
   Roles: https://github.com/yf-1229/branchead/blob/main/series/DESIGN.md

   Cycload copies and pins the values. A change starts in branchead, then is
   copied here; the tests below fail if a copy drifts or if a hex appears that
   is not a canonical token value or a documented data/app color.
   ------------------------------------------------------------------------- */

const CANONICAL_LIGHT = new Map([
  ['--bh-canvas', '#f5f5f5'],
  ['--bh-paper', '#ffffff'],
  ['--bh-surface-alt', '#fafafa'],
  ['--bh-ink', '#0a0a0a'],
  ['--bh-ink-soft', '#171717'],
  ['--bh-mid', '#737373'],
  ['--bh-hairline', '#e5e5e5'],
  ['--bh-ember', '#e7000b'],
  ['--bh-font-sans', '"Geist", "Zen Kaku Gothic New", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Noto Sans CJK JP", "Yu Gothic", "Yu Gothic UI", Meiryo, system-ui, -apple-system, "Segoe UI", sans-serif'],
  ['--bh-font-mono', '"Geist Mono", ui-monospace, "SFMono-Regular", "JetBrains Mono", "Cascadia Mono", Menlo, Consolas, monospace'],
  ['--bh-text-caption', '12px'],
  ['--bh-text-body', '14px'],
  ['--bh-text-body-lg', '16px'],
  ['--bh-text-subheading', '18px'],
  ['--bh-text-heading-sm', '24px'],
  ['--bh-text-heading', '30px'],
  ['--bh-text-heading-lg', '36px'],
  ['--bh-text-display', '48px'],
  ['--bh-r-surface', '8px'],
  ['--bh-r-control', '6px'],
  ['--bh-r-small', '4px'],
  ['--bh-r-sm', 'var(--bh-r-small)'],
  ['--bh-r-nested', 'var(--bh-r-small)'],
  ['--bh-r-pill', 'var(--bh-r-control)'],
  ['--bh-r-card', 'var(--bh-r-surface)'],
  ['--bh-shadow-card', '0 0 0 1px rgba(23, 23, 23, 0.05), 0 1px 3px rgba(0, 0, 0, 0.1), 0 1px 2px -1px rgba(0, 0, 0, 0.1)'],
  ['--bh-shadow-pop', '0 0 0 1px rgba(23, 23, 23, 0.05), 0 16px 40px -12px rgba(0, 0, 0, 0.18), 0 2px 8px rgba(0, 0, 0, 0.06)'],
  ['--bh-page-max', '1016px'],
  ['--bh-spacing', '4px'],
])

const CANONICAL_DARK = new Map([
  ['--bh-canvas', '#0a0a0a'],
  ['--bh-paper', '#171717'],
  ['--bh-surface-alt', '#1f1f1f'],
  ['--bh-ink', '#fafafa'],
  ['--bh-ink-soft', '#ededed'],
  ['--bh-mid', '#a3a3a3'],
  ['--bh-hairline', 'rgba(255, 255, 255, 0.2)'],
])

test('copied --bh-* values still equal the canonical series tokens', () => {
  const copies: [string, string, Map<string, string>][] = [
    ['src/styles/branchead.css', ':root', CANONICAL_LIGHT],
    ['public/legal.css', ':root', CANONICAL_LIGHT],
    ['public/legal.css', ':root[data-theme="dark"]', CANONICAL_DARK],
    ['src/trial.css', ':root[data-theme="dark"]', CANONICAL_DARK],
  ]
  const problems = []
  for (const [file, selector, canonical] of copies) {
    for (const [name, value] of tokensIn(readFileSync(`${root}${file}`, 'utf8'), selector)) {
      const expected = canonical.get(name)
      if (expected === undefined) problems.push(`${file} ${selector}: ${name} is not a canonical token`)
      else if (value !== expected) problems.push(`${file} ${selector}: ${name} is ${value}, canonical is ${expected}`)
    }
  }
  assert.deepEqual(problems, [], `copied tokens drifted from the canonical series:\n${problems.join('\n')}`)
})

/* Data colors carry information, not brand, and are listed in
   series/DESIGN.md「データ色」. App colors are Cycload's own accessibility or
   state colors, documented below; everything else must be a canonical value. */
const APPROVED_HEX = new Set([
  // canonical tokens (light + dark)
  'f5f5f5', 'ffffff', 'fafafa', '0a0a0a', '171717', '737373', 'e5e5e5', 'e7000b',
  '1f1f1f', 'ededed', 'a3a3a3',
  // data: difficulty levels 快適 / 注意 / 避けたい / 押し歩き / 通れない
  '16803c', 'eab308', 'ea6a0a', 'dc2626', '111111',
  // data: bicycle reference layer (route / separated / lane / shared)
  '6a1b9a', '1565c0', '0e8a9e', '607d8b',
  // data: report coverage cells
  '334155',
  // data: priority high / medium / low
  'b3453a', 'b4771e', '8e8b7e',
  // app: muted text on canvas needs AA at 10.5–13px, which --bh-mid misses
  '525252',
  // app: error tones (DESIGN.md「Destructive Action」names Cycload's --error)
  'b3000a', 'fdf0f0', '7a0007', 'ff9a9a', '2a1214', 'ffd7d7',
  // app: text-field boundary at 3:1 (WCAG SC 1.4.11)
  '6b6b6b',
  // app: prefers-contrast: more overrides
  '262626', '9c9c9c', 'b0b0b0', 'b8b8b8', '474747',
  // app: raised hover surface, map placeholder, badge dot
  'ebebeb', '2a2a2a', 'e8e8e8', 'd4d4d4',
  // app: the information marker colour (#19a47d). It is a data colour, like the
  // difficulty ramp — the legend key has to match the circles the map draws.
  '19a47d',
  // data: road reactions 👍 (green ramp) / ✗ (dark red). The map draws them in
  // MapView.tsx (GOOD_RAMP, blocked line/text, circle fill); the legend keys,
  // badges and pressed buttons in src/index.css must match those same colours.
  '22c55e', '16a34a', '15803d', '991b1b',
])

const STYLE_SOURCES = [
  'src/styles/branchead.css',
  'src/index.css',
  'public/legal.css',
  'src/trial.css',
]

test('style sources use only canonical tokens or documented data colors', () => {
  const offenders: string[] = []
  for (const file of STYLE_SOURCES) {
    // Blank comments instead of deleting them so reported line numbers stay real.
    const css = readFileSync(`${root}${file}`, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    css.split('\n').forEach((line, index) => {
      for (const match of line.matchAll(/#([0-9a-fA-F]{3,8})\b/g)) {
        let hex = match[1].toLowerCase()
        if (hex.length === 3) hex = [...hex].map((c) => c + c).join('')
        if (!APPROVED_HEX.has(hex)) offenders.push(`${file}:${index + 1} #${match[1]}`)
      }
    })
  }
  assert.deepEqual(offenders, [], `hex outside the approved series list (${'https://github.com/yf-1229/branchead/blob/main/series/tokens.css'}):\n${offenders.join('\n')}`)
})
