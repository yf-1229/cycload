import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { classifyCycleway } from './cycleReference.ts'

// The OSM importer (tools/fetch-osm-bike.py) decides `kind` at import time and
// the client decides it again for Overpass results. If the two tables drift,
// the same street changes colour depending on which path served it, and the
// `full` detail filter (which drops shared_path/bicycle_road) stops agreeing.
// The fixtures live in the Python tool so there is one source of truth; this
// test asks it to classify them and compares against the JS implementation.
const TOOL = fileURLToPath(new URL('../../tools/fetch-osm-bike.py', import.meta.url))

function python(command: string, args: string[]) {
  return spawnSync(command, [TOOL, ...args], { encoding: 'utf8' })
}

function pythonVersion() {
  for (const command of ['python3', 'python']) {
    const result = python(command, ['--print-classify'])
    if (result.status === 0) return { command, result }
  }
  return null
}

test('Python OSM importer and classifyCycleway agree on the same tag table', (t) => {
  const available = pythonVersion()
  if (!available) t.skip('python3 / python not available')
  assert.ok(available!.result.stdout.trim(), 'importer printed nothing')
  const fixtures = JSON.parse(available!.result.stdout)
  assert.ok(fixtures.length >= 10, 'parity fixtures should cover the kind table')
  const kinds = new Set()
  for (const { tags, kind } of fixtures) {
    assert.equal(classifyCycleway(tags), kind, `tags ${JSON.stringify(tags)}`)
    kinds.add(kind)
  }
  // The table must actually exercise every branch the importer can produce.
  for (const kind of ['dedicated', 'lane', 'track', 'shared', 'shared_path', 'bicycle_road', 'other']) {
    assert.ok(kinds.has(kind), `fixtures should cover ${kind}`)
  }
})

test('import tool enforces its gates and never truncates live rows on a failed swap', (t) => {
  const available = pythonVersion()
  if (!available) t.skip('python3 / python not available')
  const result = spawnSync(available!.command, ['-m', 'unittest', 'tools.test_bike_infra_import'],
                            { cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})

test('Python importer quality gates hold', (t) => {
  const available = pythonVersion()
  if (!available) t.skip('python3 / python not available')
  const result = python(available!.command, ['--self-check'])
  assert.equal(result.status, 0, result.stderr)
})
