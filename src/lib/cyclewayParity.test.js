import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { classifyCycleway } from './cycleReference.js'

// kind の分類は Overpass 経路(JS)と D1 取込(Python)の両方にある。
// 片方だけ直すと、同じタグが表示経路によって別の色・別の凡例になる。
// 代表タグを1つのファイルに固定し、両実装が同じ答えを返すことを確かめる。
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const casesPath = join(root, 'tools', 'cycleway-kind-cases.json')

test('JS and Python classify the same tags identically', () => {
  const cases = JSON.parse(readFileSync(casesPath, 'utf8'))
  assert.ok(cases.length >= 10)
  const fromJs = cases.map((entry) => classifyCycleway(entry.tags))
  const fromPython = JSON.parse(execFileSync('python3', ['tools/fetch-osm-bike.py', '--classify-json', casesPath], {
    cwd: root,
    encoding: 'utf8',
  }))
  assert.deepEqual(fromJs, cases.map((entry) => entry.kind))
  assert.deepEqual(fromPython, cases.map((entry) => entry.kind))
})
