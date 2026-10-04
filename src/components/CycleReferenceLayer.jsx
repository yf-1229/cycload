import { Fragment } from 'react'
import { Polyline, Popup } from 'react-leaflet'
import { cyclewayKindLabel } from '../lib/cycleReference.js'

// 報告とは別色・別線種にする。報告は走りにくさの5色、参照は単色の
// ティール系に統一し、白フチで下地から浮かせる。shared(矢羽根)は破線。
const KIND_COLOR = '#0e8a9e'

function lineProps(route) {
  if (route.kind === 'shared') return { color: KIND_COLOR, weight: 6, opacity: 0.9, dashArray: '8 7' }
  return { color: KIND_COLOR, weight: 6, opacity: 0.9 }
}

// テスト用の参照レイヤー。reports集約・ルート採点には一切混ぜない。
// Popupに出典(ODbL)と取得日時・免責を必ず出す。
export default function CycleReferenceLayer({ routes, fetchedAt }) {
  if (!Array.isArray(routes) || routes.length === 0) return null
  const fetchedLabel = fetchedAt ? new Date(fetchedAt).toLocaleString('ja-JP') : ''
  return (
    <>
      {routes.map((route) => (
        <Fragment key={route.id}>
          <Polyline positions={route.points} color="#fff" weight={10} opacity={0.9} interactive={false} />
          <Polyline positions={route.points} {...lineProps(route)}>
            <Popup>
              <div className="popup-content">
                <div className="info-category">参考表示(テスト)・{cyclewayKindLabel(route.kind)}</div>
                {route.name && <strong>{route.name}</strong>}
                <p>
                  OpenStreetMapの自転車インフラタグをもとにした参考表示です。
                  走行可否は現地の標識・路面表示で確認してください。
                </p>
                <div className="popup-date">
                  出典: © OpenStreetMap contributors (ODbL)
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
