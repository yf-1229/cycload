import test from 'node:test'
import assert from 'node:assert/strict'
import {
  aggregateReactions,
  popularReactions,
  segmentKeyForGeometry,
  validateReactionGeometry,
  reactionCenter,
  type ReactionRow,
} from './reactions.ts'

// 約200mの南北の区間（セル境界から十分離した座標を選ぶ）
const BASE: [number, number][] = [[35.00025, 139.00025], [35.00205, 139.00025]]
// 同じ道を約10m北にずらした区間（約0.00009° ≒ 10m）
const SHIFTED_ALONG: [number, number][] = [[35.00034, 139.00025], [35.00214, 139.00025]]
// 同じ道を約10m東にずらした区間（緯度35°で約0.00011° ≒ 10m）
const SHIFTED_SIDE: [number, number][] = [[35.00025, 139.00036], [35.00205, 139.00036]]
// 300m以上離れた別の区間
const FAR: [number, number][] = [[35.01, 139.01], [35.0118, 139.01]]
// 同じ道から約55m東に離れた平行する別道路（裏道）。緯度35°で約0.0006° ≒ 55m
const PARALLEL_55M: [number, number][] = [[35.00025, 139.00025 + 0.0006], [35.00205, 139.00025 + 0.0006]]

test('segmentKeyForGeometry: 決定的（同じ入力は同じキー）', () => {
  assert.equal(segmentKeyForGeometry(BASE), segmentKeyForGeometry(BASE))
  assert.match(segmentKeyForGeometry(BASE)!, /^r1:[0-9a-f]{16}$/)
})

test('segmentKeyForGeometry: 逆向きでも同じキー', () => {
  assert.equal(segmentKeyForGeometry(BASE), segmentKeyForGeometry([...BASE].reverse()))
})

test('segmentKeyForGeometry: 数m〜十数mのずれは同じキー', () => {
  assert.equal(segmentKeyForGeometry(BASE), segmentKeyForGeometry(SHIFTED_ALONG))
  assert.equal(segmentKeyForGeometry(BASE), segmentKeyForGeometry(SHIFTED_SIDE))
})

test('segmentKeyForGeometry: 離れた区間は別キー', () => {
  assert.notEqual(segmentKeyForGeometry(BASE), segmentKeyForGeometry(FAR))
})

test('segmentKeyForGeometry: 不正なジオメトリは null', () => {
  assert.equal(segmentKeyForGeometry(null), null)
  assert.equal(segmentKeyForGeometry([[35.0, 139.0]]), null)
  assert.equal(segmentKeyForGeometry('not-array'), null)
})

test('validateReactionGeometry: 正常系（約200m）は null', () => {
  assert.equal(validateReactionGeometry(BASE), null)
})

test('validateReactionGeometry: 点数の境界（1点・129点は不正、2点・128点は可）', () => {
  assert.notEqual(validateReactionGeometry([[35.00025, 139.00025]]), null)
  // 128点で合計約1.4kmになる間隔（2km上限に収める）
  const points129 = Array.from({ length: 129 }, (_, i) => [35.00025 + i * 0.0001, 139.00025]) as [number, number][]
  assert.notEqual(validateReactionGeometry(points129), null)
  const points128 = points129.slice(0, 128)
  assert.equal(validateReactionGeometry(points128), null)
})

test('validateReactionGeometry: 非有限値・ペアでない点は不正', () => {
  assert.notEqual(validateReactionGeometry([[35.00025, 139.00025], [NaN, 139.00025]]), null)
  assert.notEqual(validateReactionGeometry([[35.00025, 139.00025], [35.00205]]), null)
  assert.notEqual(validateReactionGeometry('x'), null)
})

test('validateReactionGeometry: 数値でない型（文字列・真偽値・null）は Number() で通さず拒否', () => {
  // 文字列の数値は typeof number でないので不正（サーバー側検証として厳格に）
  assert.notEqual(validateReactionGeometry([[35.00025, 139.00025], ['35.00205', '139.00025']]), null)
  assert.notEqual(validateReactionGeometry([[35.00025, 139.00025], [35.00205, 139.00025 + '']]), null)
  assert.notEqual(validateReactionGeometry([[true, 139.00025], [35.00205, 139.00025]]), null)
  assert.notEqual(validateReactionGeometry([[35.00025, 139.00025], [null, 139.00025]]), null)
  assert.notEqual(validateReactionGeometry([[35.00025, 139.00025], [Infinity, 139.00025]]), null)
  assert.equal(validateReactionGeometry([[35.00025, 139.00025], [35.00205, 139.00025]]), null)
})

test('validateReactionGeometry: 日本の範囲外は不正', () => {
  assert.notEqual(validateReactionGeometry([[19.0, 139.0], [19.001, 139.0]]), null)
  assert.notEqual(validateReactionGeometry([[47.0, 139.0], [47.001, 139.0]]), null)
  assert.notEqual(validateReactionGeometry([[35.0, 121.0], [35.001, 121.0]]), null)
  assert.notEqual(validateReactionGeometry([[35.0, 155.0], [35.001, 155.0]]), null)
})

test('validateReactionGeometry: 長さの境界（20m〜2km、1°緯度≒111195m）', () => {
  const tooShort: [number, number][] = [[35.00025, 139.00025], [35.00025 + 0.00017, 139.00025]] // 約18.9m
  assert.notEqual(validateReactionGeometry(tooShort), null)
  const tooLong: [number, number][] = [[35.00025, 139.00025], [35.00025 + 0.0181, 139.00025]] // 約2012m
  assert.notEqual(validateReactionGeometry(tooLong), null)
  const min: [number, number][] = [[35.00025, 139.00025], [35.00025 + 0.00018, 139.00025]] // 約20.0m
  assert.equal(validateReactionGeometry(min), null)
  const max: [number, number][] = [[35.00025, 139.00025], [35.00025 + 0.0179, 139.00025]] // 約1990m
  assert.equal(validateReactionGeometry(max), null)
  // 2点だけの2km区間も許す（点間隔上限は区間長上限と一致）
  const twoPoints2km: [number, number][] = [[35.00025, 139.00025], [35.00025 + 0.01798, 139.00025]] // 約1998m
  assert.equal(validateReactionGeometry(twoPoints2km), null)
})

function row(overrides: Partial<ReactionRow> = {}): ReactionRow {
  return {
    segment_key: segmentKeyForGeometry(BASE)!,
    emoji: 'good',
    geometry: BASE,
    ...reactionCenter(BASE),
    created_at: new Date().toISOString(),
    ...overrides,
  }
}

test('aggregateReactions: 重なる区間は1グループに束ねる', () => {
  const groups = aggregateReactions([row(), row({ geometry: SHIFTED_ALONG, created_at: new Date(Date.now() - 40 * 86400000).toISOString() })])
  assert.equal(groups.length, 1)
  assert.equal(groups[0].count, 2)
  assert.equal(groups[0].recent_count, 1)
})

test('aggregateReactions: 約10mずれた同一道路は同一グループ（東ずれ・縦ずれ）', () => {
  const side = row({ segment_key: segmentKeyForGeometry(SHIFTED_SIDE)!, geometry: SHIFTED_SIDE, ...reactionCenter(SHIFTED_SIDE) })
  const along = row({ segment_key: segmentKeyForGeometry(SHIFTED_ALONG)!, geometry: SHIFTED_ALONG, ...reactionCenter(SHIFTED_ALONG) })
  const groups = aggregateReactions([row(), side, along])
  assert.equal(groups.length, 1)
  assert.equal(groups[0].count, 3)
})

test('aggregateReactions: 50m以上離れた平行する別道路は別グループに分ける', () => {
  const parallel = row({ segment_key: segmentKeyForGeometry(PARALLEL_55M)!, geometry: PARALLEL_55M, ...reactionCenter(PARALLEL_55M) })
  const groups = aggregateReactions([row(), parallel])
  assert.equal(groups.length, 2)
  assert.ok(groups.every((group) => group.count === 1))
})

test('aggregateReactions: 離れた区間は別グループ', () => {
  const farRow = row({ segment_key: segmentKeyForGeometry(FAR)!, geometry: FAR, ...reactionCenter(FAR) })
  const groups = aggregateReactions([row(), farRow])
  assert.equal(groups.length, 2)
  // 件数降順
  assert.ok(groups[0].count >= groups[1].count)
})

test('aggregateReactions: 👍と✗は重なっても別グループに集計する', () => {
  const groups = aggregateReactions([
    row({ emoji: 'good' }),
    row({ emoji: 'good', geometry: SHIFTED_ALONG, created_at: new Date(Date.now() - 40 * 86400000).toISOString() }),
    row({ emoji: 'blocked' }),
    row({ emoji: 'blocked', geometry: SHIFTED_SIDE }),
  ])
  assert.equal(groups.length, 2)
  const good = groups.find((group) => group.emoji === 'good')!
  const blocked = groups.find((group) => group.emoji === 'blocked')!
  assert.equal(good.count, 2)
  assert.equal(good.recent_count, 1)
  assert.equal(blocked.count, 2)
  assert.equal(blocked.recent_count, 2)
})

test('aggregateReactions: 直近30日より古い票は recent_count に入らない', () => {
  const old = row({ created_at: new Date(Date.now() - 40 * 86400000).toISOString() })
  const groups = aggregateReactions([old])
  assert.equal(groups[0].count, 1)
  assert.equal(groups[0].recent_count, 0)
})

test('aggregateReactions: JSON文字列の geometry・不正行も処理できる', () => {
  const groups = aggregateReactions([
    row({ geometry: JSON.stringify(BASE) }),
    row({ geometry: 'not json' }),
    row({ geometry: [[35.00025, 139.00025]] }),
  ])
  assert.equal(groups.length, 1)
  assert.equal(groups[0].count, 1)
})

test('popularReactions: 件数降順・同数なら近い順・半径外は除外', () => {
  const near = { ...row({ ...reactionCenter([[35.0005, 139.0005]]) }), center_lat: 35.0005, center_lng: 139.0005 }
  const far = { ...row({ ...reactionCenter([[35.01, 139.01]]) }), center_lat: 35.01, center_lng: 139.01 }
  const groups = aggregateReactions([
    row({ ...near, segment_key: 'r1:0000000000000001', geometry: [[35.0005, 139.0005], [35.0023, 139.0005]] }),
    row({ ...far, segment_key: 'r1:0000000000000002', geometry: [[35.01, 139.01], [35.0118, 139.01]] }),
    row({ ...far, segment_key: 'r1:0000000000000002', geometry: [[35.01, 139.01], [35.0118, 139.01]] }),
  ])
  const popular = popularReactions(groups, { lat: 35.0005, lng: 139.0005 }, 10, 5000)
  assert.equal(popular.length, 2)
  // count 2 の遠いほうが count 1 の近いほうより先（件数優先）
  assert.equal(popular[0].count, 2)
  assert.equal(popular[0].segment_key, 'r1:0000000000000002')
  assert.ok(popular[0].distance_meters > 500)
  assert.equal(popular[1].count, 1)
  // 半径外は除外
  const none = popularReactions(groups, { lat: 34.0, lng: 138.0 }, 10, 5000)
  assert.equal(none.length, 0)
  // limit で切る
  assert.equal(popularReactions(groups, { lat: 35.0005, lng: 139.0005 }, 1, 5000).length, 1)
})

test('popularReactions: ✗（blocked）は人気対象外（👍のみ）', () => {
  // 同じ区間に blocked が count 5、good が count 1 あっても good しか返らない
  const groups = aggregateReactions([
    row({ emoji: 'good', segment_key: 'r1:0000000000000001', geometry: [[35.0005, 139.0005], [35.0023, 139.0005]] }),
    ...Array.from({ length: 5 }, () => row({ emoji: 'blocked', segment_key: 'r1:0000000000000001', geometry: [[35.0005, 139.0005], [35.0023, 139.0005]] })),
  ])
  assert.equal(groups.length, 2)
  const popular = popularReactions(groups, { lat: 35.0005, lng: 139.0005 }, 10, 5000)
  assert.equal(popular.length, 1)
  assert.equal(popular[0].emoji, 'good')
  assert.equal(popular[0].count, 1)
})
