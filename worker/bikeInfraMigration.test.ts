import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'

// 00016 adds the bbox columns the viewport query now filters on. Existing
// production rows predate the importer that writes them, so the migration
// itself must fill them; otherwise every pre-existing row silently stops
// matching and the layer looks empty after deploy.
const MIGRATIONS = new URL('./migrations/', import.meta.url)
const files = readdirSync(MIGRATIONS).sort()

function apply(database: DatabaseSync, names: string[]) {
  for (const name of names) database.exec(readFileSync(new URL(name, MIGRATIONS), 'utf8'))
}

test('migration 00016 backfills bbox columns for existing rows', () => {
  const database = new DatabaseSync(':memory:')
  apply(database, files.filter((name) => name < '00016'))
  const insert = database.prepare(`INSERT INTO bike_infra (id, kind, geometry, source, observed_at, expires_at)
    VALUES (?, 'lane', ?, 'osm', '2026-11-01', '2099-01-01T00:00:00.000Z')`)
  // Importer-written row: bbox member present.
  insert.run('geo-bbox', JSON.stringify({
    type: 'LineString', coordinates: [[139.76, 35.68], [139.77, 35.69]], bbox: [139.76, 35.68, 139.77, 35.69],
  }))
  // Row from an older writer without the bbox member.
  insert.run('geo-nobbox', JSON.stringify({ type: 'LineString', coordinates: [[140.1, 36.1], [140.2, 36.2]] }))
  insert.run('geo-broken', 'not json')

  apply(database, files.filter((name) => name >= '00016'))

  const row = (id: string) => database.prepare('SELECT min_lat, min_lng, max_lat, max_lng FROM bike_infra WHERE id = ?').get(id)
  assert.deepEqual({ ...row('geo-bbox') }, { min_lat: 35.68, min_lng: 139.76, max_lat: 35.69, max_lng: 139.77 })
  assert.deepEqual({ ...row('geo-nobbox') }, { min_lat: 36.1, min_lng: 140.1, max_lat: 36.2, max_lng: 140.2 })
  assert.equal(row('geo-broken')!.min_lat, null)

  const hits = database.prepare(`SELECT id FROM bike_infra
    WHERE min_lat <= 35.7 AND max_lat >= 35.65 AND min_lng <= 139.8 AND max_lng >= 139.7`).all()
  assert.deepEqual(hits.map((hit) => hit.id), ['geo-bbox'])
})

test('migration 00016 creates the bbox index', () => {
  const database = new DatabaseSync(':memory:')
  apply(database, files)
  const indexes = database.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((row) => row.name)
  assert.ok(indexes.includes('idx_bike_infra_bbox'))
})
