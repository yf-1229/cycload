import { Fragment } from 'react'
import { Polyline, Popup } from 'react-leaflet'
import { cyclewayKindLabel, describeCyclewayTags, referenceStyleFor } from '../lib/cycleReference.js'

// 報告の走りにくさ5色と被らない青〜紫〜スレート系の4群で描く。
// 種別ごとの虹色分けは報告色との混同を招くためしない。
// 白フチで下地から浮かせ、共用系のみ破線にする。

// テスト用の参照レイヤー。reports集約・ルート採点には一切混ぜない。
// Popupに出典と取得日時・免責を必ず出す。source別に文言を変える。
// タイル画像では判別できない幅員・設置側・進行方向を出す。
// タグに無いものは行ごと出さない(不明と invent しない)。
function ReferenceDetails({ tags }) {
  const { width, sides, direction } = describeCyclewayTags(tags)
  if (!width && !sides && !direction) return null
  return (
    <div className="road-reasons">
      {width && <span>幅員{width}</span>}
      {sides && <span>{sides}</span>}
      {direction && <span>{direction}</span>}
    </div>
  )
}

function sourceAttribution(route) {
  if (typeof route?.source === 'string' && route.source && route.source !== 'osm' && route.source !== 'osm-route') {
    return `出典: ${route.source}`
  }
  return '出典: © OpenStreetMap contributors (ODbL)'
}

function sourceDescription(route) {
  if (typeof route?.source === 'string' && route.source && route.source !== 'osm' && route.source !== 'osm-route') {
    return '自治体等の公開オープンデータをもとにした参考表示です。整備状況は資料作成時点のものです。'
  }
  if (route?.kind === 'route') return 'OSMの公認自転車ルート(rte=bicycle)をもとにした参考表示です。'
  return 'OpenStreetMapの自転車インフラタグをもとにした参考表示です。'
}

export default function CycleReferenceLayer({ routes, fetchedAt }) {
  if (!Array.isArray(routes) || routes.length === 0) return null
  const fetchedLabel = fetchedAt ? new Date(fetchedAt).toLocaleString('ja-JP') : ''
  return (
    <>
      {routes.map((route) => (
        <Fragment key={route.id}>
          <Polyline positions={route.points} color="#fff" weight={10} opacity={0.9} interactive={false} />
          <Polyline positions={route.points} {...referenceStyleFor(route.kind)}>
            <Popup>
              <div className="popup-content">
                <div className="info-category">参考表示(テスト)・{cyclewayKindLabel(route.kind)}</div>
                {route.name && <strong>{route.name}</strong>}
                <ReferenceDetails tags={route.tags} />
                <p>
                  {sourceDescription(route)}
                  走行可否は現地の標識・路面表示で確認してください。
                </p>
                <div className="popup-date">
                  {sourceAttribution(route)}
                  {fetchedLabel && <span>・取得 {fetchedLabel}</span>}
                </div>
              </div>
            </Popup>
          </Polyline>
        </Fragment>
      ))}
    </>
  )
}
