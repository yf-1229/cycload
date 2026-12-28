import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DEMO_ENDPOINT_VALUE, PRODUCTION_API_ENDPOINT, configuredApiEndpoint, resolveApiEndpoint } from './apiEndpoint.ts'

test('本番ビルドでは未設定時に本番エンドポイントがデフォルトになる', () => {
  assert.equal(resolveApiEndpoint(undefined, true), PRODUCTION_API_ENDPOINT)
  assert.equal(resolveApiEndpoint('', true), PRODUCTION_API_ENDPOINT)
  assert.equal(resolveApiEndpoint('   ', true), PRODUCTION_API_ENDPOINT)
  assert.equal(resolveApiEndpoint(null, true), PRODUCTION_API_ENDPOINT)
})

test('設定値があれば本番でもそれを優先する', () => {
  assert.equal(resolveApiEndpoint('https://api.example', true), 'https://api.example')
  assert.equal(resolveApiEndpoint('https://api.example/', false), 'https://api.example/')
})

test("値が 'demo' なら本番ビルドでも明示的にデモモード（空）になる", () => {
  assert.equal(resolveApiEndpoint(DEMO_ENDPOINT_VALUE, true), '')
  assert.equal(resolveApiEndpoint(' demo ', true), '')
  assert.equal(resolveApiEndpoint(DEMO_ENDPOINT_VALUE, false), '')
})

test('開発（非本番）では未設定なら従来どおりデモモード（空）', () => {
  assert.equal(resolveApiEndpoint(undefined, false), '')
  assert.equal(resolveApiEndpoint('', false), '')
})

test('configuredApiEndpoint は渡した env オブジェクトの値だけを見る', () => {
  // Node では import.meta.env が無い（prod=false）ので、env に値がなければデモモード。
  assert.equal(configuredApiEndpoint({ VITE_API_ENDPOINT: 'https://api.example' }), 'https://api.example')
  assert.equal(configuredApiEndpoint({ VITE_API_ENDPOINT: DEMO_ENDPOINT_VALUE }), '')
  assert.equal(configuredApiEndpoint({}), '')
  assert.equal(configuredApiEndpoint({ VITE_API_ENDPOINT: '' }), '')
})

test('configuredApiEndpoint は import.meta.env を直接参照している（Vite置換の回帰防止）', () => {
  // `const meta = import.meta` 経由の間接参照に戻ると Vite のビルド時置換が効かず、
  // 本番ビルドが実行時にデモモードへ転落する（#82のバグ）。通常のユニットテストでは
  // 検出できないため、ソースレベルで直接参照を静的に保証する。
  const source = readFileSync(new URL('./apiEndpoint.ts', import.meta.url), 'utf8')
  assert.match(source, /import\.meta\.env\?\.PROD/)
  assert.match(source, /import\.meta\.env\?\.VITE_API_ENDPOINT/)
  assert.doesNotMatch(source, /import\.meta\s+as/)
})
